import cron from "node-cron";
import ScheduledPost from "../models/scheduledPost.model.js";
import Post from "../models/post.model.js";
import Preference from "../models/preference.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import ContentQueue from "../models/contentQueue.model.js";
import { publishPost } from "./posting.service.js";
import { runIntelligenceLayer } from "./ai.service.js";
import { createNotification } from "./notification.service.js";
import { reservePostCredit, commitPostCredit, releasePostCredit, reconcileSubscriptionState } from "./quota.service.js";
import Subscription from "../models/subscription.model.js";
import { getLocalDateTimeParts, normalizeTimeZone } from "../utils/timezone.js";
import { getPlatformLabel } from "../utils/platformCatalog.js";

const DEFAULT_MAX_RETRIES = 3;
const LOCK_TIMEOUT_MS = 5 * 60 * 1000;
let initialized = false;

const getLocalParts = (date, timeZone) => {
    const parts = getLocalDateTimeParts(date, normalizeTimeZone(timeZone));
    if (!parts) {
        return { day: "Monday", date: "1970-01-01", minutes: 0 };
    }
    return { day: parts.weekday, date: parts.date, minutes: parts.minutes };
};

const parseScheduleTime = (value) => {
    if (typeof value !== "string") return null;
    const match = value.trim().match(/^(\d{1,2}):(\d{2})(?:\s*([ap]m))?$/i);
    if (!match) return null;
    let hours = Number(match[1]);
    const minutes = Number(match[2]);
    const meridiem = match[3]?.toLowerCase();
    if (minutes > 59 || hours > (meridiem ? 12 : 23) || hours < 0) return null;
    if (meridiem) hours = (hours % 12) + (meridiem === "pm" ? 12 : 0);
    return { hours, minutes };
};

const normalizeTriggers = (schedule) => {
    if (Array.isArray(schedule?.triggers)) return schedule.triggers;
    if (Array.isArray(schedule?.schedule)) return schedule.schedule;
    if (Array.isArray(schedule?.days) && Array.isArray(schedule?.times)) {
        return schedule.days.flatMap((day) => schedule.times.map((time) => ({ day, time })));
    }
    const dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    return Object.entries(schedule || {}).flatMap(([day, value]) => {
        const normalizedDay = /^\d$/.test(day) ? dayNames[Number(day)] : day;
        if (!/^(Everyday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)$/i.test(normalizedDay)) return [];
        return (Array.isArray(value) ? value : [value]).map((time) => ({ day: normalizedDay, time }));
    });
};

const getDueTrigger = (postingSchedule, timeZone, now) => {
    const parsedSchedule = typeof postingSchedule === "string" ? JSON.parse(postingSchedule) : postingSchedule;
    const schedule = Array.isArray(parsedSchedule) ? { triggers: parsedSchedule } : (parsedSchedule || {});
    const triggers = normalizeTriggers(schedule);
    const local = getLocalParts(now, timeZone);
    if ((schedule.startDate && local.date < schedule.startDate) || (schedule.endDate && local.date > schedule.endDate)) {
        return null;
    }
    const trigger = triggers.find((c) => {
        if (!c?.time || (c.day?.toLowerCase() !== "everyday" && c.day?.toLowerCase() !== local.day.toLowerCase())) return false;
        const parsedTime = parseScheduleTime(c.time);
        if (!parsedTime) return false;
        const scheduledMinutes = parsedTime.hours * 60 + parsedTime.minutes;
        return local.minutes >= scheduledMinutes && local.minutes <= scheduledMinutes + 5;
    });
    return trigger ? `${local.date}:${trigger.day}:${trigger.time}` : null;
};

function computeNextRecurrence(post) {
    const rec = post.recurrence;
    if (!rec?.enabled || !rec.frequency || rec.frequency === "none") return null;
    const base = new Date(post.scheduledAt || Date.now());
    const interval = Math.max(1, Number(rec.interval) || 1);
    if (rec.frequency === "daily") base.setUTCDate(base.getUTCDate() + interval);
    else if (rec.frequency === "weekly") base.setUTCDate(base.getUTCDate() + 7 * interval);
    else if (rec.frequency === "monthly") base.setUTCMonth(base.getUTCMonth() + interval);
    else return null;
    if (rec.endDate && base > new Date(rec.endDate)) return null;
    return base;
}

export const computeBackoffMs = (retryCount) => {
    // Exponential backoff: 2m, 4m, 8m (capped at 30m)
    return Math.min(30 * 60 * 1000, 2 * 60 * 1000 * Math.pow(2, Math.max(0, retryCount - 1)));
};

/**
 * Aggregates child ScheduledPost statuses onto their parent Post document.
 */
export const syncParentPostStatus = async (postId) => {
    if (!postId) return null;
    const children = await ScheduledPost.find({ postId }).lean();
    if (children.length === 0) return null;

    const statuses = children.map((c) => c.status);
    const published = children.filter((c) => c.status === "published");
    const failed = children.filter((c) => ["failed", "needs_action"].includes(c.status));
    const cancelled = children.filter((c) => c.status === "cancelled");
    const inFlight = children.filter((c) => ["uploading", "processing", "publishing", "retrying"].includes(c.status));

    let aggregate = "scheduled";
    if (published.length === children.length) {
        aggregate = "published";
    } else if (cancelled.length === children.length) {
        aggregate = "cancelled";
    } else if (published.length > 0 && (failed.length > 0 || inFlight.length > 0 || statuses.some((s) => ["pending", "scheduled", "awaiting_approval"].includes(s)))) {
        aggregate = "partial";
    } else if (failed.length === children.length) {
        aggregate = "failed";
    } else if (inFlight.length > 0) {
        aggregate = inFlight[0].status;
    } else if (statuses.every((s) => s === "awaiting_approval")) {
        aggregate = "awaiting_approval";
    }

    const platformResults = {};
    for (const c of children) {
        platformResults[c.platform] = {
            scheduledPostId: String(c._id),
            status: c.status,
            id: c.externalPostId || null,
            url: c.resultUrl || null,
            error: c.lastError || null,
            publishedAt: c.publishedAt || null,
        };
    }

    const firstPublished = published[0];
    const lastError = failed[0]?.lastError || null;

    await Post.findByIdAndUpdate(postId, {
        $set: {
            status: aggregate,
            platformResults,
            lastError,
            ...(firstPublished?.externalPostId ? { platformPostId: firstPublished.externalPostId } : {}),
            ...(firstPublished?.resultUrl ? { resultUrl: firstPublished.resultUrl } : {}),
            ...(aggregate === "published" && firstPublished?.publishedAt ? { publishedAt: firstPublished.publishedAt } : {}),
        },
    }).catch(() => {});

    // Phase 7: Release reservation cleanly if ALL destinations failed permanently or cancelled with 0 published
    const hasPendingOrPublished = children.some((c) => ["published", "pending", "scheduled", "awaiting_approval", "retrying", "uploading", "processing", "publishing"].includes(c.status));
    if (!hasPendingOrPublished && published.length === 0) {
        const ownerId = children[0]?.workspaceOwnerId || children[0]?.userId;
        if (ownerId) {
            await releasePostCredit({
                workspaceOwnerId: String(ownerId),
                jobId: String(postId),
                reason: "All destinations failed permanently or cancelled",
            }).catch(() => {});
        }
    }

    return aggregate;
};

/**
 * Generates AI draft items for recurring automation triggers.
 * MANDATORY HUMAN APPROVAL: Never auto-publishes AI-generated content.
 */
export const runRecurringAutomation = async () => {
    const now = new Date();
    const preferences = await Preference.find({
        automationLevel: { $in: [/^full auto$/i, /^semi-auto$/i] },
        postingSchedule: { $exists: true, $ne: null },
    }).lean();

    for (const preference of preferences) {
        let slotKey = null;
        let draftsCreated = 0;
        try {
            if (preference.schedulingEnabled === false) continue;
            const storedSchedule = typeof preference.postingSchedule === "string"
                ? JSON.parse(preference.postingSchedule)
                : (preference.postingSchedule || {});
            const scheduleWithDates = Array.isArray(storedSchedule)
                ? { triggers: storedSchedule, startDate: preference.scheduleStartDate, endDate: preference.scheduleEndDate }
                : { ...storedSchedule, startDate: storedSchedule.startDate || preference.scheduleStartDate, endDate: storedSchedule.endDate || preference.scheduleEndDate };

            const tz = normalizeTimeZone(preference.timezone);
            slotKey = getDueTrigger(scheduleWithDates, tz, now);
            if (!slotKey) continue;

            const claimed = await Preference.findOneAndUpdate(
                { _id: preference._id, automationLastTriggerKey: { $ne: slotKey } },
                { $set: { automationLastTriggerKey: slotKey } },
                { new: true }
            ).lean();
            if (!claimed) continue;

            const niche = preference.industryNiche || "their industry";
            const topics = Array.isArray(preference.topicPreferences) ? preference.topicPreferences.join(", ") : "";
            const excluded = Array.isArray(preference.excludedTopics) ? preference.excludedTopics.join(", ") : "";
            const topic = `${niche} ${topics ? `with a focus on ${topics}` : "fresh practical insights"}${excluded ? `; avoid ${excluded}` : ""}`;
            const platforms = (Array.isArray(preference.preferredPlatforms) && preference.preferredPlatforms.length > 0
                ? preference.preferredPlatforms
                : []
            ).map((p) => String(p).toLowerCase()).filter(Boolean);
            if (platforms.length === 0) continue;

            const result = await runIntelligenceLayer(
                preference.userId,
                topic,
                preference.audienceType,
                preference.contentTone,
                preference.preferredContentTypes?.[0],
                platforms
            );

            if (!result?.safetyStatus?.isSafe) {
                await Preference.updateOne({ _id: preference._id, automationLastTriggerKey: slotKey }, { $unset: { automationLastTriggerKey: 1 } });
                continue;
            }

            const firstPlatform = platforms[0];
            await ContentQueue.create({
                userId: preference.userId,
                source: "automation",
                contentType: "text_only",
                rawContent: result.platformContent?.[firstPlatform]?.text || result.rawContent,
                title: `AI Draft (approval required): ${topic}`,
                status: "pending",
            });

            const selectedIds = new Set((preference.selectedAccountIds || []).map(String));
            for (const platform of platforms) {
                const account = await SocialAccount.findOne({
                    ...(selectedIds.size ? { _id: { $in: [...selectedIds] } } : {}),
                    userId: { $in: [preference.userId, preference.userId?.toString()] },
                    platform,
                    isConnected: true,
                }).lean();

                await ScheduledPost.create({
                    userId: preference.userId,
                    workspaceOwnerId: String(preference.userId),
                    socialAccountId: account?._id || null,
                    platform,
                    postType: "TEXT",
                    contentText: result.platformContent?.[platform]?.text || result.rawContent || "",
                    status: "awaiting_approval",
                    isAiGenerated: true,
                    approvalStatus: "pending",
                    scheduledAt: now,
                    timezone: tz,
                    automationTriggerKey: `${slotKey}:${platform}:${account?._id || "default"}`,
                    idempotencyKey: `${preference.userId}:${slotKey}:${platform}`,
                }).catch(() => {});
                draftsCreated += 1;
            }

            await createNotification({
                userId: preference.userId,
                workspaceOwnerId: String(preference.userId),
                type: "approval_required",
                title: "AI drafts ready for approval",
                message: `${draftsCreated} scheduled AI draft(s) require your approval before publishing.`,
                severity: "info",
                link: "/dashboard/queue",
            });
        } catch (error) {
            console.error(`[Automation] Trigger failed for user ${preference.userId}:`, error.message);
            if (slotKey && !draftsCreated) {
                await Preference.updateOne(
                    { _id: preference._id, automationLastTriggerKey: slotKey },
                    { $unset: { automationLastTriggerKey: 1 } }
                ).catch(() => {});
            }
        }
    }
};

export const recoverZombieJobs = async () => {
    try {
        const threshold = new Date(Date.now() - LOCK_TIMEOUT_MS);
        const stuckPosts = await ScheduledPost.find({
            status: { $in: ["processing", "uploading", "publishing"] },
            $or: [{ lockedAt: { $lt: threshold } }, { lockedAt: { $exists: false } }],
        });

        for (const post of stuckPosts) {
            const maxRetries = post.maxRetries || DEFAULT_MAX_RETRIES;
            if ((post.retryCount || 0) < maxRetries) {
                post.status = "retrying";
                post.retryCount = (post.retryCount || 0) + 1;
                post.nextRetryAt = new Date();
                post.lastError = "Recovered from hung processing state";
                post.publishLogs.push({ event: "zombie_recovered", detail: `Attempt ${post.retryCount}/${maxRetries}` });
            } else {
                post.status = "needs_action";
                post.lastError = "Exceeded retry threshold while stuck in processing state";
                post.publishLogs.push({ event: "needs_action", detail: post.lastError });
            }
            await post.save();
            if (post.postId) await syncParentPostStatus(post.postId);
        }
    } catch (err) {
        console.error("[Scheduler] Error recovering zombie jobs:", err.message);
    }
};

export const processDuePosts = async () => {
    const now = new Date();
    const candidates = await ScheduledPost.find({
        status: { $in: ["pending", "scheduled", "retrying"] },
        scheduledAt: { $lte: now },
        $and: [
            { $or: [{ nextRetryAt: null }, { nextRetryAt: { $exists: false } }, { nextRetryAt: { $lte: now } }] },
            { $or: [{ isAiGenerated: { $ne: true } }, { approvalStatus: "approved" }] },
        ],
    }).select("_id").lean();

    for (const candidate of candidates) {
        const post = await ScheduledPost.findOneAndUpdate(
            {
                _id: candidate._id,
                status: { $in: ["pending", "scheduled", "retrying"] },
                $or: [{ isAiGenerated: { $ne: true } }, { approvalStatus: "approved" }],
            },
            {
                $set: {
                    status: "publishing",
                    lockedAt: new Date(),
                    lastAttemptAt: new Date(),
                },
            },
            { new: true }
        ).populate("socialAccountId");

        if (!post) continue;

        const workspaceOwnerId = post.workspaceOwnerId || String(post.userId);
        const platformLabel = getPlatformLabel(post.platform);
        const creditJobId = String(post.postId || post._id);
        try {
            // PHASE 7: Reserve/reuse 1 credit for this unique job ID across retries and sibling destinations
            const quota = await reservePostCredit({
                workspaceOwnerId,
                userId: post.userId,
                jobId: creditJobId,
                destinationCount: 1,
                source: "scheduler",
            });
            if (!quota.allowed) {
                post.status = "needs_action";
                post.lastError = `Publishing quota exceeded (${quota.window || "monthly"}: ${quota.used}/${quota.limit}).`;
                post.publishLogs.push({ event: "quota_exceeded", detail: post.lastError });
                await post.save();
                if (post.postId) await syncParentPostStatus(post.postId);
                await createNotification({
                    userId: post.userId,
                    workspaceOwnerId,
                    type: "quota_warning",
                    title: "Publishing paused — quota reached",
                    message: post.lastError,
                    severity: "warning",
                    link: "/dashboard/billing",
                });
                continue;
            }

            post.publishLogs.push({ event: "publishing_started", detail: `Dispatching to ${platformLabel}` });
            const result = await publishPost(post);
            post.status = "published";
            post.publishedAt = new Date();
            post.externalPostId = result?.id || null;
            post.resultUrl = result?.url || null;
            post.lastError = null;
            post.nextRetryAt = null;
            post.publishLogs.push({ event: "published", detail: `${platformLabel} ID: ${result?.id || "ok"}` });
            await post.save();

            await commitPostCredit({ workspaceOwnerId, jobId: creditJobId, destinationCount: 1, publishedCount: 1 });
            if (post.postId) await syncParentPostStatus(post.postId);

            const nextRun = computeNextRecurrence(post);
            if (nextRun) {
                await ScheduledPost.create({
                    userId: post.userId,
                    workspaceOwnerId,
                    postId: post.postId,
                    campaignId: post.campaignId,
                    socialAccountId: post.socialAccountId?._id || post.socialAccountId,
                    platform: post.platform,
                    postType: post.postType,
                    title: post.title,
                    description: post.description,
                    tags: post.tags,
                    privacyStatus: post.privacyStatus,
                    isShort: post.isShort,
                    categoryId: post.categoryId,
                    playlistId: post.playlistId,
                    selfDeclaredMadeForKids: post.selfDeclaredMadeForKids,
                    coverUrl: post.coverUrl,
                    coverTimestampMs: post.coverTimestampMs,
                    shareToFeed: post.shareToFeed,
                    disableComment: post.disableComment,
                    disableDuet: post.disableDuet,
                    disableStitch: post.disableStitch,
                    contentText: post.contentText,
                    mediaUrl: post.mediaUrl,
                    mediaUrls: post.mediaUrls,
                    linkUrl: post.linkUrl,
                    targetType: post.targetType,
                    targetId: post.targetId,
                    status: post.isAiGenerated ? "awaiting_approval" : "scheduled",
                    isAiGenerated: post.isAiGenerated,
                    approvalStatus: post.isAiGenerated ? "pending" : "approved",
                    scheduledAt: nextRun,
                    timezone: post.timezone,
                    recurrence: post.recurrence,
                    idempotencyKey: `${post._id}:next:${nextRun.toISOString()}`,
                }).catch(() => {});
            }

            await createNotification({
                userId: post.userId,
                workspaceOwnerId,
                type: "publish_success",
                title: `Published to ${platformLabel}`,
                message: (post.contentText || post.title || "").slice(0, 80),
                severity: "success",
                link: "/dashboard/queue",
            });
        } catch (err) {
            const holdCodes = new Set([
                "PLATFORM_MAINTENANCE",
                "PLATFORM_DISABLED",
                "PLATFORM_PUBLISHING_DISABLED",
                "PLATFORM_PLAN_RESTRICTED",
            ]);
            if (holdCodes.has(err?.code) || /PLATFORM_MAINTENANCE|PLATFORM_DISABLED/i.test(err?.message || "")) {
                if (err?.policy === "block") {
                    post.status = "needs_action";
                    post.lastError = `Blocked: ${err.message}`;
                    post.publishLogs.push({ event: "blocked_platform_disabled", detail: err.message });
                } else {
                    const holdUntil = new Date(Date.now() + 15 * 60 * 1000);
                    post.status = "scheduled";
                    post.nextRetryAt = holdUntil;
                    post.scheduledAt = holdUntil;
                    post.lastError = `Held safely while ${platformLabel} is paused: ${err.message}`;
                    post.publishLogs.push({ event: "held_maintenance", detail: err.message });
                }
                await post.save();
                if (post.postId) await syncParentPostStatus(post.postId);
                continue;
            }

            const maxRetries = post.maxRetries || DEFAULT_MAX_RETRIES;
            const currentRetries = (post.retryCount || 0) + 1;
            post.retryCount = currentRetries;
            post.lastError = err.message;

            if (err?.needsAction === true || (err?.retryable === false && err?.code !== undefined)) {
                post.status = "needs_action";
                post.publishLogs.push({ event: "needs_action", detail: `${err.code}: ${err.message}` });
            } else if (currentRetries < maxRetries) {
                const backoffMs = computeBackoffMs(currentRetries);
                post.status = "retrying";
                post.nextRetryAt = new Date(Date.now() + backoffMs);
                post.scheduledAt = post.nextRetryAt;
                post.publishLogs.push({ event: "retry_scheduled", detail: `Retry ${currentRetries}/${maxRetries} in ${Math.round(backoffMs / 60000)}m` });
            } else {
                post.status = "failed";
                post.publishLogs.push({ event: "failed", detail: `Exhausted ${maxRetries} retries: ${err.message}` });
            }
            await post.save();
            if (post.postId) await syncParentPostStatus(post.postId);

            await createNotification({
                userId: post.userId,
                workspaceOwnerId,
                type: post.status === "needs_action" ? "needs_action" : "publish_failed",
                title: `${platformLabel} post ${post.status === "needs_action" ? "needs action" : post.status === "retrying" ? "scheduled retry" : "failed"}`,
                message: err.message,
                severity: post.status === "retrying" ? "warning" : "error",
                link: "/dashboard/queue",
            });
        }
    }
};

/**
 * Starts background cron workers strictly AFTER MongoDB is connected.
 */
export const startScheduler = () => {
    if (initialized) return;
    initialized = true;

    recoverZombieJobs();

    cron.schedule("* * * * *", async () => {
        try {
            await runRecurringAutomation();
            await processDuePosts();
        } catch (err) {
            console.error("[Scheduler] Cron error:", err.message);
        }
    });

    cron.schedule("*/10 * * * *", recoverZombieJobs);

    // Reconcile expired/grace-period paid subscriptions automatically
    cron.schedule("*/15 * * * *", async () => {
        try {
            const overdue = await Subscription.find({
                status: { $in: ["active", "trialing", "grace_period", "past_due", "manually_granted", "manually_extended"] },
                plan: { $ne: "free" },
                currentPeriodEnd: { $lte: new Date() },
            });
            for (const sub of overdue) {
                await reconcileSubscriptionState(sub);
            }
        } catch (err) {
            console.error("[Scheduler] Subscription expiry check error:", err.message);
        }
    });

    cron.schedule("*/30 * * * *", async () => {
        try {
            const { processBatch } = await import("./ai.service.js");
            await processBatch(10);
        } catch (err) {
            console.error("[Scheduler] AI batch error:", err.message);
        }
        try {
            const { evaluateSafetyGatedAutomationRules } = await import("../ads/services/adsIntelligence.service.js");
            await evaluateSafetyGatedAutomationRules();
        } catch (err) {
            console.error("[Scheduler] Ad automation rule eval error:", err.message);
        }
    });

    console.log("[Scheduler] Started (human approval enforced, atomic lock, exponential backoff, platform freeze, DST-aware TZ).");
};
