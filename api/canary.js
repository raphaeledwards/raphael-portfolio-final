import { getClientIp } from './_rateLimit.js';

// Honeypot sink for paths with zero legitimate traffic on this static React
// site (/wp-admin, /.env, /.git/config, ...) - see vercel.json's rewrites.
// Observe-and-narrate only: this never blocks, challenges, or probes back at
// the caller, it just logs the hit (visible in Vercel's function logs /
// any log-drain hooked up there) and returns the same 404 a real unknown
// path would get, so a hit here is indistinguishable from the outside.
export default async function handler(req, res) {
    const { path, sub } = req.query || {};

    console.warn('[CANARY]', JSON.stringify({
        ts: new Date().toISOString(),
        ip: getClientIp(req),
        path: path || 'unknown',
        sub: sub || '',
        requestedUrl: req.url,
        method: req.method,
        userAgent: req.headers['user-agent'] || ''
    }));

    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    try {
        const proto = req.headers['x-forwarded-proto'] || 'https';
        const upstream = await fetch(`${proto}://${req.headers.host}/404.html`);
        if (upstream.ok) {
            return res.status(404).send(await upstream.text());
        }
    } catch {
        // fall through to the plain fallback below
    }

    return res.status(404).send('<!doctype html><title>404 Not Found</title><h1>404 Not Found</h1>');
}
