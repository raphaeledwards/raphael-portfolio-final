import { GoogleGenAI } from '@google/genai';
import { isRateLimited, getClientIp } from './_rateLimit.js';
import { requireFirebaseAuth } from './_verifyAuth.js';
import { checkAppCheck } from './_verifyAppCheck.js';
import { EMBED_MODEL } from './_models.js';

const MAX_TEXT_LENGTH = 8000;
const RATE_LIMIT = { limit: 120, windowMs: 5 * 60 * 1000 };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: 'AI configuration missing on the server.' });
    }

    if (await isRateLimited(`embed:${getClientIp(req)}`, RATE_LIMIT)) {
        return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }

    try {
        await requireFirebaseAuth(req);
    } catch {
        return res.status(401).json({ error: 'Sign in required.' });
    }

    try {
        await checkAppCheck(req);
    } catch {
        return res.status(401).json({ error: 'App attestation failed.' });
    }

    const { text } = req.body || {};
    if (!text || typeof text !== 'string') {
        return res.status(400).json({ error: 'A "text" string is required.' });
    }
    if (text.length > MAX_TEXT_LENGTH) {
        return res.status(413).json({ error: 'Text too long.' });
    }

    try {
        const ai = new GoogleGenAI({ apiKey });
        // EMBED_MODEL (api/_models.js) is gemini-embedding-001: 3072-dim by
        // default and unit-normalized at full width. NOTE: its vectors live in
        // a different space than the retired text-embedding-004's, so every
        // stored embedding in Firestore must be regenerated with this same model
        // (run the admin re-index) or cosine similarity against legacy 768-dim
        // vectors scores 0.
        const response = await ai.models.embedContent({ model: EMBED_MODEL, contents: text });
        const values = response.embeddings?.[0]?.values;
        if (!values) throw new Error('No embedding returned');
        return res.status(200).json({ embedding: values });
    } catch (error) {
        console.error('Gemini embed error:', error);
        return res.status(502).json({ error: error.message || 'Gemini request failed.' });
    }
}
