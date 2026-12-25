import { GoogleGenAI } from '@google/genai';
import { isRateLimited, getClientIp } from './_rateLimit.js';
import { requireFirebaseAuth } from './_verifyAuth.js';
import { checkAppCheck } from './_verifyAppCheck.js';
import { buildSystemInstruction } from './_systemPrompt.js';
import { sendChatAlert } from './_notify.js';
import { CHAT_MODEL } from './_models.js';

const MAX_QUESTION_LENGTH = 2000;
const MAX_CONTEXT_LENGTH = 20000;
const RATE_LIMIT = { limit: 20, windowMs: 5 * 60 * 1000 };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST');
        return res.status(405).json({ error: 'Method not allowed' });
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        return res.status(500).json({ error: 'AI configuration missing on the server.' });
    }

    // Prefixed so chat and embed count separately: every chat message also
    // makes an embed call, so a shared key would halve the real chat limit.
    if (await isRateLimited(`chat:${getClientIp(req)}`, RATE_LIMIT)) {
        return res.status(429).json({ error: 'Too many requests. Please slow down.' });
    }

    let identity;
    try {
        identity = await requireFirebaseAuth(req);
    } catch {
        return res.status(401).json({ error: 'Sign in required.' });
    }

    try {
        await checkAppCheck(req);
    } catch {
        return res.status(401).json({ error: 'App attestation failed.' });
    }

    // The client only ever sends the question and the RAG context it
    // retrieved - never the system/persona rules. Those are owned entirely
    // by _systemPrompt.js so a caller that skips the UI and hits this
    // endpoint directly can't substitute or erase them.
    const { question, context, isDevMode, confidence } = req.body || {};
    if (!question || typeof question !== 'string') {
        return res.status(400).json({ error: 'A "question" string is required.' });
    }
    if (question.length > MAX_QUESTION_LENGTH) {
        return res.status(413).json({ error: 'Question too long.' });
    }
    if (context !== undefined && typeof context !== 'string') {
        return res.status(400).json({ error: '"context" must be a string.' });
    }
    if ((context || '').length > MAX_CONTEXT_LENGTH) {
        return res.status(413).json({ error: 'Context too long.' });
    }

    const userTurn = context
        ? `=== RETRIEVED CONTEXT START ===\n${context}\n=== RETRIEVED CONTEXT END ===\n\n=== USER QUESTION ===\n${question}`
        : `The user asked a question, but no context was retrieved for it.\n\n=== USER QUESTION ===\n${question}\n\nState clearly that you don't have access to that information in your current context. Do not make up an answer.`;

    try {
        const ai = new GoogleGenAI({ apiKey });
        const response = await ai.models.generateContent({
            model: CHAT_MODEL,
            contents: userTurn,
            config: {
                systemInstruction: buildSystemInstruction({ isDevMode: Boolean(isDevMode), confidence: Number(confidence) || 1 })
            }
        });
        // @google/genai exposes text as a property getter (not a method);
        // it can be undefined if the model returned no text part.
        const text = response.text ?? '';

        // Best-effort "who's using the chat" alert. Never fails the request:
        // sendChatAlert swallows its own errors and is time-capped internally.
        await sendChatAlert({ identity, question, answer: text, isDevMode, confidence });

        // Report the model actually used so the client can log it accurately
        // rather than hardcoding a (drift-prone) copy of the id.
        return res.status(200).json({ text, model: CHAT_MODEL });
    } catch (error) {
        console.error('Gemini chat error:', error);
        return res.status(502).json({ error: error.message || 'Gemini request failed.' });
    }
}
