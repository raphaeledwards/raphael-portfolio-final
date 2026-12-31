# Firebase Auth Recovery Checklist

**Symptom:** Admin login (Google sign-in) is broken on prod. Suspected cause: service accounts and/or APIs were deleted in the underlying Google Cloud project.

**Status: RESOLVED (2026-10-21).** Root cause was not deleted service accounts/APIs (project, OAuth client, and GCP APIs were all intact) — it was missing Vercel environment variables. All six `VITE_FIREBASE_*` vars plus `VITE_ADMIN_EMAILS` were absent from Vercel's Production/Preview environments, which made `firebase.js`'s init throw (`auth` became `null`) and then made the Admin Console's email allowlist check fail even after login started working. Fixed by adding all 7 vars in Vercel as **Config** type (not Secret — Vite inlines `VITE_`-prefixed vars into the public bundle regardless, so Vercel itself warns against marking them Sensitive) and redeploying. Confirmed working end-to-end: login, Admin Console, Seed Database.

This checklist below was written before the real cause was found and wasn't actually followed to resolution — kept for reference in case auth breaks again for a *different* reason, but don't treat it as the fix that worked.

> **⚡ Fastest first check (added 2026-12-20):** hit `https://<domain>/api/health?token=<HEALTH_CHECK_TOKEN>` before working through anything below. Its `config` block shows whether `firebaseProject`, `gemini`, `appCheckEnforced`, etc. are set on the live deploy, and its `checks` array probes the Gemini models + the `auth-jwks`/`appcheck-jwks` endpoints Firebase Auth/App Check depend on. That often points straight at the broken dependency. (Note: App Check enforcement is now ON in prod — `APP_CHECK_ENFORCE=true` — so a bad/missing App Check token will 401 `/api/chat` and `/api/embed`, separate from Firebase Auth.) See `CLAUDE.md` for the current AI-stack state.

## 0. Get the exact error first

Try logging in on prod, open browser DevTools console, note the Firebase error code (`auth/unauthorized-domain`, `auth/operation-not-allowed`, `deleted_client`, etc.). That code points directly at which step below is the actual problem — check this before working through the rest blind.

## 1. Confirm the Firebase project still exists

- [ ] Get `VITE_FIREBASE_PROJECT_ID` from Vercel project env vars.
- [ ] Confirm that project still exists at console.firebase.google.com.
- [ ] If it's gone entirely: everything below needs rebuilding from scratch (new project, new config, new env vars everywhere, existing Firestore data/users lost).

## 2. Firebase Console checks (same project)

- [ ] **Authentication → Sign-in method** — is Google still enabled?
- [ ] **Authentication → Settings → Authorized domains** — still lists `raphaeljedwards.com` (and any Vercel preview domain you test against)?
- [ ] **Firestore Database** — does the database instance still exist?
- [ ] **Project Settings → General → Your apps → Web app** — does the registered web app's config (API key, auth domain, etc.) still match what's in Vercel's `VITE_FIREBASE_*` env vars? If the key was regenerated or the app re-registered, update Vercel to match.

## 3. Google Cloud Console checks (console.cloud.google.com, same project)

- [ ] **APIs & Services → Enabled APIs** — confirm **Identity Toolkit API** (backs Firebase Auth) and **Cloud Firestore API** are enabled.
- [ ] **APIs & Services → Credentials** — confirm the **OAuth 2.0 Client ID** (auto-created by Firebase when Google sign-in was first enabled) still exists. A deleted one produces exactly this symptom — the console shows `deleted_client`. **Fix:** toggle the Google provider off then on again in Firebase Auth (step 2) — this regenerates the OAuth client automatically.
- [ ] Same Credentials page — confirm the **Browser API key** backing `VITE_FIREBASE_API_KEY` still exists and hasn't been regenerated.

## 4. Gemini API key (separate from Firebase Auth, same cleanup risk)

`api/chat.js` and `api/embed.js` both read `GEMINI_API_KEY` server-side (Vercel env, no `VITE_` prefix). Unrelated to Firebase Auth, but worth checking it wasn't caught in the same deletion sweep.

- [ ] Confirm the key is still valid at aistudio.google.com/app/apikey (or wherever it was provisioned).

## 5. If login works but writes fail

Firestore **writes** (seeding, embeddings) only succeed for the admin UID hardcoded in `firestore.rules`. The committed file has had the real UID since 2026-11-21, but a recreated Firebase project or user gets a new UID.

- [ ] Compare the UID in the Admin Console's "Authenticated User" panel with the one in `firestore.rules`; update the file if they differ (it appears several times).
- [ ] Push the updated file to `main`; GitHub Actions deploys it (check the "Deploy Firestore rules" job). If that job is failing, run `firebase deploy --only firestore:rules`.

## 6. After auth + rules are fixed — re-seed content

Signed-out visitors and the static pages read `src/data/portfolioData.js` directly. Signed-in users, and so the AI chat, read projects, expertise, and blog posts from Firestore. After changing any of those three and deploying, push them through (AI Lab items are never stored in Firestore, so they only need a deploy):

1. Log into the site, open Admin Console (lock icon in footer).
2. Click **"⚡ Seed Database"** → confirm. Replaces the project, expertise, and blog documents with the deployed `portfolioData.js`, wiping their embeddings (reaction counts are kept).
3. Click **"Generate Embeddings"** → confirm. Required after every seed: until it runs, the AI chat falls back to keyword matching for that content.
