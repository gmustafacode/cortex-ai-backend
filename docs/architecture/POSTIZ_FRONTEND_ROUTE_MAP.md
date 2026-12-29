# Postiz vs CortexAI Frontend Route Map

| Postiz Route | Purpose | CortexAI Route | Component |
|---|---|---|---|
| `/auth/login` | Sign in + OAuth providers | `/login` | `src/pages/Login.tsx` |
| `/auth` | Registration + onboarding entry | `/register` | `src/pages/Register.tsx` |
| `/auth/forgot` | Forgot / Reset password flow | `/forgot-password`, `/reset-password` | `ForgotPassword.tsx`, `ResetPassword.tsx` |
| `/pricing` | Public SaaS pricing tiers | `/pricing` | `src/pages/Pricing.tsx` |
| `/p/[id]` | Shareable client post preview/review | `/review/:token` | `src/pages/ClientReview.tsx` |
| `/` (`launches`) | Main workspace & calendar / quick overview | `/dashboard`, `/dashboard/calendar` | `Dashboard.tsx`, `Calendar.tsx` |
| `/launches` (New Post modal) | Full multi-platform Composer & preview | `/dashboard/composer` | `src/pages/dashboard/Composer.tsx` |
| `/launches` (Queue/List) | Drafts, Scheduled, Queued, Published, Failed | `/dashboard/queue` | `src/pages/dashboard/Queue.tsx` |
| `/analytics` | Channel & post analytics | `/dashboard/analytics` | `src/pages/dashboard/Analytics.tsx` |
| `/plugs` | Engagement auto-plugs & comment automations | `/dashboard/plugs` | `src/pages/dashboard/Plugs.tsx` |
| `/autopost` | RSS / Atom blog autoposting | `/dashboard/autopost` | `src/pages/dashboard/Autopost.tsx` |
| `/sets` & signatures | Evergreen content sets & signatures | `/dashboard/sets` | `src/pages/dashboard/SetsAndSignatures.tsx` |
| `/media` | Media library & asset manager | `/dashboard/media` | `src/pages/dashboard/MediaLibrary.tsx` |
| `/agents` | AI studio & templates | `/dashboard/ai-studio` | `src/pages/dashboard/AIStudio.tsx` |
| `/billing` | Subscription, quotas, coupons, invoices | `/dashboard/billing` | `src/pages/dashboard/Billing.tsx` |
| `/settings` | Team, profile, timezone, webhooks, preferences | `/dashboard/settings`, `/dashboard/team`, `/dashboard/developer` | `Settings.tsx`, `Team.tsx`, `Developer.tsx` |
| `/admin` | Super Admin SaaS governance | `/dashboard/admin` | `src/pages/dashboard/SuperAdmin.tsx` |
| `/privacy`, `/terms` | Legal policies & data deletion | `/privacy`, `/terms` | `Privacy.tsx`, `Terms.tsx` |
