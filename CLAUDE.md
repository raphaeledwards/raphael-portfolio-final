# Project notes for Claude Code

**Sections:** [🔴 Active / pending](#-active--pending) · [📘 Style guides](#-style-guides) · [🗄 Closed](#-closed)

---

## 🔴 Active / pending

### ~~AI endpoint hardening~~ — RESOLVED 2026-12-20

A security-hardening pass (2026-12-14) touched `api/chat.js`, `api/embed.js`, `src/firebase.js`, `src/components/ChatInterface.jsx`, and `firestore.rules`. **Closed out 2026-12-20**: a real `GEMINI_API_KEY` was set (note: must be an AI-Studio-issued key, `https://aistudio.google.com/apikey`, and the env var name must be exactly `GEMINI_API_KEY` with no `VITE_` prefix — a prefixed name would inline the secret into the public client bundle), and a real chat response was confirmed live with no AppCheck/auth errors. App Check uses `ReCaptchaEnterpriseProvider` (not `ReCaptchaV3Provider` — Google deprecated the classic v3-only App Check provider in favor of "Fraud Defense"/Enterprise). `APP_CHECK_ENFORCE=true` is now set, so App Check actively blocks unverified requests rather than just logging them.

If chat breaks again in the future, the most likely causes, in order: `GEMINI_API_KEY` unset/invalid in Vercel, the key not being an AI-Studio key, or a caller sending the old `{ prompt }` shape instead of `{ question, context, isDevMode, confidence }`.

### ~~Dependency upgrades~~ — RESOLVED 2026-12-20 (Dependabot queue now empty)

`npm audit fix` cleared `cross-spawn` / `websocket-driver` / a `semver` ReDoS (all non-breaking). **Vite was bumped 5.x → 6.4.6** (2026-12-20) — resolved a critical dev-server-only RCE (GHSA-p4f5-76q4-ffq7, CVE-2026-140097) plus the `esbuild` alert (6.4.6 pins `esbuild@^0.25.0`). Confirmed safe via full build + prerender pipeline + dev-server smoke test; `@vitejs/plugin-react@4.7.0` already supports Vite 6. *(Correction: an earlier version of this note said this needed `vite@8.x` — it didn't; 6.4.6 was enough.)*

**`firebase` 12.6.0 → 13.5.1 merged 2026-12-20** (Dependabot PR #8, squashed as `61f862d`) — pulled `@grpc/grpc-js` `~1.9.0` → `~1.14.7`, clearing the last two open alerts (a **high**-severity `getAuthContext` cert-verification bug + a **low**-severity error-message leak). `npm audit` now reports **0 vulnerabilities** and the Dependabot queue is empty. None of the v13 breaking changes touched us (Firebase AI Logic — unused, we use `@google/generative-ai`; `UpdateData<T>` — TS-only; ES5/native-fetch — fine on Node 24). Verified via clean install, full build + prerender, dev-server smoke test (all firebase/* imports resolve), and the `@grpc/grpc-js` Node lib confirmed still absent from the browser `dist/` bundle (the only "grpc" string there is the `grpcFlowControlWindow` Firestore config prop). On prod post-deploy: home loads 200 and `/api/chat` correctly returns `401 {"error":"Sign in required."}` for an unauthenticated request (App Check guard runs, no 500). The authenticated round-trip (sign-in → App Check token → real Gemini reply) was **confirmed working live by Raphael 2026-12-20** — bump fully verified end-to-end.

Note: `@firebase/util@1.15.4` declares `engines.node >=24.12.0`; local was 24.11.1 (EBADENGINE warning only — build fine, and Vercel's build passed, so its runtime is ≥24.12).

### ~~Shared-storage rate limiting~~ — LIVE & VERIFIED 2026-12-20

`api/_rateLimit.js` was rewritten so `isRateLimited` is **async** and uses Upstash Redis (fixed-window `INCR` + `PEXPIRE NX` over the REST API) whenever `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (or the `KV_*` aliases Vercel's integration sets) are present. Absent those env vars it falls back to the original per-instance in-memory limiter; on an Upstash error it also falls back rather than failing the request (auth + App Check still gate the endpoint). `chat.js` and `embed.js` now `await isRateLimited(...)`.

**Provisioned via the Vercel Upstash integration (DB `upstash-kv-byzantine-magnet`) and confirmed live:** 21 unauthenticated `POST /api/chat` from one IP returned `401` for the first 20 then `429` on #21 — the exact cutoff proves limits are counted in shared Redis across serverless instances (the old in-memory limiter couldn't count to exactly 20 across instances). Note the rate-limit check runs *before* auth in `chat.js`, which is what makes the `429` path testable without a signed-in session. Chat limit is 20/5min per IP; embed is 120/5min.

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
