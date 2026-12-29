# Postiz vs CortexAI Backend API Map

| Postiz NestJS Controller | CortexAI Express Route Prefix | Key Endpoints |
|---|---|---|
| `auth.controller.ts` | `/api/auth` | `POST /register`, `/login`, `/logout`, `/forgot-password`, `/reset-password`, `/verify-email`, `GET /sessions` |
| `users.controller.ts` | `/api/user` & `/api/users` | `GET /limits`, `GET /profile`, `PATCH /profile`, `DELETE /account` |
| `integrations.controller.ts` | `/api/social` & `/api/social/ext` | `GET /capabilities`, `GET /accounts`, `DELETE /accounts/:id`, `PATCH /accounts/:id`, per-platform `connect/callback/publish/analytics` |
| `posts.controller.ts` | `/api/posts` & `/api/calendar` | `GET/POST /posts`, `PUT /posts/:id`, `POST /posts/:id/duplicate`, `GET/POST/PUT/DELETE /posts/tags`, `POST /posts/link-preview`, `PATCH /scheduled/:id/{approve,reschedule,cancel}` |
| `sets.controller.ts` & `signature.controller.ts` | `/api/content-tools` | `GET/POST/PUT/DELETE /sets`, `GET/POST/PUT/DELETE /signatures`, `GET /signatures/default` |
| `autopost.controller.ts` | `/api/autopost` | `GET/POST/DELETE /`, `POST /:id/sync`, `POST /:id/active` |
| `integrations.controller.ts` (plugs) | `/api/plugs` | `GET/POST/PATCH/DELETE /` |
| `media.controller.ts` | `/api/media`, `/api/media-library` | `POST /upload`, `GET /unsplash`, `GET /pexels`, `GET/POST/DELETE /media-library` |
| `analytics.controller.ts` | `/api/analytics`, `/api/competitors` | `GET /`, `GET /export/csv`, `GET /social/:platform/analytics`, CRUD competitors |
| `webhooks.controller.ts` & `public.controller.ts` | `/api/developer` & `/api/webhooks` | `GET/POST/DELETE /webhooks`, `POST /webhooks/:id/test`, `GET/POST/DELETE /api-keys`, `POST /developer/public/posts` |
| `billing.controller.ts` & `payment.controller.ts` | `/api/billing` | `GET /plans`, `GET /subscription`, `POST /validate-coupon`, `POST /checkout`, `POST /cancel`, `POST /webhook{,/paddle,/safepay}` |
| `admin.controller.ts` & `announcements.controller.ts` | `/api/admin` & `/api/announcements` | `GET /overview`, CRUD `/users`, `PATCH /users/:id/quota`, `POST /users/:id/quota/reset`, CRUD `/plans`, `/roles`, `/coupons`, `/platforms`, `GET /audit-logs` |
