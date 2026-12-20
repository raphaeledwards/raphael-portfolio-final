// Telegram notifications for the portfolio.
//
//   - sendChatAlert  : "someone used the chat" (fires on a successful chat)
//   - sendHealthAlert: "the AI pipeline is DOWN / RECOVERED", WITH the per-check
//                      error details — because the free uptime monitor only sees
//                      the HTTP status, not the response body. This is how the
//                      actual failure reason gets delivered to you.
//
// Config (both required, else these no-op silently):
//   TELEGRAM_BOT_TOKEN  - from @BotFather when you create the bot
//   TELEGRAM_CHAT_ID    - your own chat id (the bot messages you)
//
// These are best-effort observability, NOT part of any request contract: they
// never throw and never block/fail the caller. A short AbortController timeout
// caps the added latency.

const TELEGRAM_TIMEOUT_MS = 2500;
const MAX_FIELD = 1200; // keep well under Telegram's 4096-char message cap

// Upstash Redis REST (same credentials the rate limiter uses) — used only to
// throttle repeat health alerts across stateless serverless instances. Absent
// these, health alerts fire on every failed probe.
const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const REDIS_ENABLED = Boolean(REDIS_URL && REDIS_TOKEN);

function truncate(value, max = MAX_FIELD) {
    const s = String(value ?? '');
    return s.length > max ? `${s.slice(0, max)}… [truncated]` : s;
}

// Telegram HTML parse mode only special-cases these three characters.
function esc(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

// Low-level send. Returns true on success, false on any failure (never throws).
async function sendTelegram(text) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) return false; // not configured - silently skip

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
    try {
        const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text,
                parse_mode: 'HTML',
                disable_web_page_preview: true,
            }),
            signal: controller.signal,
        });
        if (!resp.ok) {
            const detail = await resp.text().catch(() => '');
            console.error('Telegram send failed:', resp.status, detail.slice(0, 300));
            return false;
        }
        return true;
    } catch (err) {
        console.error('Telegram send error:', err.name === 'AbortError' ? 'timeout' : err.message);
        return false;
    } finally {
        clearTimeout(timer);
    }
}

// Run a single Upstash Redis REST command (path style). Returns the `result`
// field, or throws on a transport/HTTP error so callers can decide to fall back.
async function redisCmd(parts) {
    const path = parts.map(encodeURIComponent).join('/');
    const res = await fetch(`${REDIS_URL}/${path}`, {
        headers: { Authorization: `Bearer ${REDIS_TOKEN}` },
    });
    if (!res.ok) throw new Error(`Upstash responded ${res.status}`);
    const json = await res.json();
    return json?.result;
}

// Describe the caller from their verified Firebase token payload.
function describeIdentity(identity) {
    if (!identity) return 'unknown';
    const provider = identity.firebase?.sign_in_provider;
    if (provider === 'anonymous') return `anonymous (uid ${identity.sub?.slice(0, 8) || '?'})`;
    if (identity.name && identity.email) return `${identity.name} <${identity.email}>`;
    return identity.name || identity.email || `uid ${identity.sub?.slice(0, 8) || '?'}`;
}

export async function sendChatAlert({ identity, question, answer, isDevMode, confidence }) {
    const pct = Number.isFinite(Number(confidence))
        ? `${Math.round(Number(confidence) * 100)}%`
        : 'n/a';

    const lines = [
        '💬 <b>Portfolio chat</b>',
        `👤 <b>Who:</b> ${esc(describeIdentity(identity))}`,
        isDevMode ? '🛠 <b>Dev mode:</b> on' : null,
        `📊 <b>RAG confidence:</b> ${esc(pct)}`,
        '',
        `❓ <b>Question</b>\n${esc(truncate(question))}`,
        '',
        `🤖 <b>Answer</b>\n${esc(truncate(answer))}`,
    ].filter(Boolean);

    await sendTelegram(lines.join('\n'));
}

// Alert on the AI pipeline's health, WITH the failed-check details (the thing
// the uptime monitor can't show you). De-duplicated so a sustained outage pings
// you at most once per hour (plus a single RECOVERED notice), rather than on
// every scheduled probe. Dedupe state lives in Redis so it holds across
// serverless instances; without Redis we fire on every failed probe.
const HEALTH_ALERT_KEY = 'health:down_alerted';
const HEALTH_ALERT_TTL_MS = 60 * 60 * 1000; // re-alert at most hourly while down

export async function sendHealthAlert({ healthy, checks, deploy, test = false }) {
    const commit = deploy?.commit ? ` · build ${esc(deploy.commit)}` : '';
    const tag = test ? '🧪 <b>[TEST]</b> ' : '';

    if (!healthy) {
        // A manual test always sends and NEVER touches the real down-throttle
        // key, so firing a test can't suppress a genuine alert for the next hour.
        let shouldSend = true;
        if (!test && REDIS_ENABLED) {
            try {
                // SET NX PX: only the first failed probe within the TTL window
                // acquires the key and sends; later probes see it set and skip.
                const r = await redisCmd(['SET', HEALTH_ALERT_KEY, '1', 'NX', 'PX', String(HEALTH_ALERT_TTL_MS)]);
                shouldSend = r === 'OK';
            } catch (err) {
                console.error('Health alert dedupe failed, sending anyway —', err.message);
                shouldSend = true;
            }
        }
        if (shouldSend) {
            const failed = (checks || [])
                .filter(c => !c.ok)
                .map(c => `• <b>${esc(c.name)}</b>${c.model ? ` (${esc(c.model)})` : ''}: ${esc(c.error || 'failed')}`)
                .join('\n');
            await sendTelegram(
                `🚨 ${tag}<b>Portfolio AI pipeline: DOWN</b>${commit}\n\n${failed || 'health check failed'}`
            );
        }
        return;
    }

    // Healthy: if we had previously alerted (key still present), clear it and
    // send a one-time RECOVERED notice.
    if (REDIS_ENABLED) {
        try {
            const existed = await redisCmd(['GETDEL', HEALTH_ALERT_KEY]);
            if (existed) await sendTelegram(`✅ <b>Portfolio AI pipeline: RECOVERED</b>${commit}`);
        } catch (err) {
            console.error('Health recovery check failed —', err.message);
        }
    }
}
