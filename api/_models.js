// Single source of truth for the Gemini model ids this project calls.
//
// Why this file exists: the chat model id was previously hardcoded in several
// places (api/chat.js, api/health.js, a log label in src/utils/chatUtils.js).
// When Google retired text-embedding-004 and later rerouted gemini-2.5-flash,
// that duplication is exactly what made the fix error-prone and the drift
// invisible. Change a model here and every server caller updates together.
//
// Deprecation watch (verify against https://aistudio.google.com/docs/deprecations):
//   - CHAT_MODEL  gemini-3.6-flash  — GA, no shutdown date announced as of 2026-12-20.
//                 (Replaced gemini-2.5-flash, which was retired 2026-12-01 and
//                  silently auto-routed to the lighter gemini-3.5-flash-lite.)
//   - EMBED_MODEL gemini-embedding-001 — GA, earliest shutdown 2028-05-14
//                 (replacement: gemini-embedding-2, needs a full re-index).
//                 (Replaced text-embedding-004, retired 2026-01-14.)

export const CHAT_MODEL = 'gemini-3.6-flash';
export const EMBED_MODEL = 'gemini-embedding-001';
