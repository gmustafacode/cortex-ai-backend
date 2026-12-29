# Postiz Repository Audit

Reference inspected: `postiz_ref/postiz-app-main` (AGPL-3.0). Legal boundary: analyzed exclusively for functional parity, workflows, and architecture; CortexAI is independently implemented on MERN (MongoDB, Mongoose, Express, React, Vite).

## Root Monorepo Structure
- `apps/frontend`: Next.js App Router SaaS UI (TypeScript, SCSS/Tailwind tokens, Plus Jakarta Sans, Mantine, CopilotKit, React DnD, SWR).
- `apps/backend`: NestJS HTTP API (REST controllers under `src/api/routes/`, auth/permissions guards under `src/services/auth/`).
- `apps/orchestrator`: Temporal worker workflows (`workflows/*.ts`, `activities/*.ts`) for async post execution, token refresh, AI video generation, video clipping, and automation cleanup.
- `apps/commands`, `apps/extension`, `apps/sdk`: CLI helpers, browser extension (Skool/cookie channels), public SDK.
- `libraries/nestjs-libraries`: Shared Prisma schema (`prisma/schema.prisma`), PostgreSQL repositories/services, 37 social provider files (`src/integrations/social/*.provider.ts`), DTO validators (`src/dtos/**`), and third-party media generators.
- `libraries/helpers`: Fetch wrappers, encryption (`AuthService`), and shared utilities.

## Key Technical Takeaways for CortexAI (MERN Translation)
1. **Studio-first UX**: Dark-first `#0e0e0e`/`#1a1919` + Light `#f0f2f4`/`#ffffff` dual theme, vivid violet `#612bd3` primary action, compact icon rail, unified Calendar/Launches hub, and 3-pane Composer (Channels -> Editor/Platform Settings -> Live Preview).
2. **Multi-channel Independent Adapters**: Each platform defines its own `editor` mode, max length, media rules, and `customFields`/settings DTO instead of forcing one generic payload.
3. **Production SaaS Governance**: Strict tenant isolation per organization/workspace, granular RBAC permissions, platform freeze/maintenance gates, Super Admin stats/error logs, and verified webhooks.
4. **CortexAI Core Preservation**: CortexAI's existing working **TikTok, YouTube (Shorts/Long + Thumbnails), Instagram, Facebook, and LinkedIn** integrations and mandatory human-approval AI policy remain intact and are extended rather than replaced.
