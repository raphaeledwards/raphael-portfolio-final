# Project notes for Claude Code

**Sections:** [🎯 Stack Resilience Plan](#-stack-resilience--observability-plan--active) · [🔴 Active / pending](#-active--pending) · [📘 Style guides](#-style-guides) · [🗄 Closed](#-closed)

---

## 🎯 Stack Resilience & Observability Plan — ACTIVE

**Started 2026-12-20. This is the live cross-session workplan — update the checkboxes and the Session Log as work lands.** Status key: ☐ not started · ◐ in progress · ☑ done.

### Why this exists (context)
The portfolio's AI chat silently broke for weeks when Google retired the `text-embedding-004` model (404) with zero alerting — discovered only by manual testing. A follow-up stack audit (2026-12-20) found the **same failure class already recurring**: the chat model `gemini-2.5-flash` passed its Gemini-API shutdown (2026-12-01) and is being **auto-rerouted to the lighter `gemini-3.5-flash-lite`** — chat still "works" but is silently downgraded. Lesson: *upstream deprecations are invisible to Dependabot (npm packages only) and to the success-only Telegram chat alert.* This plan hardens against that class and broadens what we can detect.

### What already shipped this session (foundation — ☑ done)
- Telegram alert on every chat (`api/_notify.js` `sendChatAlert`, wired in `api/chat.js`).
- Synthetic `api/health.js` (real embed + generate calls) + free UptimeRobot monitor (5-min, email on non-2xx).
- `api/health.js` pushes failure DETAILS to Telegram (`sendHealthAlert`, Redis-throttled 1/hr + RECOVERED notice) — because the free monitor can't show the response body.
- `?simulate=down` token-guarded test hook.
- Embedding migration `text-embedding-004` → `gemini-embedding-001` + full Firestore re-index.
- RAG context size cap (fixed the 413).
- Env vars added (Vercel Production): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTH_CHECK_TOKEN`.

### Milestone 1 — Stop the silent chat-model downgrade 🔴 URGENT  ☑ DONE (verified live 2026-12-20)
Chat was being served by an unintended rerouted model (`gemini-3.5-flash-lite`).
- ☑ Confirmed against Google's live docs (aistudio.google.com/docs/deprecations): `gemini-2.5-flash` retired 2026-12-01, auto-routes to `gemini-3.5-flash-lite`. Chose **`gemini-3.6-flash`** (current GA standard flash, no shutdown date announced) over `gemini-3.8-flash` (heavy agentic/coding, overkill for portfolio Q&A).
- ☑ Centralized model ids in `api/_models.js` (`CHAT_MODEL`, `EMBED_MODEL`) — single source of truth; `chat.js`/`embed.js`/`health.js` import it. (Root-caused the drift: the id was hardcoded in 3 places.)
- ☑ Code review done (medium): fixed the one finding — the client `chat_logs` model label was a 3rd hardcoded copy; now `/api/chat` returns the model used and `ChatInterface`→`logChatEntry` records it.
- ☑ **Verified live** via `/api/health` (`7289e73`): `generate` → `gemini-3.6-flash`, `ok: true`. Caught & fixed a probe bug en route: the health check's `maxOutputTokens: 8` was consumed by the thinking model's reasoning budget → false "empty generation" 503; raised to 512 (real chat has no cap, was never affected).
- Note: `gemini-3.6-flash` has no announced shutdown date as of 2026-12-20.

### ~~App Check enforcement OFF in prod~~ — ☑ RESOLVED 2026-12-20
The `/api/health` `config.appCheckEnforced` flag reads **false** in production, but CLAUDE.md's "AI endpoint hardening" note claims `APP_CHECK_ENFORCE=true` was set. `api/_verifyAppCheck.js` only *blocks* unverified requests when `APP_CHECK_ENFORCE === 'true'` (exact string) — so App Check is currently log-only, and a script with a self-minted anonymous Firebase Auth token could call `/api/chat`/`/api/embed` directly (auth + rate limits still apply). 
- ☑ Raphael set `APP_CHECK_ENFORCE=true` in Vercel Production + redeployed (`f57a9f9`); `/api/health` confirms `appCheckEnforced: true` and chat still works (so enforcement doesn't block legitimate browser traffic).

### Milestone 2 — Migrate off the deprecated Gemini SDK  ☑ DONE (health-verified live 2026-12-20; one user check pending)
`@google/generative-ai` was EOL (support ended 2025-11-30); migrated to `@google/genai@^3.12`.
- ☑ API deltas verified against Google's live docs: `new GoogleGenAI({ apiKey })`; `ai.models.generateContent({ model, contents, config:{ systemInstruction, maxOutputTokens } })` (flat config, NOT nested `generationConfig`); `response.text` is a property getter (not a method); `ai.models.embedContent({ model, contents })` → `response.embeddings[0].values`.
- ☑ Converted `api/chat.js`, `api/embed.js`, `api/health.js`; removed old pkg. Response shapes unchanged (`{text,model}` / `{embedding}`) so clients untouched. Model ids unchanged; both SDKs hit the same REST endpoint so stored embeddings stay compatible (no re-index).
- ☑ Code review (medium): no code bugs; one verification item — embedding vector continuity across SDKs (can't be proven by build).
- ☑ Verified live via `/api/health` (`41d64ef`): both `embed` and `generate` ok through the new SDK. Build + prerender pass; 0 vulns.
- ☑ Live chat confirmed working by Raphael 2026-12-20 (with App Check enforcement on) — closes the review's embedding-continuity verification; new SDK's embeddings align with the Firestore vectors as expected.

### Milestone 3 — Broaden `/api/health` coverage  ☑ DONE (verified live 2026-12-20, `4f41cdc`)
Checks now: `embed` + `generate` (critical), `redis` + `auth-jwks` + `appcheck-jwks` + `telegram` (non-critical). All green live.
- ☑ **Firebase Auth JWKS** reachability (`AUTH_JWKS_URL`). Made it *non-critical* (not critical as first planned): Google's JWKS are `jose`-cached so a brief blip doesn't instantly break live auth, and it's infra we can't fix — so it's visibility (degraded/200), not a false page. Live: `ok` (77ms) — confirmed the endpoint returns JWKS `{keys:[…]}` (the code-review assumption).
- ☑ **Telegram Bot API** `getMe` — verifies the alert channel itself. Non-critical. Live: `ok`.
- ☑ **Firebase App Check** JWKS reachability. Non-critical. Live: `ok`.
- ☑ **Firestore gap documented in the payload** via a `notChecked` field (not silently skipped) — client SDK only; a server read needs the Admin SDK + a service-account secret this project avoids. Decision deferred: accept the gap for now. (Stretch: add a service account to probe a tiny Firestore read.)
- Skipped Unsplash HEAD check (cosmetic).

### Milestone 4 — Proactive deprecation watch  ☑ DONE 2026-12-25
Catch the *next* retirement with lead time instead of at breakage.
- ☑ A Claude scheduled task, "Gemini model retirement check", runs on the 1st of each month. It reads the ids in `api/_models.js` on `main` and looks them up on Google's deprecation page. It lives in Raphael's Claude account, not in this repo.
- ☑ It alerts if a model shuts down within 180 days, is deprecated, is missing from the page, or is **rerouted** to another model. Dates alone aren't enough: `gemini-3.7-flash` shows "N/A" but already routes to `gemini-3.8-flash`.
- ☑ Alerts are Claude app notifications, not Telegram (the bot token exists only in Vercel).
- Status 2026-12-25: `gemini-3.6-flash` has no shutdown date; `gemini-embedding-001` can shut down from **2028-05-14** (replacement `gemini-embedding-2`, which needs a full re-index).

### Milestone 5 — Dependency hygiene (low priority)  ◐ (safe bumps done; majors deferred by choice)
`npm audit` = 0 vulns.
- ☑ Safe in-range bumps via `npm update` (lockfile only, package.json ranges unchanged): `jose` 6.2.18→6.3.1, `sharp` 0.35.5→0.35.6, `autoprefixer`, `postcss`, `eslint` 9.39.x, `eslint-plugin-react-hooks`, `@babel/eslint-parser` 7.29.x, `@vercel/functions` 3.13.x, firebase patch. Build+prerender pass; 0 vulns; verified live (`0b891a9`, all health checks ok). Shipped 2026-12-20.
- ☐ Majors deliberately deferred (no concrete need; would be separate, tested upgrades): `react/react-dom@19`, `vite@8`, `tailwindcss@4`, `lucide-react@1.x`, `eslint@10`, `react-helmet-async@3`, `@vercel/functions@4`, `@babel/eslint-parser@8`, `@types/react@19`.
- ☐ Local Node `24.11.1` → `≥24.12.0` to clear the `@firebase/util` EBADENGINE warning (Vercel runtime already satisfies it).

### Milestone 6 — Automated tests for `api/*` and Firestore rules  ☑ DONE 2026-12-25
Run on every PR by `.github/workflows/test.yml`, along with a full build. No real credentials needed.
- ☑ `npm test` (`tests/api.test.js`): real `chat`/`embed`/`health` handlers with the network faked, covering auth, App Check, input limits, rate limits, and health alerting. When a check calls a new external URL, add it to the fake `fetch`.
- ☑ `npm run test:firestore` (`tests/firestore.test.js`): `firestore.rules` and `seedDatabase` in the Firestore emulator (needs Java 21+).
- Not covered: the React UI, `middleware.js`, `api/canary.js`, and the Upstash path of the rate limiter.

### Session Log (append newest at top)
- **2026-12-31 (b)** — `firestore.rules` now deploys itself: after the tests pass on `main`, the `deploy-rules` job in `test.yml` runs `scripts/deployRules.js`, which deploys only if the live rules differ and then reads them back. No stored key: Google trusts GitHub's signed token for this repo's `main` branch only (one-time setup: `scripts/setupRulesDeploy.sh`), and the account can only manage Firebase rules. Console edits get overwritten by the next push to `main`.
- **2026-12-31** — Reactions can now be undone: the button toggles, the visitor's own reaction is remembered in `localStorage`, and `firestore.rules` also allows -1 (never below 0). ~~Pending: deploy `firestore.rules` again~~ (done: ruleset `d554cf85`, read back and matches the repo; previous live ruleset was `675f78bd`). Raphael confirmed like and undo work on the live site. Accepted trade-off: a script could already push counts up, and can now push them down too.
- **2026-12-30** — Deployed `firestore.rules` to `raphael-portfolio-auth` (ruleset `675f78bd`); read the live rules back and they match the repo. Previous live ruleset was `b235e85f`, identical to the repo before #11. ~~Not yet checked: a real reaction saving on the live site.~~ (Raphael confirmed 2026-12-31.)
- **2026-12-25** — Docs audited against the code; README, both runbooks, `.env.example`, and the privacy policy corrected. Two bugs fixed: (1) chat and embed shared one rate-limit counter, so the real chat limit was ~10 messages/5min; keys are now prefixed `chat:`/`embed:`. (2) Reactions were denied by `firestore.rules` for everyone but the admin and the error was swallowed; rules now allow a +1-only update on `projects`/`blogs`, and the button reverts on failure. M6 ☑ tests added for both. M4 ☑ monthly retirement check scheduled. Seed Database now keeps reaction counts (it still wipes embeddings, so run Generate Embeddings after). ~~Pending: deploy `firestore.rules`~~ (done 2026-12-30).
- **2026-12-21** — Fixed flaky health alerting (`6c6268b`): the `generate` probe (thinking model) occasionally spiked past the 7s cap → false DOWN then immediate RECOVERED (chat was never actually down). Added `retries:1` to the critical embed/generate checks (only reports down after failing twice in a row) + raised per-attempt timeout 7s→10s. Non-critical checks unchanged. Verified live.
- **2026-12-20 (f)** — M5 safe in-range dep bumps shipped (`0b891a9`, lockfile-only) — verified live, 0 vulns. Majors deferred. M4 (deprecation watch) skipped by Raphael's choice for now. Added M6 candidate (api/* smoke tests). State: M1/M2/M3 ☑ verified live, App Check ☑, M5 safe-bumps ☑. Open: M4 (parked), M5 majors, M6.
- **2026-12-20 (e)** — M3 ☑ `/api/health` broadened: added non-critical `auth-jwks`, `appcheck-jwks`, `telegram` probes + a `notChecked` field for the Firestore gap. Verified live (`4f41cdc`): all 6 checks ok, `appCheckEnforced:true`. Code-review finding (JWKS shape) confirmed resolved. App Check + M2 chat items also closed. Remaining: M4 (deprecation watch), M5 (dep hygiene), + new candidate: zero automated test coverage on `api/*`.
- **2026-12-20 (d)** — M2 ☑ SDK migrated to `@google/genai@^3.12` across chat/embed/health; verified live via `/api/health` (`41d64ef`) — both Gemini calls ok through the new SDK. Code review clean (1 verification item: embedding continuity → needs one real chat to close). Still open for Raphael: set `APP_CHECK_ENFORCE=true` (enforcement off in prod), and the M2 live-chat retrieval check. Next: M3 (broaden health coverage) or M4/M5.
- **2026-12-20 (c)** — M1 ☑ verified live (`7289e73`): `/api/health` generate → `gemini-3.6-flash` ok. Fixed a probe bug (thinking-model ate `maxOutputTokens:8` → false 503; raised to 512). Health check also surfaced a real security finding: **App Check enforcement is OFF in prod** (`appCheckEnforced:false`) — logged as a new item for Raphael (env var). Proceeding to M2.
- **2026-12-20 (b)** — M1 code shipped (`203ca9b`): chat model → `gemini-3.6-flash`, model ids centralized in `api/_models.js`, code-review finding fixed (server reports model, client logs it). Awaiting Raphael's live verify post-deploy. Next up: M2 (SDK migration) once M1 is confirmed live.
- **2026-12-20 (a)** — Plan created. Foundation (Telegram chat+health alerts, `/api/health`, simulate hook, embedding migration, 413 fix) shipped & verified live. Stack audit done → found M1 (chat model rerouted) + M2 (SDK EOL). Next up: M1.

---

## 🔴 Active / pending

### ~~AI endpoint hardening~~ — RESOLVED 2026-12-20

A security-hardening pass (2026-12-14) touched `api/chat.js`, `api/embed.js`, `src/firebase.js`, `src/components/ChatInterface.jsx`, and `firestore.rules`. **Closed out 2026-12-20**: a real `GEMINI_API_KEY` was set (note: must be an AI-Studio-issued key, `https://aistudio.google.com/apikey`, and the env var name must be exactly `GEMINI_API_KEY` with no `VITE_` prefix — a prefixed name would inline the secret into the public client bundle), and a real chat response was confirmed live with no AppCheck/auth errors. App Check uses `ReCaptchaEnterpriseProvider` (not `ReCaptchaV3Provider` — Google deprecated the classic v3-only App Check provider in favor of "Fraud Defense"/Enterprise). `APP_CHECK_ENFORCE=true` is now set, so App Check actively blocks unverified requests rather than just logging them.

If chat breaks again in the future, the most likely causes, in order: `GEMINI_API_KEY` unset/invalid in Vercel, the key not being an AI-Studio key, or a caller sending the old `{ prompt }` shape instead of `{ question, context, isDevMode, confidence }`.

### ~~Dependency upgrades~~ — RESOLVED 2026-12-20

`npm audit fix` cleared `cross-spawn` / `websocket-driver` / a `semver` ReDoS (all non-breaking). **Vite was bumped 5.x → 6.4.6** (2026-12-20) — resolved a critical dev-server-only RCE (GHSA-p4f5-76q4-ffq7, CVE-2026-140097) plus the `esbuild` alert (6.4.6 pins `esbuild@^0.25.0`). Confirmed safe via full build + prerender pipeline + dev-server smoke test; `@vitejs/plugin-react@4.7.0` already supports Vite 6. *(Correction: an earlier version of this note said this needed `vite@8.x` — it didn't; 6.4.6 was enough.)*

**`firebase` 12.6.0 → 13.5.1 merged 2026-12-20** (Dependabot PR #8, squashed as `61f862d`) — pulled `@grpc/grpc-js` `~1.9.0` → `~1.14.7`, clearing the last two open alerts (a **high**-severity `getAuthContext` cert-verification bug + a **low**-severity error-message leak). `npm audit` now reports **0 vulnerabilities** and the Dependabot alert queue was empty as of 2026-12-20 (routine weekly version-bump PRs still arrive, per `.github/dependabot.yml`). None of the v13 breaking changes touched us (Firebase AI Logic — unused, we use a standalone Gemini SDK — `@google/genai` as of 2026-12-20, see Stack Resilience Plan M2; was `@google/generative-ai` at the time of this note; `UpdateData<T>` — TS-only; ES5/native-fetch — fine on Node 24). Verified via clean install, full build + prerender, dev-server smoke test (all firebase/* imports resolve), and the `@grpc/grpc-js` Node lib confirmed still absent from the browser `dist/` bundle (the only "grpc" string there is the `grpcFlowControlWindow` Firestore config prop). On prod post-deploy: home loads 200 and `/api/chat` correctly returns `401 {"error":"Sign in required."}` for an unauthenticated request (the Firebase Auth guard, which runs before App Check; no 500). The authenticated round-trip (sign-in → App Check token → real Gemini reply) was **confirmed working live by Raphael 2026-12-20** — bump fully verified end-to-end.

Note: `@firebase/util@1.15.4` declares `engines.node >=24.12.0`; local was 24.11.1 (EBADENGINE warning only — build fine, and Vercel's build passed, so its runtime is ≥24.12).

### ~~Shared-storage rate limiting~~ — LIVE & VERIFIED 2026-12-20

`api/_rateLimit.js` was rewritten so `isRateLimited` is **async** and uses Upstash Redis (fixed-window `INCR` + `PEXPIRE NX` over the REST API) whenever `UPSTASH_REDIS_REST_URL`/`UPSTASH_REDIS_REST_TOKEN` (or the `KV_*` aliases Vercel's integration sets) are present. Absent those env vars it falls back to the original per-instance in-memory limiter; on an Upstash error it also falls back rather than failing the request (auth + App Check still gate the endpoint). `chat.js` and `embed.js` now `await isRateLimited(...)`.

**Provisioned via the Vercel Upstash integration (DB `upstash-kv-byzantine-magnet`) and confirmed live:** 21 unauthenticated `POST /api/chat` from one IP returned `401` for the first 20 then `429` on #21 — the exact cutoff proves limits are counted in shared Redis across serverless instances (the old in-memory limiter couldn't count to exactly 20 across instances). Note the rate-limit check runs *before* auth in `chat.js`, which is what makes the `429` path testable without a signed-in session. Chat limit is 20/5min per IP; embed is 120/5min. *(Until 2026-12-25 both used the bare IP as the key and so shared one counter; since each chat message also makes an embed call, chat really cut off at ~10 messages. Keys are now prefixed per endpoint.)*

### ~~Embedding model migration (text-embedding-004 retired)~~ — RESOLVED 2026-12-20

Google **shut down `text-embedding-004` on the Gemini API on 2026-01-14** (now 404s); `api/embed.js` surfaced that as a 502 and silently broke all RAG retrieval in the chat. Migrated to the GA replacement **`gemini-embedding-001`** (3072-dim, unit-normalized at full width). *The vectors live in a different space/dimension than the old 768-dim ones*, so after deploying the model change you **must regenerate every stored embedding** via the Admin panel (**Generate Embeddings** + **Index Source Code**) — otherwise `cosineSimilarity` scores 0 against the legacy vectors (length-mismatch guard) and retrieval silently returns nothing. Confirmed working live 2026-12-20.

Follow-on 413 bug (same day): with retrieval restored, a tech/dev query pulled multiple `CODE` docs, each of which injected its **entire** raw source file into the context (`chatUtils.js` `getContextualData`) → blew past `api/chat.js` `MAX_CONTEXT_LENGTH` (20000) → `413 "Context too long."` Fixed by capping each CODE doc at 3500 chars and hard-clamping the assembled context at 18000. Other doc types were already bounded; only CODE was unbounded.

### ~~Chat observability — "who's using the AI chat" + prod health~~ — LIVE & VERIFIED 2026-12-20

Two gaps closed this session (neither was covered by Dependabot — npm packages only — nor by anything else; the portfolio had **zero** production alerting):

1. **Interaction alerts.** `api/_notify.js` (`sendChatAlert`) fires a **Telegram** message after every successful chat with who (verified identity from the Firebase token — `api/chat.js` now captures the `requireFirebaseAuth` payload it previously discarded, so alerts carry the real Google *email*, not just the UID), the question, the AI answer, dev-mode flag, and RAG confidence. Best-effort: no-ops if `TELEGRAM_BOT_TOKEN`/`TELEGRAM_CHAT_ID` are unset, swallows its own errors, 2.5s timeout so it can never hang/fail a visitor's chat. Confirmed working live via the website 2026-12-20.

2. **Synthetic health check.** `api/health.js` makes real 1-shot calls to the models the chat depends on and returns 200 / 503 with a per-check breakdown. Token-guarded (`HEALTH_CHECK_TOKEN`; a missing/wrong token 404s so it isn't a discoverable quota-burner) + light per-IP rate limit. Pointed at by a **free UptimeRobot monitor** (5-min interval) that **emails** on non-2xx — chose email because UptimeRobot paywalls Telegram/webhook alerts (Solo plan ~$144/yr, declined). This catches the *entire* class that broke embeddings for days with no signal: retired/renamed models, revoked/missing key, exhausted quota, Gemini outage, bad env after deploy. Monitor confirmed "up" 2026-12-20.

*Env vars added this session (all in Vercel Production): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HEALTH_CHECK_TOKEN`.*

> **⚠️ This section is a point-in-time record. For the CURRENT AI-stack state — chat model (`gemini-3.6-flash`), SDK (`@google/genai`), and the full `/api/health` coverage (6 checks: embed, generate, redis, auth-jwks, appcheck-jwks, telegram) — see the Stack Resilience Plan at the top.** Notably, `sendHealthAlert` was NOT abandoned: `/api/health` now **does** push failure details to Telegram (Redis-throttled, with a `?simulate=down` test hook), complementing UptimeRobot's email (Plan M3). App Check enforcement (`APP_CHECK_ENFORCE=true`) is now on in prod.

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
