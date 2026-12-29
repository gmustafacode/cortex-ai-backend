# Postiz Complete Feature Inventory

| Domain | Discovered Postiz Features | CortexAI Equivalent Module |
|---|---|---|
| **Authentication & Sessions** | Email/Password login & register, Activation email, Forgot/Reset password, Google/GitHub/Apple/Farcaster/Wallet OAuth, session invalidation | `auth.routes.js`, `auth.controller.js`, `oauth.routes.js`, `Login`, `Register`, `ForgotPassword`, `ResetPassword` |
| **Launches & Calendar** | Month/Week/Day calendar grids, "Now" line, drag-and-drop rescheduling, channel filters, post search, status tabs, repeat intervals, public preview (`/p/:id`) | `Calendar.tsx`, `Queue.tsx`, `post.routes.js`, `calendar.routes.js`, `scheduler.service.js`, `ClientReview.tsx` |
| **Composer Studio** | Multi-channel selector, global vs per-channel editing, multi-post threads, platform-specific settings, media picker, AI rewrite, tags, signatures, sets | `Composer.tsx`, `sets.routes.js`, `ai.routes.js`, `mediaLibrary.routes.js` |
| **Social Integrations** | 30+ social, community, blog, newsletter, and streaming platforms + account nicknaming, posting slots, reconnect prompts | Core 7 routes (`linkedin`, `facebook`, `instagram`, `x`, `youtube`, `tiktok`, `threads`) + `extendedSocial.routes.js` (25 more) |
| **Automation & Plugs** | RSS/Blog Autopost feeds, comment/DM automations with opt-out, engagement Plugs (auto-repost/auto-reply thresholds), webhooks/n8n/public API | `autopost.routes.js`, `automation` in `Preference`, `plugs.routes.js`, `developer.routes.js` |
| **Media Library & Studio** | Multi-file upload, image/video previews, AI image/video generation, third-party media (Unsplash/Pexels) | `MediaLibrary.tsx`, `media.routes.js`, `mediaLibrary.routes.js`, `cloudinary.service.js` |
| **Analytics & Competitors** | Channel metrics, post engagement breakdowns, date windows, historical trends, competitor tracking | `Analytics.tsx`, `Competitors.tsx`, `analytics.routes.js`, `competitor.routes.js` |
| **Workspaces, Team & RBAC** | Multi-tenant organizations, invites, role updates, custom permissions | `Team.tsx`, `rbac.js`, `team.controller.js`, `role.model.js` |
| **Billing & Subscriptions** | Plan tiers, monthly/yearly billing, verified webhooks, coupons, invoices, usage limits & credits | `Billing.tsx`, `Pricing.tsx`, `billing.routes.js`, `quota.service.js` |
| **Super Admin Console** | Platform stats (MRR/ARR/users/posts), user suspend/block/delete, unlimited/custom quotas, error/publishing logs, announcements | `SuperAdmin.tsx`, `admin.routes.js`, `announcements.routes.js` |
