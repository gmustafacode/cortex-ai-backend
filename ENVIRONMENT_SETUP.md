# CortexAI Environment Setup Guide

## 1. Quick Start
1. Copy `backend/.env.example` to `backend/.env` and fill in `MONGO_URI`, `JWT_SECRET`, and `ENCRYPTION_KEY`.
2. Copy `apps/web/.env.example` to `apps/web/.env` and set `VITE_API_URL`.
3. Install dependencies and start:
   - Backend: `cd backend && npm install && npm run dev`
   - Frontend: `cd apps/web && npm install && npm run dev`

## 2. Core Required Variables
| Variable | Purpose | Where to Obtain |
|---|---|---|
| `MONGO_URI` | MongoDB database connection | MongoDB Atlas / local MongoDB |
| `JWT_SECRET` | Signs session JWTs (32+ chars) | `openssl rand -hex 32` |
| `ENCRYPTION_KEY` | AES-256-GCM key for OAuth tokens | `openssl rand -hex 16` (32 chars) |
| `FRONTEND_URL` | CORS & OAuth redirect target | Your deployed frontend URL |
| `VITE_API_URL` | Frontend API base URL | Your backend `/api` URL |

## 3. Existing 5 Core Platforms + X & Threads
- **TikTok**: `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REDIRECT_URI` (TikTok Developer Portal)
- **YouTube**: `YOUTUBE_CLIENT_ID`, `YOUTUBE_CLIENT_SECRET`, `YOUTUBE_REDIRECT_URI` (Google Cloud Console, YouTube Data API v3)
- **Instagram**: `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET`, `INSTAGRAM_REDIRECT_URI` (HTTPS required by Meta)
- **Facebook**: `FACEBOOK_APP_ID`, `FACEBOOK_APP_SECRET`, `FACEBOOK_REDIRECT_URI` (Meta Developer App)
- **LinkedIn**: `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_REDIRECT_URI`, `LINKEDIN_VERSION=202611`
- **X**: `X_CLIENT_ID`, `X_CLIENT_SECRET`, `X_CALLBACK_URL`
- **Threads**: `THREADS_APP_ID`, `THREADS_APP_SECRET`, `THREADS_REDIRECT_URI`

## 4. Extended Platforms (25 Postiz-Catalog Integrations)
- **OAuth 2.0**: Supply `<PLATFORM>_CLIENT_ID`, `<PLATFORM>_CLIENT_SECRET`, `<PLATFORM>_REDIRECT_URI` for Reddit, Pinterest, Mastodon, Slack, Twitch, Kick, Dribbble, GMB, VK, Tumblr, Whop.
- **API Key / App Password / Bot Token / Webhook** (no server env required unless noted): Bluesky (App Password), Discord (Webhook URL), Telegram (Bot Token + Chat ID), WordPress (Site URL + App Password), Medium (Integration Token), Dev.to (API Key), Hashnode (PAT + Publication ID), Listmonk (Domain + API Key), Lemmy (Instance + Credentials), Nostr (Private Key), Moltbook (API Key), Farcaster (`NEYNAR_API_KEY` + Signer UUID).

## 5. Payment Providers
- **Paddle** (preferred Merchant of Record): `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `PADDLE_SANDBOX`, and `PADDLE_PRICE_*` IDs. Webhook endpoint: `/api/billing/webhook/paddle`.
- **Safepay**: `SAFEPAY_API_KEY`, `SAFEPAY_WEBHOOK_SECRET`. Webhook endpoint: `/api/billing/webhook/safepay`.
- **Stripe**: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`. Webhook endpoint: `/api/billing/webhook`.
