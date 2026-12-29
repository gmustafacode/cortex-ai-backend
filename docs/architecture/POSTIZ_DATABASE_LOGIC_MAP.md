# Postiz Prisma -> CortexAI MongoDB/Mongoose Database Map

| Postiz Prisma Model | CortexAI Mongoose Collection | Purpose & Key Relationships |
|---|---|---|
| `User` | `users` (`user.model.js`) | Credentials, OAuth providers, `role` (`SUPER_ADMIN`/`ADMIN`), `workspaceRole`, `customRoleId`, `status` (`active`/`suspended`/`blocked`), `emailNotifications`, `theme`, `timezone` |
| `Organization` | `workspaces` (`workspace.model.js`) | Workspace owner, name, settings, `shortlinkPreference`, `autoLinkPreview`, `requireApprovalForAI: true` |
| `UserOrganization` | `teammembers` (`teamMember.model.js`) | Workspace membership, role, invite status |
| `Role` (Custom) | `roles` (`role.model.js`) | Custom granular permissions and restricted feature flags |
| `Integration` | `socialaccounts` (`socialAccount.model.js`) | Connected social channels, AES-256-GCM encrypted tokens, `tokenExpiresAt`, `postingTimes`, `customName`, health status |
| `Post` + `TagsPosts` | `posts` (`post.model.js`) & `scheduledposts` (`scheduledPost.model.js`) & `tags` (`tag.model.js`) | Content, per-platform variants, tags, parent/thread reference, media URLs, approval status, recurrence, retries |
| `Sets` & `Signatures` | `postsets` & `signatures` | Evergreen content collections & reusable default post signatures |
| `Media` | `mediaassets` (`mediaAsset.model.js`) | Cloudinary URLs, `publicId`, `resourceType`, byte size, alt text, tags/folders |
| `AutoPost` | `autopostfeeds` (`autopostFeed.model.js`) | RSS/Atom feed URLs, sync cursor (`lastItemGuid`), approval-gated ingestion |
| `Plugs` & `Automation` | `plugs` (`plug.model.js`) | Engagement threshold triggers (auto-reply / auto-repost) and channel automations |
| `Webhooks` & `ApiKey` | `webhookendpoints` & `apikeys` | Signed outbound HMAC webhooks (`X-Cortex-Signature`) & hashed `x-api-key` credentials |
| `Subscription` & `Credits` | `subscriptions`, `plans`, `payments`, `coupons`, `usagecounters` | Plan definitions, Paddle/Safepay/Stripe IDs, `unlimitedPosts` / `unlimitedAi`, atomic daily/weekly/monthly counters |
| `Errors` & `Notifications` | `publishinglogs`, `auditlogs`, `notifications` | Per-attempt publishing trace, Super Admin security audit log, unread user alerts |
| `Announcement` | `announcements` (`announcement.model.js`) | Global Super Admin banner messages |
