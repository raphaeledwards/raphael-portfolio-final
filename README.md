# Raphael J. Edwards - AI-Powered Portfolio

A cutting-edge portfolio application built with **React**, **Vite**, and **Tailwind CSS**, featuring a custom **RAG (Retrieval-Augmented Generation) AI Assistant** that lets visitors chat with a digital persona of Raphael.

## 🚀 Key Features

-   **🤖 RAG AI Assistant**: Uses Google Gemini API to answer questions drawing from vector-embedded context (Resume, Projects, Blog).
-   **🔥 Engagement System**: Interactive "Reaction" buttons with optimistic UI and real-time Firestore sync.
-   **📰 Curated Feed**: "Director's Cut" tab featuring a custom feed of external artifacts with personal analysis.
-   **🔎 Advanced Blog UX**: Client-side filtering (tags), sorting (date), and scalable pagination.
-   **🔐 Secure Admin Panel**: Decoupled administration area for content management.
-   **⚡ High Performance**: Lazy loading, optimized code splitting, and fast initial paint.
-   **🛠️ Developer Mode**: "Index Source Code" feature allows the AI to answer technical questions about the codebase itself.
-   **🛡️ Hardened AI endpoints**: `/api/chat` and `/api/embed` are gated by Firebase Auth + App Check (reCAPTCHA Enterprise attestation) and per-IP rate limiting (Upstash Redis, in-memory fallback).
-   **📟 Observability**: a synthetic health check (`/api/health`) exercises the live Gemini models + dependencies for an external uptime monitor, and Telegram alerts fire on every chat and on any health failure. See `CLAUDE.md` → "Stack Resilience & Observability Plan".
-   **📱 Fully Responsive**: Premium mobile-first design with smooth animations.
-   **🕸️ Agent/Crawler Readable**: Every route has real static HTML and a Markdown twin generated at build time (no JS required to read content), real 404s, a build-time `sitemap.xml`/`llms.txt`, and content negotiation via `Accept: text/markdown`. See `AGENT_READINESS_PLAN.md` for the full rationale.

## 🛠️ Tech Stack

-   **Frontend**: React (Vite), Tailwind CSS, Lucide React (Icons).
-   **Backend / Serverless**: Firebase (Auth, Firestore, App Check), Vercel Serverless Functions — `api/chat.js` (chat), `api/embed.js` (embeddings), `api/health.js` (synthetic health check), `api/canary.js` (scanner honeypot), plus shared helpers (`_verifyAuth`, `_verifyAppCheck`, `_rateLimit`, `_notify`, `_models`, `_systemPrompt`). All Gemini calls run server-side, never in the client bundle.
-   **AI**: Google Gemini API via the `@google/genai` SDK — `gemini-3.6-flash` for chat, `gemini-embedding-001` for embeddings (model ids centralized in `api/_models.js`).
-   **Static generation**: `scripts/prerender.js` (postbuild step) generates per-route static HTML + Markdown, a real sitemap, and `llms.txt` from `portfolioData.js`; `middleware.js` handles `Accept`-header content negotiation.
-   **Deployment**: Vercel (SPA + static routes).

## ⚙️ Setup & Installation

1.  **Clone the repository:**
    ```bash
    git clone https://github.com/yourusername/raphael-portfolio-final.git
    cd raphael-portfolio-final
    ```

2.  **Install dependencies:**
    ```bash
    npm install
    ```

3.  **Environment Variables:**
    Copy `.env.example` to `.env` and fill in the values — it's the authoritative, commented list. At minimum you need the Firebase web config (`VITE_FIREBASE_*`), `GEMINI_API_KEY` (server-only, **no** `VITE_` prefix — Vite inlines `VITE_*` into the public bundle), and `VITE_ADMIN_EMAILS` (UI-only admin gate; real enforcement is in `firestore.rules`).

    The remaining vars in `.env.example` are **optional** and enable the hardening/observability layers — the app runs without them, degrading gracefully:
    - `VITE_RECAPTCHA_SITE_KEY` + `APP_CHECK_ENFORCE` — Firebase App Check attestation on the API routes.
    - `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN` (or Vercel's `KV_*` aliases) — durable cross-instance rate limiting (falls back to in-memory if absent).
    - `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` — chat + health-failure alerts (no-ops if unset).
    - `HEALTH_CHECK_TOKEN` — guards `/api/health` (required to use the health check).

4.  **Run Locally:**
    ```bash
    npm run dev
    ```

## 🔐 Admin & Content Management

1.  **Access**: Click the lock icon in the footer (or "Admin" in header if logged in via AI chat).
2.  **Authentication**: Only emails listed in `VITE_ADMIN_EMAILS` can access the panel.
3.  **Seeding Database**:
    -   Content is managed locally in `src/data/portfolioData.js`.
    -   Click **"⚡ Seed Database"** in the Admin Panel to upload this data to Firestore.
    -   Click **"Generate Embeddings"** to vectorize the data for the AI.
4.  **Indexing Source Code**:
    -   Run `npm run build` locally to generate the manifest.
    -   In Admin Panel, click **"Index Source Code"** to let the AI "read" your latest code.

## 📦 Deployment

This project is configured for **Vercel**.
-   `npm run build` runs `prebuild` (source manifest) → `vite build` → `postbuild` (OG image + `scripts/prerender.js`, which writes static HTML/Markdown/sitemap/404 pages for every route into `dist/`).
-   `middleware.js` serves the Markdown twin instead of HTML when a request's `Accept` header prefers `text/markdown`.
-   Ensure you add all Environment Variables to your Vercel Project Settings — **for both Production and Preview scopes**. `VITE_`-prefixed vars should be set as **Config/Plaintext**, not Secret/Sensitive (Vite inlines them into the public bundle regardless, so marking them Sensitive just makes them write-only in the dashboard without adding real secrecy). The server-only vars (`GEMINI_API_KEY`, `TELEGRAM_*`, `HEALTH_CHECK_TOKEN`, `UPSTASH_*`) have no prefix and should stay **Secret**.
-   **Uptime monitoring**: point a free external monitor (e.g. UptimeRobot) at `https://<domain>/api/health?token=<HEALTH_CHECK_TOKEN>` on a short interval. It returns `200` when the AI pipeline is healthy and `503` when a critical check (embed/generate) fails; `/api/health` also pushes failure details to Telegram directly. This is what catches silent upstream breakage (e.g. a deprecated model) within minutes.

---
&copy; 2026 Raphael J. Edwards
