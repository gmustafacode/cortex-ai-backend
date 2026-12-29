# CortexAI API Documentation

Base URL: `<BACKEND_URL>/api` (default local: `http://localhost:8000/api`).
All protected endpoints require `Authorization: Bearer <jwt>` unless noted.

## 1. Authentication & RBAC
- `POST /auth/register` — Register workspace owner (`ADMIN`).
- `POST /auth/login` — Authenticate and receive JWT.
- `GET /rbac/roles` — List system roles & permissions.
- `GET /rbac/my-access` — Effective permissions for authenticated user.

## 2. Social Connections & Publishing
- `GET /social/capabilities` — List all 32 platforms with authType, capabilities, and readiness.
- `GET /social/accounts` — List connected accounts for workspace.
- `DELETE /social/accounts/:id` — Disconnect account.
- **Core 7 Platforms**: `/social/{linkedin,facebook,instagram,x,youtube,tiktok,threads}/{connect,callback,status,publish,analytics}`.
- **25 Extended Platforms**:
  - `GET /social/ext/:platform/connect` (OAuth2)
  - `GET /social/ext/:platform/callback` (OAuth2)
  - `POST /social/ext/:platform/connect-credentials` (API Key / App Password / Bot Token / Webhook)
  - `POST /social/ext/:platform/publish` (Unified publishing with quota + platform freeze check)

## 3. Content, Sets, Signatures & Autopost
- `GET/POST/PUT/DELETE /posts` — Drafts, scheduled, and queued posts.
- `GET/POST/PUT/DELETE /content-tools/sets` — Evergreen content sets.
- `GET/POST/PUT/DELETE /content-tools/signatures` — Reusable post signatures.
- `GET/POST/DELETE /autopost` & `POST /autopost/:id/sync` — RSS/Atom autopost feeds (creates `awaiting_approval` drafts).

## 4. Developer Webhooks & Public API (n8n / Zapier / Make)
- `GET/POST/DELETE /developer/webhooks` & `POST /developer/webhooks/:id/test` — Signed HMAC-SHA256 outbound webhooks (`X-Cortex-Signature`).
- `GET/POST/DELETE /developer/api-keys` — Manage workspace API keys.
- `POST /developer/public/posts` (`x-api-key` header) — Publish directly from external workflows.

## 5. Billing & Subscriptions
- `GET /billing/plans` — Public plan catalog.
- `GET /billing/subscription` — Current plan, usage counters, and payment history.
- `POST /billing/validate-coupon` — Validate promo code.
- `POST /billing/checkout` — Initialize checkout (`paddle`, `safepay`, or `stripe`).
- `POST /billing/webhook/paddle` — Verified Paddle webhook (`paddle-signature`).
- `POST /billing/webhook/safepay` — Verified Safepay webhook (`x-sfpy-signature`).
- `POST /billing/webhook` — Verified Stripe webhook (`stripe-signature`).

## 6. Super Admin (`SUPER_ADMIN` role required)
- `GET /admin/overview` — Global users, workspaces, MRR/ARR, revenue, health.
- `GET/PATCH/DELETE /admin/users` & `PATCH /admin/users/:id/{status,role,quota}` & `POST /admin/users/:id/quota/reset`.
- `GET/POST/PATCH /admin/plans` — Configurable SaaS plans.
- `GET/POST/PATCH/DELETE /admin/roles` — Custom RBAC roles.
- `GET/POST /admin/coupons`, `GET /admin/payments`, `GET /admin/publishing-logs`, `GET /admin/audit-logs`.
- `GET/PATCH /admin/platforms/:platform/status` — Freeze / unfreeze any platform in worker.
- `GET/POST/DELETE /announcements` — Global platform announcements.
