import { GoogleGenerativeAI } from '@google/generative-ai';
import { isRateLimited, getClientIp } from './_rateLimit.js';

// Synthetic health check for the AI pipeline.
//
// Purpose: catch "prod silently broke" failures that neither Dependabot (npm
// CVEs) nor the Telegram alert (fires only on SUCCESSFUL chats) can see — a
// retired/renamed Gemini model, a revoked/missing API key, an exhausted quota,
// or a Gemini outage. It exercises the SAME two upstream models the chat
// depends on (embedding + generation) with real 1-shot calls, so if either is
// broken this returns 503 and an external monitor (e.g. UptimeRobot) pages you.
//
// Setup:
//   1. Set HEALTH_CHECK_TOKEN to a random secret in Vercel.
//   2. Point a free uptime monitor at:
//        https://<domain>/api/health?token=<HEALTH_CHECK_TOKEN>
//      on a 5-minute interval, alerting to Telegram on a non-200 status.
//
// The token guard keeps this from being an open, quota-burning endpoint if the
// URL leaks; a light per-IP rate limit is a second backstop (a 5-min monitor
// hits it far below the cap).

const RATE_LIMIT = { limit: 30, windowMs: 5 * 60 * 1000 };
const GEMINI_TIMEOUT_MS = 8000;

function withTimeout(promise, ms, label) {
    return Promise.race([
        promise,
        new Promise((_, reject) =>
            setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)
        ),
    ]);
}

// Run a check, returning a structured result instead of throwing so we can
// report every dependency's status in one response.
async function runCheck(label, fn) {
    const start = Date.now();
    try {
        await withTimeout(fn(), GEMINI_TIMEOUT_MS, label);
        return { name: label, ok: true, ms: Date.now() - start };
    } catch (err) {
        return { name: label, ok: false, ms: Date.now() - start, error: err.message };
    }
}

export default async function handler(req, res) {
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

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        return res.status(503).json({
            status: 'unhealthy',
            checks: [{ name: 'config', ok: false, error: 'GEMINI_API_KEY not set' }],
        });
    }

    const genAI = new GoogleGenerativeAI(apiKey);

    // Same models as api/embed.js and api/chat.js — this is the point: if a
    // model id dies upstream, the real endpoints and this check fail together.
    const checks = [];
    checks.push(await runCheck('embed:gemini-embedding-001', async () => {
        const model = genAI.getGenerativeModel({ model: 'gemini-embedding-001' });
        const result = await model.embedContent('health check');
        const vec = result?.embedding?.values;
        if (!Array.isArray(vec) || vec.length === 0) throw new Error('empty embedding');
    }));
    checks.push(await runCheck('generate:gemini-2.5-flash', async () => {
        const model = genAI.getGenerativeModel({
            model: 'gemini-2.5-flash',
            generationConfig: { maxOutputTokens: 8 },
        });
        const result = await model.generateContent('Reply with the single word OK.');
        if (!result?.response?.text()) throw new Error('empty generation');
    }));

    const healthy = checks.every(c => c.ok);
    return res.status(healthy ? 200 : 503).json({
        status: healthy ? 'ok' : 'unhealthy',
        checks,
    });
}
