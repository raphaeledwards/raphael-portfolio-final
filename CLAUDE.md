# Project notes for Claude Code

**Sections:** [🔴 Active / pending](#-active--pending) · [📘 Style guides](#-style-guides) · [🗄 Closed](#-closed)

---

## 🔴 Active / pending

### AI endpoint hardening — App Check verified live, Gemini key still needed

A security-hardening pass (2026-12-14) touched `api/chat.js`, `api/embed.js`, `src/firebase.js`, `src/components/ChatInterface.jsx`, and `firestore.rules`.

**App Check is confirmed working end-to-end as of 2026-12-20** — `X-Firebase-AppCheck` is present on live requests with a valid `recaptcha_enterprise`-provider token. Client uses `ReCaptchaEnterpriseProvider` (not `ReCaptchaV3Provider` — Google deprecated the classic v3-only App Check provider; the Firebase console now registers keys under "Fraud Defense"/Enterprise, so the client provider class had to match). `APP_CHECK_ENFORCE` is still unset (soft-rollout/logging-only) — flip to `true` once comfortable, see below.

**Still blocked:** no working `GEMINI_API_KEY`, so the actual chat response has never been tested. Both `/api/chat` and `/api/embed` currently 500 with `"AI configuration missing on the server."` — that's expected, not a regression.

> **If asked to debug "chat is broken" — this is almost certainly it. Check `GEMINI_API_KEY` is set in Vercel before assuming a new bug.**

**Close-out condition:** don't mark this resolved until someone with a working Gemini key has driven the live chat UI and confirmed a real response comes back. Once confirmed, also flip `APP_CHECK_ENFORCE=true` in Vercel (App Check itself is already verified working — enforcement was deliberately left off only until a real chat response could be confirmed end-to-end).

### Dependency upgrades — deferred to the same QA pass

`npm audit fix` already cleared the `cross-spawn` / `websocket-driver` alerts (non-breaking). Two remain, both needing a breaking major bump — deliberately not forced through blind:

- **`@grpc/grpc-js`** (via `firebase`) → needs `firebase@13.x` (currently `12.6.0`). Low real risk — it's the Node-only Firestore gRPC path, confirmed absent from the browser `dist/` bundle — but still needs the chat/auth flow re-tested after the bump.
- **`esbuild`** (via `vite`) → needs `vite@8.x` (currently `^5.0.8`). Only exploitable against a `vite dev` server exposed to the network, not the deployed static build. Still a 3-major jump that could break build config/plugins.

Do both together with the App Check QA pass above, once `GEMINI_API_KEY` exists.

### Tabled by request

- **Shared-storage rate limiting** (Upstash Redis, replacing the in-memory per-instance limiter in `api/_rateLimit.js`) — explicitly paused, not forgotten. Needs an Upstash database provisioned before any code changes.

---

## 📘 Style guides

### AI Lab copy

`AI_LAB_ITEMS` in `src/data/portfolioData.js` are personal-build writeups for a technology-executive audience, not a developer one. When writing or revising an entry:

- **Audience**: a tech exec skimming a portfolio, not an engineer reading a design doc — judgment, trade-offs, and outcomes, not implementation trivia.
- **Jargon stays in `tags`.** Framework/library/version names, line counts, SDK method names, etc. belong in `tags`, not `description`/`content`. If a stack detail doesn't change the reader's understanding of a *decision*, cut it.
- **No stack dumps.** Never open a paragraph with "Stack: X, Y, Z." — mention a technology only inline, in service of explaining a decision.
- **Don't name third-party products/IP** the project depends on if asked not to — check per-project; some entries deliberately stay generic (e.g. "a racing simulator," not a specific title).
- **Length**: ~4-6 short paragraphs — long enough for a real narrative, short enough to read in a minute.

**Structure each `content` field as a narrative, not a spec:**
1. Open with the real problem solved, framed as a gap in what already exists — not "here's what I built."
2. 2-4 middle paragraphs, each naming one hard problem and the non-obvious judgment call made to solve it (the *why this over the obvious choice*, not just what was built).
3. Close with a one-line lesson — the generalizable insight, not a recap.

Reference examples: `src/data/portfolioData.js` → `AI_LAB_ITEMS`.

---

## 🗄 Closed

### "Perimeter Watch" — agentic security concept (decided not to pursue)

Was under discussion as a possible AI Lab entry (dashboard demo and/or article) tying Raphael's day job (defending against AI-driven attack tooling) into the portfolio, grounded in a real FBI IC3 advisory on an AI-driven pentesting tool.

**Decided 2026-12-14: not pursuing as a portfolio piece.** Don't resume ideating on this unless Raphael explicitly reopens it.

The *baseline technical layer* this idea originally described (canary/honeypot routes + rate limiting) was separately built for real, as part of actual security hardening — `/wp-admin`, `/.env`, `/.git/*` etc. rewritten to `api/canary.js` (see `vercel.json`). That code stays; this closure is only about the writeup/dashboard idea, not the shipped feature.
