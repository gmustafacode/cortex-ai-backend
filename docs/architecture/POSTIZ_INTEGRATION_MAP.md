# Postiz -> CortexAI Social Media Integration Map (32 Platforms)

## 1. Existing Core Integrations (Preserved & Live-Tested)
| Platform | Auth Flow | Capabilities | Status Classification |
|---|---|---|---|
| **TikTok** | OAuth 2.0 + PKCE (`/api/social/tiktok/*`) | Photo & Video upload (Content Posting API v2), channel stats | **Live-tested** (sandbox/production audit depends on TikTok app review for public direct post) |
| **YouTube** | Google OAuth 2.0 (`/api/social/youtube/*`) | Long Videos, YouTube Shorts (`#Shorts`), Custom Thumbnails (`thumbnails/set`), privacy (`public`/`unlisted`/`private`), scheduled `publishAt`, auto token refresh, channel analytics | **Live-tested** (34 unit + OAuth regression tests passing; live channel upload uses connected Google OAuth credentials) |
| **Instagram** | Meta Graph OAuth (`INSTAGRAM_REDIRECT_URI` HTTPS required) | Single Image, Video, Reels, Carousels, Insights analytics | **Live-tested** (requires HTTPS Meta redirect & Professional account) |
| **Facebook** | Meta Graph OAuth (`/api/social/facebook/*`) | Page selection/sync, Text, Photo, Video, Reels, Page engagement insights | **Live-tested** (Page access tokens managed per connected page) |
| **LinkedIn** | LinkedIn OAuth 2.0 (`LINKEDIN_VERSION=202611`) | Text, Image, Video, Document/PDF posts, analytics | **Live-tested** (normalized active API version `202611`) |

## 2. Core Extended (X & Threads)
- **X / Twitter**: OAuth 2.0 PKCE + text/image publishing — **Implemented, awaiting credentials (`X_CLIENT_ID`/`X_CLIENT_SECRET`) & API tier**.
- **Threads**: Meta Threads OAuth + text/image/video two-step container publishing — **Implemented, awaiting credentials (`THREADS_APP_ID`/`THREADS_APP_SECRET`)**.

## 3. Additional Postiz-Catalog Platforms (`extended.adapters.js`, 25 Integrations)
- **Direct Credential / App Password / Webhook / Bot Token (No server app review needed)**:
  `bluesky` (ATProto App Password), `discord` (Webhook), `telegram` (Bot Token + Chat ID), `wordpress` (REST API App Password), `medium` (Integration Token), `devto` (API Key), `hashnode` (GraphQL PAT), `listmonk` (Basic Auth Campaign API), `lemmy` (Instance Login), `nostr` (Private Key + Relays), `moltbook` (API Key), `farcaster` (Neynar `NEYNAR_API_KEY` + Signer UUID).
- **OAuth 2.0 (Implemented, awaiting `.env` app credentials)**:
  `reddit`, `pinterest`, `mastodon`, `slack`, `twitch`, `kick`, `dribbble`, `vk`, `tumblr`, `whop`.
- **Awaiting Platform Approval / Special API Access**:
  `gmb` (Google Business Profile API approval), `skool` (cookie/browser extension integration; no official public API), `mewe` (partner API credentials required).
