// Runs the real api/* handlers with the network faked: Google's signing keys
// are swapped for a locally generated pair, so genuine signature checks run.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';

const PROJECT = 'test-project';
const SENDER = '123456';

// Module-level config is read at import time, so clear it before importing.
for (const key of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) {
    delete process.env[key];
}

const { publicKey, privateKey } = await generateKeyPair('RS256');
const jwks = { keys: [{ ...(await exportJWK(publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' }] };

let failing;        // substring of URLs that should return a 500
let telegram;       // texts sent to Telegram
let geminiRequests; // bodies sent to Gemini

const json = (body, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

globalThis.fetch = async (input, init) => {
    const url = String(input?.url ?? input);
    if (failing && url.includes(failing)) return json({ error: { message: 'simulated failure' } }, 500);
    if (url.includes('jwk')) return json(jwks);
    if (url.includes('/sendMessage')) {
        telegram.push(JSON.parse(init.body).text);
        return json({ ok: true });
    }
    if (url.includes('/getMe')) return json({ ok: true });
    if (url.includes('generativelanguage.googleapis.com')) {
        geminiRequests.push({ url, body: String(init?.body) });
        return url.includes('mbedContent')
            ? json({ embeddings: [{ values: [0.1, 0.2] }], embedding: { values: [0.1, 0.2] } })
            : json({ candidates: [{ content: { role: 'model', parts: [{ text: 'Hello from the model' }] } }] });
    }
    throw new Error(`Unexpected request in test: ${url}`);
};

const { default: chat } = await import('../api/chat.js');
const { default: embed } = await import('../api/embed.js');
const { default: health } = await import('../api/health.js');
const { CHAT_MODEL, EMBED_MODEL } = await import('../api/_models.js');

const sign = (issuer, audience, claims = {}) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: 'k1' })
        .setSubject('visitor-1').setIssuedAt().setIssuer(issuer).setAudience(audience)
        .setExpirationTime('5m').sign(privateKey);

const authToken = await sign(`https://securetoken.google.com/${PROJECT}`, PROJECT, {
    name: 'Jane Visitor', email: 'jane@example.com', firebase: { sign_in_provider: 'google.com' },
});
const appCheckToken = await sign(`https://firebaseappcheck.googleapis.com/${SENDER}`, `projects/${PROJECT}`);
const signedIn = { authorization: `Bearer ${authToken}`, 'x-firebase-appcheck': appCheckToken };

let nextIp = 0;
let ip;

async function call(handler, { method = 'POST', headers = {}, body = {}, query = {} } = {}) {
    const res = {
        headers: {},
        setHeader(k, v) { this.headers[k] = v; },
        status(code) { this.code = code; return this; },
        json(payload) { this.body = payload; return this; },
    };
    await handler({ method, headers: { 'x-real-ip': ip, ...headers }, body, query }, res);
    return res;
}

beforeEach(() => {
    ip = `10.0.0.${++nextIp}`; // fresh rate-limit window per test
    failing = null;
    telegram = [];
    geminiRequests = [];
    Object.assign(process.env, {
        GEMINI_API_KEY: 'test-key',
        VITE_FIREBASE_PROJECT_ID: PROJECT,
        VITE_FIREBASE_MESSAGING_SENDER_ID: SENDER,
        APP_CHECK_ENFORCE: 'true',
        HEALTH_CHECK_TOKEN: 'health-token',
        TELEGRAM_BOT_TOKEN: 'bot',
        TELEGRAM_CHAT_ID: 'chat',
    });
});

test('chat answers a signed-in visitor and alerts Telegram', async () => {
    const res = await call(chat, { headers: signedIn, body: { question: 'Who are you?', context: 'Bio', confidence: 0.9 } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body, { text: 'Hello from the model', model: CHAT_MODEL });
    assert.ok(geminiRequests[0].url.includes(CHAT_MODEL));
    assert.ok(geminiRequests[0].body.includes('AI Digital Twin'), 'server-owned persona is sent');
    assert.equal(telegram.length, 1);
    assert.match(telegram[0], /jane@example\.com/);
});

test('chat still answers when Telegram is down', async () => {
    failing = '/sendMessage';
    const res = await call(chat, { headers: signedIn, body: { question: 'Hi' } });
    assert.equal(res.code, 200);
});

test('embed returns a vector', async () => {
    const res = await call(embed, { headers: signedIn, body: { text: 'hello' } });
    assert.equal(res.code, 200);
    assert.deepEqual(res.body.embedding, [0.1, 0.2]);
    assert.ok(geminiRequests[0].url.includes(EMBED_MODEL));
});

for (const [name, handler, body] of [['chat', chat, { question: 'Hi' }], ['embed', embed, { text: 'Hi' }]]) {
    test(`${name} rejects callers that are not signed in`, async () => {
        const res = await call(handler, { headers: { 'x-firebase-appcheck': appCheckToken }, body });
        assert.equal(res.code, 401);
        assert.equal(geminiRequests.length, 0);
    });

    test(`${name} rejects a token issued for another project`, async () => {
        const foreign = await sign('https://securetoken.google.com/other', 'other');
        const res = await call(handler, { headers: { ...signedIn, authorization: `Bearer ${foreign}` }, body });
        assert.equal(res.code, 401);
    });

    test(`${name} requires App Check only when enforcement is on`, async () => {
        const headers = { authorization: signedIn.authorization };
        assert.equal((await call(handler, { headers, body })).code, 401);
        process.env.APP_CHECK_ENFORCE = '';
        assert.equal((await call(handler, { headers, body })).code, 200);
    });

    test(`${name} rejects non-POST requests and reports a missing key`, async () => {
        assert.equal((await call(handler, { method: 'GET' })).code, 405);
        delete process.env.GEMINI_API_KEY;
        assert.equal((await call(handler, { headers: signedIn, body })).code, 500);
    });

    test(`${name} returns 502 when Gemini fails`, async () => {
        failing = 'generativelanguage.googleapis.com';
        assert.equal((await call(handler, { headers: signedIn, body })).code, 502);
    });
}

test('chat rejects missing and oversized input', async () => {
    const send = async (body) => (await call(chat, { headers: signedIn, body })).code;
    assert.equal(await send({}), 400);
    assert.equal(await send({ question: 'Hi', context: 42 }), 400);
    assert.equal(await send({ question: 'x'.repeat(2001) }), 413);
    assert.equal(await send({ question: 'Hi', context: 'x'.repeat(20001) }), 413);
});

test('a visitor gets 20 full messages, each an embed call plus a chat call', async () => {
    const message = async () => {
        await call(embed, { headers: signedIn, body: { text: 'Hi' } });
        return (await call(chat, { headers: signedIn, body: { question: 'Hi' } })).code;
    };
    for (let i = 1; i <= 20; i++) assert.equal(await message(), 200, `message ${i}`);
    assert.equal(await message(), 429);
});

test('embed has its own limit of 120', async () => {
    for (let i = 1; i <= 120; i++) assert.equal((await call(embed)).code, 401, `call ${i}`);
    assert.equal((await call(embed)).code, 429);
    assert.equal((await call(chat)).code, 401, 'chat is not affected');
});

const checkHealth = () => call(health, { method: 'GET', query: { token: 'health-token' } });

test('health looks like a 404 without the right token', async () => {
    assert.equal((await call(health, { method: 'GET' })).code, 404);
    assert.equal((await call(health, { method: 'GET', query: { token: 'wrong' } })).code, 404);
    delete process.env.HEALTH_CHECK_TOKEN;
    assert.equal((await call(health, { method: 'GET' })).code, 404);
});

test('health is ok when everything responds', async () => {
    const res = await checkHealth();
    assert.equal(res.code, 200);
    assert.equal(res.body.status, 'ok');
    assert.equal(telegram.length, 0);
});

test('health is degraded, without paging, when a non-critical check fails', async () => {
    failing = 'securetoken@system';
    const res = await checkHealth();
    assert.equal(res.code, 200);
    assert.equal(res.body.status, 'degraded');
    assert.equal(telegram.length, 0);
});

test('health is unhealthy, and alerts Telegram, when a model call fails', async () => {
    failing = `${CHAT_MODEL}:generateContent`;
    const res = await checkHealth();
    assert.equal(res.code, 503);
    assert.equal(res.body.status, 'unhealthy');
    assert.equal(telegram.length, 1);
    assert.match(telegram[0], /generate/);
});
