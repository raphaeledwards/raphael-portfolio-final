# Project notes for Claude Code

## ⚠️ PENDING: AI endpoint hardening (App Check + chat/embed refactor) — NOT YET QA'D

**2026-12-14 — a batch of security changes landed on `api/chat.js`, `api/embed.js`, `src/firebase.js`, `src/components/ChatInterface.jsx`, and `firestore.rules`, but were never tested end-to-end because Raphael does not have `GEMINI_API_KEY` set up locally.** If a future session is asked to debug "chat isn't working," "AI assistant is broken," or anything similar on this site — **check this section before assuming it's a new bug.** The likely causes, in order:

1. **`GEMINI_API_KEY` missing** — `api/chat.js` and `api/embed.js` both hard-fail with 500 if unset. Confirm it's set in Vercel env vars.
2. **`VITE_RECAPTCHA_SITE_KEY` missing or wrong domain** — App Check (`api/_verifyAppCheck.js`) will log `[AppCheck] verification failed` but NOT block requests unless `APP_CHECK_ENFORCE=true` is also set. If that flag got set before this was verified clean, real users could get wrongly rejected.
3. **The chat request shape changed** — `api/chat.js` now expects `{ question, context, isDevMode, confidence }`, not the old single `{ prompt }` string. If any other caller of `/api/chat` still sends the old shape, it will 400.
4. **`messagingSenderId` / `projectId` env vars** — App Check token verification in `_verifyAppCheck.js` relies on `VITE_FIREBASE_MESSAGING_SENDER_ID` (used as the GCP project number) and `VITE_FIREBASE_PROJECT_ID` both being correct and present server-side.

**Do not mark this resolved until Raphael (or a session with a working Gemini key) has actually driven the live chat UI and confirmed a real response comes back with no AppCheck/auth errors in the Vercel logs.**

### Also deferred until that same QA pass: 2 remaining Dependabot findings

`npm audit fix` (non-breaking) already cleared the `cross-spawn`/`websocket-driver` alerts. Two remain, both requiring a breaking major-version bump:
- **`@grpc/grpc-js` (via `firebase`)** — fix is `firebase@13.x` (currently on `12.6.0`). Low real-world risk (this is the Node-only Firestore gRPC path; the browser bundle never includes it — confirmed absent from `dist/`), but a major bump still needs the chat/auth flow re-tested.
- **`esbuild` (via `vite`)** — fix is `vite@8.x` (currently on `^5.0.8`). Only exploitable against a locally-run `vite dev` server exposed to the network, not the deployed static build. Still a 3-major jump that could break the build config/plugins.

Deliberately not forcing these through blind (`npm audit fix --force`) without being able to verify the build and chat flow still work afterward — same blocker as above (no working `GEMINI_API_KEY` yet). Do both upgrades together with the App Check QA pass once that key exists.

## AI Lab copy style guide

`AI_LAB_ITEMS` in `src/data/portfolioData.js` are personal-build writeups for a technology-executive audience, not a developer one. When writing or revising an entry:

- **Audience**: assume the reader is a tech exec skimming a portfolio, not an engineer reading a design doc. They care about judgment, trade-offs, and outcomes — not implementation trivia.
- **Keep jargon in the tag chips only.** Framework/library/version names (ctypes, mypy, numpy, Node 22, line counts, specific SDK method names, etc.) belong in `tags`, not in `description` or `content`. If a stack detail doesn't change the reader's understanding of a *decision*, cut it.
- **Structure each `content` field as a short narrative, not a spec:**
  1. Open with the real problem the project solves, framed as a gap in what already exists — not "here's what I built."
  2. 2-4 middle paragraphs, each naming one hard problem encountered and the non-obvious judgment call made to solve it (not just what was built, but why that choice over the obvious one).
  3. Close with a one-line "lesson" — the generalizable insight, not a recap.
- **No stack dumps.** Don't open a paragraph with "Stack: X, Y, Z." Mention a technology only inline, in service of explaining a decision.
- **Don't name third-party products/IP the project depends on if asked not to** — check with the user per-project; some entries deliberately keep the underlying platform generic (e.g. "a racing simulator," not a specific game title).
- **Length**: roughly 4-6 short paragraphs, similar to the existing entries — long enough to carry a real narrative, short enough to read in a minute.

See `src/data/portfolioData.js` → `AI_LAB_ITEMS` for the current reference examples of this style.

## CLOSED: "Perimeter Watch" — agentic security concept (decided not to pursue)

Was under discussion as a possible future AI Lab entry (dashboard demo and/or blog article) tying Raphael's day-job domain into the portfolio, grounded in a real FBI IC3 advisory on an AI-driven pentesting tool. **Decided 2026-12-14: not moving forward with this as a portfolio piece.** Do not resume ideating on this unless Raphael explicitly reopens it.

Note: the *baseline technical layer* described in the original version of this note (canary/honeypot routes + rate limiting) was separately implemented for real as part of an actual security-hardening pass on this site (`/wp-admin`, `/.env`, `/.git/*` etc. rewritten to `api/canary.js`, see `vercel.json`) — that code stays, this closure is only about the AI Lab writeup/dashboard idea, not the real feature.
