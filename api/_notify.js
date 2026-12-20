// Fire a Telegram alert when someone interacts with the AI chat.
//
// Config (both required, else this no-ops silently):
//   TELEGRAM_BOT_TOKEN  - from @BotFather when you create the bot
//   TELEGRAM_CHAT_ID    - your own chat id (the bot messages you)
//
// This is best-effort observability, NOT part of the request contract: it
// never throws and never blocks the chat response on a failure. If Telegram
// is slow or down, the visitor still gets their answer. We await it (rather
// than fire-and-forget) because Vercel serverless can freeze/kill a function
// the moment the HTTP response is flushed, so post-response background work
// is unreliable here - a short AbortController timeout caps the added latency.

const TELEGRAM_TIMEOUT_MS = 2500;
const MAX_FIELD = 1200; // keep well under Telegram's 4096-char message cap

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

// Describe the caller from their verified Firebase token payload.
function describeIdentity(identity) {
    if (!identity) return 'unknown';
    const provider = identity.firebase?.sign_in_provider;
    if (provider === 'anonymous') return `anonymous (uid ${identity.sub?.slice(0, 8) || '?'})`;
    const label = identity.name || identity.email || `uid ${identity.sub?.slice(0, 8) || '?'}`;
    // Show both name and email when we have them and they differ.
    if (identity.name && identity.email) return `${identity.name} <${identity.email}>`;
    return label;
}

export async function sendChatAlert({ identity, question, answer, isDevMode, confidence }) {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    const chatId = process.env.TELEGRAM_CHAT_ID;
    if (!token || !chatId) return; // not configured - silently skip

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

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TELEGRAM_TIMEOUT_MS);
    try {
        const resp = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: lines.join('\n'),
                parse_mode: 'HTML',
                disable_web_page_preview: true,
            }),
            signal: controller.signal,
        });
        if (!resp.ok) {
            const detail = await resp.text().catch(() => '');
            console.error('Telegram alert failed:', resp.status, detail.slice(0, 300));
        }
    } catch (err) {
        console.error('Telegram alert error:', err.name === 'AbortError' ? 'timeout' : err.message);
    } finally {
        clearTimeout(timer);
    }
}
