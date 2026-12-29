# CortexAI End-to-End Operational Workflows

## 1. Content Publishing & Scheduling Pipeline
`User -> Studio Composer / Calendar -> Client Validation (format, media, char limits, YouTube metadata) -> Express Auth & RBAC Middleware -> verifyPlatformAccess (global freeze + per-user platform allowlist) -> consumeQuota (unlimitedPosts check + daily/weekly/monthly atomic counters) -> Cloudinary/Multipart Media -> Adapter Dispatcher (Core 7 or Extended 25) -> Provider API -> Post / ScheduledPost + PublishingLog update -> In-App Notification + Signed Outbound Webhook`.

## 2. Background Scheduling, Human Approval & Retries
- AI-generated posts (`composer` AI, `AIStudio`, `Autopost` RSS import, `bulk-import`) default to `status: "awaiting_approval"` and `approvalStatus: "pending"`.
- `scheduler.service.js` polls approved due jobs, acquires a MongoDB lock (`lockedAt`), checks `isPlatformActive(platform)` inside the worker (enforcing Super Admin freeze), refreshes expired OAuth tokens (`ensureValidAccessToken`), retries transient failures with exponential backoff (`computeBackoffMs`: 2m, 4m, 8m up to 30m), and transitions permanent auth/payload failures to `needs_action` with user notification.

## 3. Quota & Billing Reconciliation
- **Admin Override Flow**: Super Admin -> `/api/admin/users/:id/quota` -> sets `unlimitedPosts: true` (genuine bypass) or custom daily/weekly/monthly/per-platform numeric caps + logs `AuditLog`.
- **Billing Webhook Flow**: Provider (`Paddle` / `Safepay` / `Stripe`) -> raw-body HMAC-SHA256 verification -> idempotent check in `Payment` collection (`externalEventId`) -> updates `Subscription.plan`, `status`, and `limits`.
