// Per-IP rate limiting with a durable backend when one is configured.
//
// If Upstash Redis REST credentials are present in the environment, limits are
// enforced in shared storage — so they hold across Vercel's many stateless
// serverless instances. If they're absent, we fall back to a best-effort
// in-memory limiter (per-warm-instance only), which raises the cost of casual
// abuse but is NOT a strict guarantee. The function is async either way so the
// backend can be swapped without touching callers.
//
// To activate durable limiting, set (Vercel's Upstash integration sets the
// UPSTASH_* pair automatically; the KV_* names are accepted as aliases):
//   UPSTASH_REDIS_REST_URL   (or KV_REST_API_URL)
//   UPSTASH_REDIS_REST_TOKEN (or KV_REST_API_TOKEN)

const REDIS_URL = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const REDIS_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const REDIS_ENABLED = Boolean(REDIS_URL && REDIS_TOKEN);

// ---- in-memory fallback -------------------------------------------------

const hits = new Map();

function isRateLimitedInMemory(key, { limit, windowMs }) {
    const now = Date.now();

    // Sweep expired entries on every call so `hits` doesn't grow unbounded for
    // the lifetime of a warm instance.
    for (const [k, v] of hits) {
        if (now - v.windowStart > windowMs) hits.delete(k);
    }

    const entry = hits.get(key);
    if (!entry) {
        hits.set(key, { windowStart: now, count: 1 });
        return false;
    }

    entry.count += 1;
    return entry.count > limit;
}

// ---- durable (Upstash Redis REST) ---------------------------------------

// Fixed-window counter: INCR the key, and set the window's TTL only on the
// first hit (PEXPIRE ... NX) so the window doesn't slide forward on every
// request. Fixed-window can admit up to ~2x `limit` across a boundary, which
// is fine for abuse-cost control on these endpoints.
async function isRateLimitedRedis(key, { limit, windowMs }) {
    const redisKey = `rl:${key}`;
    const res = await fetch(`${REDIS_URL}/pipeline`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${REDIS_TOKEN}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify([
            ['INCR', redisKey],
            ['PEXPIRE', redisKey, windowMs, 'NX'],
        ]),
    });

    if (!res.ok) throw new Error(`Upstash responded ${res.status}`);

    const results = await res.json(); // [{ result: <count> }, { result: 0|1 }]
    const count = Number(results?.[0]?.result);
    if (!Number.isFinite(count)) throw new Error('Upstash returned no count');
    return count > limit;
}

/**
 * @returns {Promise<boolean>} true if the caller is over the limit for this window.
 */
export async function isRateLimited(key, { limit, windowMs }) {
    if (REDIS_ENABLED) {
        try {
            return await isRateLimitedRedis(key, { limit, windowMs });
        } catch (err) {
            // Fall back rather than fail the request: auth + App Check still gate
            // the endpoint, so a Redis blip shouldn't take chat/embed offline.
            console.error('Rate limiter: Upstash error, falling back to in-memory —', err);
            return isRateLimitedInMemory(key, { limit, windowMs });
        }
    }
    return isRateLimitedInMemory(key, { limit, windowMs });
}

export function getClientIp(req) {
    // x-forwarded-for is a client-extendable chain ("client, proxy1, proxy2, ...").
    // Vercel appends the real client IP as the LAST hop; earlier entries can be
    // forged by the client itself, so taking the first entry would make this
    // trivially bypassable. x-real-ip, when present, is already a single
    // trustworthy value.
    const realIp = req.headers['x-real-ip'];
    if (realIp) return realIp;

    const forwarded = req.headers['x-forwarded-for'];
    if (forwarded) {
        const parts = forwarded.split(',').map(p => p.trim()).filter(Boolean);
        if (parts.length) return parts[parts.length - 1];
    }

    return req.socket?.remoteAddress || 'unknown';
}
