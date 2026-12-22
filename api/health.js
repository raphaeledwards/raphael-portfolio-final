import { GoogleGenAI } from '@google/genai';
import { isRateLimited, getClientIp } from './_rateLimit.js';
import { sendHealthAlert } from './_notify.js';
import { CHAT_MODEL, EMBED_MODEL } from './_models.js';

// Synthetic health check for the AI pipeline.
//
// Purpose: catch "prod silently broke" failures that neither Dependabot (npm
// CVEs) nor the Telegram chat alert (fires only on SUCCESSFUL chats) can see —
// a retired/renamed Gemini model, a revoked/missing API key, an exhausted
// quota, or a Gemini outage. It exercises the SAME two models the chat depends
// on (embedding + generation) with real 1-shot calls.
//
// Setup:
//   1. Set HEALTH_CHECK_TOKEN to a random secret in Vercel.
//   2. Point a free uptime monitor at:
//        https://<domain>/api/health?token=<HEALTH_CHECK_TOKEN>
//      on a 5-minute interval, alerting on a non-200 status.
//
// Status / HTTP mapping:
//   - "ok"        -> 200  (all checks pass)
//   - "degraded"  -> 200  (a NON-critical dependency failed; chat still works,
//                          so the monitor must NOT page — but it's visible here)
//   - "unhealthy" -> 503  (a CRITICAL check failed; chat is broken; page me)
// Critical = embed + generate (chat can't work without them). Non-critical =
// Redis (the rate limiter falls back to in-memory if it's down).
//
// The token guard keeps this from being an open, quota-burning endpoint if the
// URL leaks; a light per-IP rate limit is a second backstop.

const RATE_LIMIT = { limit: 30, windowMs: 5 * 60 * 1000 };
// Checks run concurrently (see below), so the endpoint's total latency is ~the
// slowest single check, not their sum. Keep these comfortably under a typical
// uptime-monitor request timeout (~30s) even on a cold start.
const GEMINI_TIMEOUT_MS = 10000; // headroom for thinking-model spikes; retry (below) absorbs the rest
const REDIS_TIMEOUT_MS = 3000;
const HTTP_TIMEOUT_MS = 3000; // for lightweight dependency-reachability probes

// Google's public key endpoints that api/_verifyAuth.js and api/_verifyAppCheck.js
// depend on to validate every authenticated request.
const AUTH_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
const APPCHECK_JWKS_URL = 'https://firebaseappcheck.googleapis.com/v1/jwks';

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;

function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
        ),
    ]);
}

// Run a check, returning a structured result instead of throwing so we can
// report every dependency's status in one response. `critical` decides whether
// a failure flips the overall status to unhealthy (503) or just degraded (200).
// `retries` re-attempts a failed check (timeout OR error) before giving up, so a
// single transient blip — e.g. a thinking-model generate spiking past the
// timeout, which then recovers on the next probe — doesn't produce a false
// DOWN alert. A check only reports ok:false when every attempt fails. Worst-case
// latency is (retries+1) × timeoutMs; keep that well under the monitor's request
// timeout (~30s).
async function runCheck({ name, model, critical, timeoutMs = GEMINI_TIMEOUT_MS, retries = 0 }, fn) {
    const start = Date.now();
    const base = { name, critical };
    if (model) base.model = model;
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
        try {
            await withTimeout(fn(), timeoutMs, name);
            const result = { ...base, ok: true, ms: Date.now() - start };
            if (attempt > 0) result.attempts = attempt + 1; // surface that a retry saved it
            return result;
        } catch (err) {
            lastErr = err;
        }
    }
    return { ...base, ok: false, ms: Date.now() - start, error: lastErr.message, attempts: retries + 1 };
}

export default async function handler(req, res) {
    const startedAt = Date.now();

    // Token guard. A missing/mismatched token looks like a 404 to strangers so
    // the endpoint isn't even discoverable as "a health check to hammer".
    const expected = process.env.HEALTH_CHECK_TOKEN;
    const provided = req.query?.token || req.headers['x-health-token'];
    if (!expected || provided !== expected) {
        return res.status(404).json({ error: 'Not found' });
    }

    if (await isRateLimited(`health:${getClientIp(req)}`, RATE_LIMIT)) {
        return res.status(429).json({ error: 'Too many requests.' });
    }

    // Which critical config is present on THIS deploy (booleans only — never
    // echo secret values, even though the endpoint is token-gated).
    const config = {
        gemini: Boolean(process.env.GEMINI_API_KEY),
        firebaseProject: Boolean(process.env.VITE_FIREBASE_PROJECT_ID),
        upstashRedis: Boolean(REDIS_URL && REDIS_TOKEN),
        telegram: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
        appCheckEnforced: process.env.APP_CHECK_ENFORCE === 'true',
    };

    // Which build is live — correlate an incident to a deploy at a glance.
    const deploy = {
        env: process.env.VERCEL_ENV || 'unknown',
        region: process.env.VERCEL_REGION || 'unknown',
        commit: (process.env.VERCEL_GIT_COMMIT_SHA || 'unknown').slice(0, 7),
        branch: process.env.VERCEL_GIT_COMMIT_REF || 'unknown',
    };

    // Manual test hook: /api/health?token=...&simulate=down fires a clearly
    // marked TEST Telegram alert (bypassing the real throttle) without calling
    // any model or affecting the monitored URL (which carries no simulate flag).
    if (req.query?.simulate === 'down') {
        const simulated = [{
            name: 'embed', model: EMBED_MODEL, critical: true, ok: false, ms: 0,
            error: 'SIMULATED failure — manual test, no real model was called',
        }];
        await sendHealthAlert({ healthy: false, checks: simulated, deploy, test: true });
        return res.status(200).json({
            simulated: true,
            note: 'Test alert sent to Telegram (bypassed the real down-throttle). No models were called; real health is unaffected.',
            checks: simulated,
        });
    }

    // Run every check CONCURRENTLY so total latency is ~the slowest single
    // check, not their sum — otherwise two sequential Gemini calls on a cold
    // start can exceed the uptime monitor's request timeout and false-page.
    const checkPromises = [];

    if (!config.gemini) {
        // No key at all — don't bother calling Gemini; report it as the critical
        // failure it is.
        checkPromises.push(Promise.resolve({ name: 'config:gemini-key', critical: true, ok: false, ms: 0, error: 'GEMINI_API_KEY not set' }));
    } else {
        const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

        checkPromises.push(runCheck({ name: 'embed', model: EMBED_MODEL, critical: true, retries: 1 }, async () => {
            const response = await ai.models.embedContent({ model: EMBED_MODEL, contents: 'health check' });
            const vec = response.embeddings?.[0]?.values;
            if (!Array.isArray(vec) || vec.length === 0) throw new Error('empty embedding');
        }));

        checkPromises.push(runCheck({ name: 'generate', model: CHAT_MODEL, critical: true, retries: 1 }, async () => {
            // CHAT_MODEL is a "thinking" model (Gemini 3.x): internal reasoning
            // tokens count against maxOutputTokens, so too small a cap yields
            // empty visible text ("empty generation") even though the model is
            // healthy. Give enough headroom for the reasoning budget + a short
            // reply. The real chat (api/chat.js) sets no cap, so this only
            // affects the probe. Still tiny/cheap for a 5-min check.
            const response = await ai.models.generateContent({
                model: CHAT_MODEL,
                contents: 'Reply with the single word OK.',
                config: { maxOutputTokens: 512 },
            });
            if (!response.text) throw new Error('empty generation');
        }));
    }

    // Redis is non-critical: if it's down the rate limiter silently falls back
    // to in-memory, so chat keeps working. Only probe it when configured.
    if (config.upstashRedis) {
        checkPromises.push(runCheck({ name: 'redis', critical: false, timeoutMs: REDIS_TIMEOUT_MS }, async () => {
            const resp = await fetch(`${REDIS_URL}/ping`, {
                headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
            });
            if (!resp.ok) throw new Error(`Upstash responded ${resp.status}`);
            const json = await resp.json();
            if (json?.result !== 'PONG') throw new Error('unexpected ping reply');
        }));
    }

    // Dependency-reachability probes. These are non-critical: Google's JWKS
    // endpoints are cached by `jose` (so a brief blip doesn't instantly break
    // live auth), and they're Google infra we can't fix — so a failure here is
    // "degraded, look into it" (HTTP 200), not a page (503). They still give
    // visibility that the auth/attestation/alert dependencies are alive.
    checkPromises.push(runCheck({ name: 'auth-jwks', critical: false, timeoutMs: HTTP_TIMEOUT_MS }, async () => {
        const resp = await fetch(AUTH_JWKS_URL);
        if (!resp.ok) throw new Error(`Auth JWKS responded ${resp.status}`);
        const json = await resp.json();
        if (!json.keys?.length) throw new Error('no signing keys returned');
    }));

    checkPromises.push(runCheck({ name: 'appcheck-jwks', critical: false, timeoutMs: HTTP_TIMEOUT_MS }, async () => {
        const resp = await fetch(APPCHECK_JWKS_URL);
        if (!resp.ok) throw new Error(`App Check JWKS responded ${resp.status}`);
        const json = await resp.json();
        if (!json.keys?.length) throw new Error('no App Check keys returned');
    }));

    // The Telegram alert channel itself — verify the bot token is valid and the
    // API is reachable, so a broken alerting path is visible here rather than
    // only discovered when an alert silently fails to send. Only if configured.
    if (config.telegram) {
        checkPromises.push(runCheck({ name: 'telegram', critical: false, timeoutMs: HTTP_TIMEOUT_MS }, async () => {
            const resp = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/getMe`);
            if (!resp.ok) throw new Error(`Telegram responded ${resp.status}`);
            const json = await resp.json();
            if (!json.ok) throw new Error('getMe returned ok:false');
        }));
    }

    const checks = await Promise.all(checkPromises);

    const criticalFailed = checks.some(c => c.critical && !c.ok);
    const anyFailed = checks.some(c => !c.ok);
    const status = criticalFailed ? 'unhealthy' : anyFailed ? 'degraded' : 'ok';

    // Push the failure DETAILS to Telegram — the uptime monitor only sees the
    // HTTP status, so this is how the actual failed-check reasons reach you.
    // Throttled + self-healing-notice inside sendHealthAlert; never throws.
    await sendHealthAlert({ healthy: !criticalFailed, checks, deploy });

    return res.status(criticalFailed ? 503 : 200).json({
        status,
        timestamp: new Date().toISOString(),
        durationMs: Date.now() - startedAt,
        deploy,
        config,
        checks,
        // Be explicit about coverage gaps rather than silently omitting them.
        // Firestore uses the client SDK only; a server-side read would need the
        // Firebase Admin SDK + a service-account secret this project avoids, so
        // /api/health cannot currently prove Firestore is up.
        notChecked: ['firestore (needs Firebase Admin SDK + service-account credential)'],
    });
}
