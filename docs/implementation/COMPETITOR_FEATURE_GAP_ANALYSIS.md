# Cortex AI — Competitor Feature Gap Analysis

**Date:** 2026-12-28  
**Sources Reviewed:** Official product sites & feature comparisons for Hootsuite, Buffer, Sprout Social, Metricool, Later, Publer, SocialPilot, Agorapulse, Planable, and Vista Social (via web search summaries).

> No competitor code, designs, trademarks, or proprietary assets are copied. This analysis prioritizes high-value, officially API-supported SaaS capabilities for **Cortex AI**.

## Feature Matrix

| Feature | Key Competitors | Cortex AI Status | Official API Feasibility | Practical Value | Implementation Plan (This Execution) |
|---|---|---|---|---|---|
| Social account management (7 platforms) | Hootsuite, Metricool, Publer, Vista Social | **Implemented (4 live creds / 3 need OAuth apps)** | Yes (per-platform OAuth & review) | Core | Harden existing FB/IG/LI/X + keep YT/TikTok/Threads adapters |
| Multi-platform publishing | All 10 | **Implemented** | Yes (format restrictions per network) | Core | Verify worker + dispatch + approval gate |
| Visual content calendar | Later, Planable, Metricool, Hootsuite | **Implemented** | Internal | Core | Keep + connect scheduled/recurring/bulk posts |
| Bulk scheduling (CSV import/export) | Hootsuite (Bulk Composer), Metricool, Publer | **Missing → Implementing now** | Internal | **High** | Add `/api/posts/bulk-import` + `/api/posts/export` + Web UI |
| Recurring & evergreen content | Publer, SocialPilot | **Partial (recurrence exists)** | Internal | **High** | Add evergreen toggle + recycling queue support |
| AI content generation & rewrites | Hootsuite, Buffer, Publer, SocialPilot | **Implemented (Groq live; OpenAI/Gemini optional)** | Yes (LLM APIs) | Core | Verify provider fallback + brand voice integration |
| AI image & video generation | Hootsuite/Vista (selected tiers) | **Not implemented** | External provider keys required | Medium | Keep honest config gate (never fake outputs) |
| Video editing & resizing | Later, Vista Social, Publer | **Not implemented** | External transcoding/Cloudinary transforms | Low-Medium | Defer full editor; support Cloudinary URL transforms later |
| Platform-specific post previews | Planable, Later, Buffer | **Partial (Composer)** | Internal | **High** | Add live per-platform preview cards in Composer |
| Mandatory approval workflows | Planable, Agorapulse, Sprout Social | **Implemented** | Internal | Core | Enforce `awaiting_approval` → `approved` + Client Review Links |
| Client review links (no login) | Planable, Agorapulse | **Missing → Implementing now** | Internal (signed token URL) | **High** | Add `ReviewLink` model + public read-only/approve endpoint + UI |
| Team collaboration & activity log | Planable, SocialPilot, Agorapulse | **Implemented** | Internal | Core | Ensure workspace-scoped activity history in Team page |
| Unified inbox (comments/threads) | Agorapulse, Sprout, Hootsuite, Vista Social | **Partial (local threads + AI reply)** | Partial (FB/IG comments via Meta API; DMs restricted) | **High** | Add Saved Replies CRUD + conversation assignment + status filters |
| Saved replies | Agorapulse, Sprout Social | **Missing → Implementing now** | Internal | **High** | Add `SavedReply` model + `/api/inbox/saved-replies` + Inbox UI |
| Conversation assignment | Agorapulse, Sprout Social | **Missing → Implementing now** | Internal | Medium-High | Add `assignedTo` on `CommentThread` + PATCH endpoint |
| Social listening & brand monitoring | Sprout Social, Hootsuite, Agorapulse | **Missing** | Restricted / expensive enterprise APIs | Low (Phase 2+) | Out of scope for core MVP; note API cost barrier |
| Sentiment analysis | Sprout Social, Hootsuite | **Partial (field on `CommentThread`)** | Yes via LLM | Medium | Add AI sentiment classification on inbox threads |
| Competitor analytics / tracking | Metricool, Planable, Publer, Vista Social | **Missing → Implementing now** | Limited by provider public APIs | **High** | Add `Competitor` model + `/api/competitors` tracking + Web page |
| Hashtag & trend research | Hootsuite, Metricool, Later | **Missing → Implementing now** | AI-assisted (platform trend APIs restricted) | Medium-High | Add AI hashtag generator endpoint + UI in AI Studio |
| Best-time-to-post recommendations | Hootsuite, Metricool, Later | **Missing → Implementing now** | Internal (from workspace publish history) | **High** | Add `/api/analytics/best-times` heatmap computed from real DB posts |
| Analytics & performance reports | All 10 | **Implemented (FB/LI/overview/PDF)** | Yes (per-platform limits) | Core | Add CSV export alongside PDF export |
| White-label reports | Metricool, SocialPilot, Agorapulse | **Partial (PDF exists)** | Internal | Medium | Allow workspace brand name on exported CSV/PDF |
| Campaign management | Hootsuite, Planable, Sprout Social | **Implemented** | Internal | Core | Verify aggregation + UI |
| Ads performance (Meta/Google/TikTok) | Metricool, Hootsuite, Sprout | **Not implemented** | Separate Ads API approvals | Low (Phase 2+) | Document as external provider scope |
| Link-in-bio pages | Later, Buffer, Metricool, Hootsuite, Vista Social | **Missing → Implementing now** | Internal | **High** | Add `BioPage` model + `/api/bio` + public `/bio/:slug` + click tracking |
| Client / agency workspaces | Metricool, Planable, SocialPilot | **Implemented (single ws per user)** | Internal | Core | Keep strict `workspaceOwnerId` isolation |
| Automation & webhooks | Publer, Hootsuite, Vista Social | **Implemented** | Internal | Core | Verify webhook secret checks & human-approval enforcement |
| Billing & subscriptions | All 10 | **Partial (Stripe ready, unconfigured)** | Stripe API keys required | Core | Keep atomic quota enforcement & honest gateway status |
| Mobile application | Hootsuite, Buffer, Later, Metricool, Planable | **Implemented (Expo RN)** | Yes | Core | Verify TypeScript check & API parity |
| Security & RBAC | Sprout Social, Hootsuite, Planable | **Implemented & hardened** | Internal | Core | Verify via unit + live API tests |

## Prioritized Implementation Additions (Executed in This Run)

1. **Link-in-Bio Hub** (`BioPage` model, CRUD `/api/bio`, public `/api/bio/public/:slug` + click counter, public React route `/bio/:slug` + dashboard editor).
2. **Competitor Profile Tracking** (`Competitor` model, CRUD `/api/competitors`, Web page `/dashboard/competitors` — stores real user-tracked competitors and benchmarks without fabricating live scraped metrics).
3. **Bulk CSV Post Import & Export** (`POST /api/posts/bulk-import` creating `awaiting_approval` or `scheduled` posts with validation, `GET /api/posts/export` CSV export, UI modal/actions in Queue).
4. **Best-Time-to-Post Recommendations** (`GET /api/analytics/best-times` computed strictly from actual workspace post history).
5. **Inbox Saved Replies & Assignment** (`SavedReply` model, `/api/inbox/saved-replies`, `assignedTo` field on `CommentThread`, UI controls in Inbox).
6. **Client Approval Review Links** (`ReviewLink` model with expiring opaque token, `POST /api/posts/:id/review-link`, public `GET /api/review/:token` & `POST /api/review/:token/decision` with strict human approval audit trail).
7. **Analytics CSV Export** (`GET /api/analytics/export/csv`).
8. **AI Hashtag Research** (`POST /api/ai/hashtags` using configured provider chain with quota enforcement).
9. **Landing Page** (public `/` SaaS marketing page instead of immediate redirect to `/login`, linking cleanly to Register/Login).
