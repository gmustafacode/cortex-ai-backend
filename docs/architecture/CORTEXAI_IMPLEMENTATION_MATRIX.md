# CortexAI Master Implementation Matrix

| Module | Postiz Reference | CortexAI Backend Files | CortexAI Frontend Files | DB Collections | Status |
|---|---|---|---|---|---|
| Studio UI Shell & Theme | `new-layout`, `colors.scss` | `preference.controller.js` | `index.css`, `DashboardLayout.tsx`, `Dashboard.tsx` | `preferences` | Updating to Studio Dark/Light design |
| Auth, OAuth & Recovery | `auth/*`, `forgot/*` | `auth.routes.js`, `oauth.routes.js`, `user.routes.js` | `Login.tsx`, `Register.tsx`, `ForgotPassword.tsx`, `ResetPassword.tsx` | `users`, `sessions`, `authtokens` | Completing recovery pages & Cortex AI branding |
| Composer Studio & Previews | `new-launch/*`, `provider-preview/*` | `post.routes.js`, `post.controller.js`, `posting.service.js` | `Composer.tsx` | `posts`, `scheduledposts`, `tags` | Upgrading to 3-pane Studio + Platform Settings + Previews |
| Calendar & Queue | `launches/calendar.tsx`, `launches.component.tsx` | `calendar.routes.js`, `post.routes.js`, `scheduler.service.js` | `Calendar.tsx`, `Queue.tsx` | `scheduledposts`, `contentqueues` | Upgrading Calendar to Month/Week/Day + DnD |
| Sets, Signatures & Tags | `sets/*`, `signature/*`, `tags.component.tsx` | `sets.routes.js`, `post.routes.js` | `SetsAndSignatures.tsx`, `Composer.tsx` | `postsets`, `signatures`, `tags` | Completing Tags + Composer integration |
| Plugs & RSS Autopost | `plugs/*`, `autopost/*` | `plugs.routes.js`, `autopost.routes.js` | `Plugs.tsx`, `Autopost.tsx` | `plugs`, `autopostfeeds` | Adding Plugs backend + UI |
| Connect & 32 Platforms | `integrations/social/*` | `extended.adapters.js`, `extendedSocial.routes.js`, core 7 routes | `Connect.tsx` | `socialaccounts`, `oauthstates` | Fixing extended OAuth token lookup & custom posting times |
| Developer API & Webhooks | `webhooks/*`, `public-api/*` | `developer.routes.js` | `Developer.tsx` | `webhookendpoints`, `apikeys` | Implemented & tested |
| Super Admin, Quotas & RBAC | `admin/*`, `permissions.*` | `admin.routes.js`, `rbac.js`, `quota.service.js` | `SuperAdmin.tsx`, `Team.tsx` | `roles`, `auditlogs`, `subscriptions`, `usagecounters` | Implemented & upgrading Team roles UI |
| Billing & Pricing | `billing/*`, `pricing.ts` | `billing.routes.js` | `Billing.tsx`, `Pricing.tsx` | `plans`, `payments`, `coupons`, `subscriptions` | Implemented & verified |
