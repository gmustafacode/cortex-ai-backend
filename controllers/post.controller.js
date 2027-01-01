import Post from "../models/post.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import ContentQueue from "../models/contentQueue.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import { publishPost } from "../services/posting.service.js";
import { syncParentPostStatus } from "../services/scheduler.service.js";
import { evaluateChannelRules } from "../services/channelRule.service.js";
import { reservePostCredit, commitPostCredit, releasePostCredit } from "../services/quota.service.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { parseScheduledDateTime, isValidTimeZone, normalizeTimeZone } from "../utils/timezone.js";
import {
    buildCanonicalPayload,
    buildPlatformPostUrl,
    getPlatformLabel,
    normalizePlatformId,
    validateFormatCompatibility,
    validatePlatformPostPayload,
} from "../utils/platformCatalog.js";

const getOwnerKey = (req) => {
    if (req.user) return resolveWorkspaceOwnerId(req.user);
    return String(req.user?.workspaceOwnerId || req.user?.workspace?.owner || req.userId);
};

// ─── Normalize Post / ScheduledPost into consistent frontend shape ─────────
export const normalizePost = (doc) => {
    const rawPlatform = normalizePlatformId(doc.platform || "");
    const rawPlatforms = Array.isArray(doc.platforms) && doc.platforms.length > 0
        ? doc.platforms.map((p) => normalizePlatformId(p)).filter(Boolean)
        : (rawPlatform && rawPlatform !== "general" ? [rawPlatform] : []);
    const primaryPlatform = rawPlatforms[0] || rawPlatform || null;
    const externalPostId = doc.externalPostId || doc.platformPostId || null;
    const mediaUrls = Array.isArray(doc.mediaUrls) && doc.mediaUrls.length > 0
        ? doc.mediaUrls.filter(Boolean)
        : (doc.mediaUrl ? [doc.mediaUrl] : []);
    const isScheduledDoc = Boolean(doc.scheduledAt && doc.approvalStatus !== undefined && !doc.platformResults);
    const resultUrl = doc.resultUrl || buildPlatformPostUrl(primaryPlatform, externalPostId, {
        isShort: doc.isShort,
        postType: doc.postType,
    });

    return {
        _id: doc._id,
        postId: doc.postId || null,
        parentPostId: doc.parentPostId || null,
        content: doc.contentText || doc.content || "",
        status: doc.status || "draft",
        platform: primaryPlatform,
        platforms: rawPlatforms,
        postType: (doc.postType || "text").toLowerCase(),
        isShort: Boolean(doc.isShort),
        mediaUrls,
        mediaUrl: mediaUrls[0] || null,
        platformPostId: externalPostId,
        externalPostId,
        resultUrl,
        title: doc.title || null,
        description: doc.description || null,
        tags: Array.isArray(doc.tags) ? doc.tags : [],
        privacyStatus: doc.privacyStatus || "public",
        categoryId: doc.categoryId || null,
        playlistId: doc.playlistId || null,
        selfDeclaredMadeForKids: Boolean(doc.selfDeclaredMadeForKids),
        coverUrl: doc.coverUrl || null,
        coverTimestampMs: doc.coverTimestampMs || 0,
        shareToFeed: doc.shareToFeed !== false,
        disableComment: Boolean(doc.disableComment),
        disableDuet: Boolean(doc.disableDuet),
        disableStitch: Boolean(doc.disableStitch),
        targetType: doc.targetType || "FEED",
        targetId: doc.targetId || null,
        linkUrl: doc.linkUrl || null,
        channelSettings: doc.channelSettings || {},
        platformResults: doc.platformResults || {},
        timezone: doc.timezone || "UTC",
        createdAt: doc.createdAt,
        scheduledFor: doc.scheduledAt || doc.scheduledFor || null,
        publishedAt: doc.publishedAt || null,
        lastError: doc.lastError || null,
        retryCount: doc.retryCount ?? 0,
        maxRetries: doc.maxRetries ?? 3,
        approvalStatus: doc.approvalStatus || "approved",
        publishLogs: Array.isArray(doc.publishLogs) ? doc.publishLogs : [],
        isScheduledDoc,
    };
};

// POST /api/posts
export const createPost = async (req, res) => {
    try {
        const {
            content,
            contentText,
            platforms = [],
            platform,
            socialAccountId,
            status = "queued",
            scheduledFor,
            scheduledAt,
            timezone,
            mediaUrl,
            mediaUrls,
            postType,
            title,
            description,
            tags,
            privacyStatus,
            isShort,
            categoryId,
            playlistId,
            selfDeclaredMadeForKids,
            coverUrl,
            coverTimestampMs,
            shareToFeed,
            disableComment,
            disableDuet,
            disableStitch,
            linkUrl,
            targetId,
            targetType,
            channelSettings = {},
            platformConfigs = {},
            uploadSessionId,
            masterContent = null,
            aiVariants = {},
            userEditedVariants = {},
            approvedPayloads = {},
            mediaAssetId = null,
        } = req.body;

        const baseText = String(content ?? contentText ?? "").trim();
        const rawPlatformList = Array.isArray(platforms) && platforms.length > 0
            ? platforms
            : (platform ? [platform] : []);
        const resolvedPlatforms = [...new Set(rawPlatformList.map((p) => normalizePlatformId(p)).filter((p) => p && p !== "general"))];

        if (resolvedPlatforms.length === 0) {
            return res.status(400).json({ success: false, message: "Select at least one target platform." });
        }

        const effectiveConfigs = {
            ...(channelSettings?.platformConfigs || {}),
            ...(platformConfigs && typeof platformConfigs === "object" ? platformConfigs : {}),
        };

        const mergedBaseMedia = Array.isArray(mediaUrls) && mediaUrls.length > 0
            ? mediaUrls.filter(Boolean)
            : (mediaUrl ? [mediaUrl] : []);

        // Validate timezone & scheduled instant accurately (DST-safe)
        const tzInput = timezone ? String(timezone).trim() : "UTC";
        if (timezone && !isValidTimeZone(tzInput)) {
            return res.status(400).json({ success: false, message: `Invalid IANA timezone "${tzInput}".` });
        }
        const resolvedTz = normalizeTimeZone(tzInput);
        const resolvedScheduledRaw = scheduledFor || scheduledAt;
        let scheduledUtcDate = null;
        if (resolvedScheduledRaw) {
            try {
                const parsed = parseScheduledDateTime(resolvedScheduledRaw, resolvedTz, { rejectDstGap: false });
                scheduledUtcDate = parsed.utcDate;
            } catch (tzErr) {
                return res.status(400).json({ success: false, message: tzErr.message });
            }
        }
        const isScheduled = Boolean(scheduledUtcDate && (scheduledUtcDate > new Date() || status === "scheduled"));

        // Per-platform payload resolution & validation
        const resolvedPlatformPayloads = [];
        const validationErrors = [];
        for (const plt of resolvedPlatforms) {
            const cfg = effectiveConfigs[plt] || {};
            const pltMedia = Array.isArray(cfg.mediaUrls) && cfg.mediaUrls.length > 0
                ? cfg.mediaUrls.filter(Boolean)
                : (cfg.mediaUrl ? [cfg.mediaUrl] : mergedBaseMedia);
            const pltPostType = String(cfg.postType || postType || (plt === "youtube" ? "video" : "text")).toUpperCase();
            const pltText = String(cfg.contentText ?? cfg.content ?? cfg.caption ?? baseText).trim();
            const pltTitle = cfg.title ?? title ?? null;
            const pltDesc = cfg.description ?? description ?? (plt === "youtube" ? pltText : null);
            const pltPayload = {
                platform: plt,
                postType: pltPostType,
                isShort: Boolean(cfg.isShort ?? isShort ?? (pltPostType === "SHORT" || pltPostType === "SHORTS")),
                contentText: pltText || pltTitle || "",
                title: pltTitle,
                description: pltDesc,
                tags: Array.isArray(cfg.tags) ? cfg.tags : (Array.isArray(tags) ? tags : []),
                privacyStatus: cfg.privacyStatus || privacyStatus || "public",
                categoryId: cfg.categoryId || categoryId || null,
                playlistId: cfg.playlistId || playlistId || null,
                selfDeclaredMadeForKids: Boolean(cfg.selfDeclaredMadeForKids ?? selfDeclaredMadeForKids),
                coverUrl: cfg.coverUrl || coverUrl || null,
                coverTimestampMs: Number(cfg.coverTimestampMs ?? coverTimestampMs ?? 0) || 0,
                shareToFeed: cfg.shareToFeed !== undefined ? Boolean(cfg.shareToFeed) : (shareToFeed !== false),
                disableComment: Boolean(cfg.disableComment ?? disableComment),
                disableDuet: Boolean(cfg.disableDuet ?? disableDuet),
                disableStitch: Boolean(cfg.disableStitch ?? disableStitch),
                linkUrl: cfg.linkUrl || linkUrl || null,
                mediaUrls: pltMedia,
                mediaUrl: pltMedia[0] || null,
                targetId: cfg.targetId || targetId || null,
                targetType: cfg.targetType || targetType || "FEED",
                socialAccountId: cfg.socialAccountId || socialAccountId || null,
                uploadSessionId: cfg.uploadSessionId || uploadSessionId || null,
            };

            if (status !== "draft") {
                const fmtCheck = validateFormatCompatibility(plt, pltPostType);
                if (!fmtCheck.supported) validationErrors.push(fmtCheck.reason);
                const check = validatePlatformPostPayload(plt, pltPayload);
                if (!check.valid) validationErrors.push(...check.errors);
            } else if (!pltPayload.contentText && pltPayload.mediaUrls.length === 0) {
                pltPayload.contentText = "(Draft)";
            }

            pltPayload.variantSource = cfg.variantSource || (userEditedVariants?.[plt] ? "user_edited" : aiVariants?.[plt] ? "ai_generated" : "manual");
            pltPayload.canonicalPayload = approvedPayloads?.[plt] || buildCanonicalPayload(plt, pltPayload);
            resolvedPlatformPayloads.push(pltPayload);
        }

        if (validationErrors.length > 0) {
            return res.status(400).json({
                success: false,
                code: "VALIDATION_FAILED",
                message: validationErrors.join(" "),
                errors: validationErrors,
            });
        }

        if (!baseText && resolvedPlatformPayloads.every((p) => !p.contentText)) {
            return res.status(400).json({ success: false, message: "content is required" });
        }

        const ownerKey = getOwnerKey(req);

        // Validate explicit social account ownership if passed
        if (socialAccountId) {
            const ownedAccount = await SocialAccount.findOne({ _id: socialAccountId, userId: req.userId }).lean();
            if (!ownedAccount) {
                return res.status(403).json({ success: false, message: "Social account not found or unauthorized" });
            }
        }

        const primaryPayload = resolvedPlatformPayloads[0];
        const mergedChannelSettings = {
            ...channelSettings,
            platformConfigs: effectiveConfigs,
        };

        const canonicalMap = {};
        for (const item of resolvedPlatformPayloads) {
            canonicalMap[item.platform] = item.canonicalPayload;
        }

        // Always create parent Post first so child ScheduledPost docs link cleanly via postId
        const mainPost = await Post.create({
            userId: req.userId,
            socialAccountId: primaryPayload.socialAccountId || undefined,
            platform: resolvedPlatforms[0],
            platforms: resolvedPlatforms,
            contentText: baseText || primaryPayload.contentText,
            postType: primaryPayload.postType,
            isShort: primaryPayload.isShort,
            title: primaryPayload.title,
            description: primaryPayload.description,
            tags: primaryPayload.tags,
            linkUrl: primaryPayload.linkUrl,
            mediaUrls: primaryPayload.mediaUrls,
            targetId: primaryPayload.targetId,
            targetType: primaryPayload.targetType,
            channelSettings: mergedChannelSettings,
            masterContent: masterContent || { text: baseText, contentType: primaryPayload.postType, mediaUrls: mergedBaseMedia },
            aiVariants: aiVariants || {},
            userEditedVariants: userEditedVariants || {},
            approvedPayloads: canonicalMap,
            mediaAssetId: mediaAssetId || undefined,
            timezone: resolvedTz,
            status: isScheduled ? "scheduled" : (status === "scheduled" ? "queued" : status),
            scheduledAt: scheduledUtcDate || undefined,
        });

        // Create child ScheduledPost entries per platform when scheduled
        if (isScheduled) {
            // PHASE 7: One unique publishing job reserves strictly 1 post credit regardless of destination count
            const quotaRes = await reservePostCredit({
                workspaceOwnerId: ownerKey,
                userId: req.userId,
                jobId: String(mainPost._id),
                destinationCount: resolvedPlatformPayloads.length,
                source: "scheduler",
            });
            if (!quotaRes.allowed) {
                await Post.deleteOne({ _id: mainPost._id }).catch(() => {});
                return res.status(402).json({
                    success: false,
                    code: "QUOTA_EXCEEDED",
                    window: quotaRes.window,
                    used: quotaRes.used,
                    limit: quotaRes.limit,
                    message: `Publishing quota reached (${quotaRes.window || "monthly"}: ${quotaRes.used}/${quotaRes.limit}). Upgrade your plan to schedule more posts.`,
                });
            }

            const scheduledDocs = [];
            for (const item of resolvedPlatformPayloads) {
                let accountId = item.socialAccountId;
                if (accountId) {
                    const owned = await SocialAccount.findOne({ _id: accountId, userId: req.userId }).lean();
                    if (!owned) {
                        await releasePostCredit({ workspaceOwnerId: ownerKey, jobId: String(mainPost._id), reason: "Unauthorized social account aborted schedule" }).catch(() => {});
                        await Post.deleteOne({ _id: mainPost._id }).catch(() => {});
                        return res.status(403).json({ success: false, message: `Unauthorized social account for ${getPlatformLabel(item.platform)}.` });
                    }
                } else {
                    const acc = await SocialAccount.findOne({
                        userId: req.userId,
                        platform: item.platform,
                        isConnected: true,
                    }).sort({ updatedAt: -1 }) || await SocialAccount.findOne({
                        userId: req.userId,
                        platform: item.platform,
                    }).sort({ updatedAt: -1 });
                    if (acc) accountId = acc._id;
                }

                const ruleEval = await evaluateChannelRules({
                    workspaceOwnerId: ownerKey,
                    platform: item.platform,
                    socialAccountId: accountId,
                    contentText: item.contentText,
                });
                if (ruleEval.dailyCapExceeded) {
                    await releasePostCredit({ workspaceOwnerId: ownerKey, jobId: String(mainPost._id), reason: "Channel daily cap exceeded" }).catch(() => {});
                    await ScheduledPost.deleteMany({ postId: mainPost._id }).catch(() => {});
                    await Post.deleteOne({ _id: mainPost._id }).catch(() => {});
                    return res.status(429).json({
                        success: false,
                        code: "CHANNEL_DAILY_CAP_EXCEEDED",
                        message: ruleEval.dailyCapReason,
                    });
                }

                const childStatus = ruleEval.requireApproval ? "awaiting_approval" : "scheduled";
                const doc = await ScheduledPost.create({
                    userId: req.userId,
                    workspaceOwnerId: ownerKey,
                    postId: mainPost._id,
                    socialAccountId: accountId,
                    platform: item.platform,
                    postType: item.postType,
                    isShort: item.isShort,
                    title: item.title,
                    description: item.description,
                    tags: item.tags,
                    privacyStatus: item.privacyStatus,
                    categoryId: item.categoryId,
                    playlistId: item.playlistId,
                    selfDeclaredMadeForKids: item.selfDeclaredMadeForKids,
                    coverUrl: item.coverUrl,
                    coverTimestampMs: item.coverTimestampMs,
                    shareToFeed: item.shareToFeed,
                    disableComment: item.disableComment,
                    disableDuet: item.disableDuet,
                    disableStitch: item.disableStitch,
                    linkUrl: item.linkUrl,
                    targetId: item.targetId,
                    targetType: item.targetType,
                    contentText: ruleEval.contentText || item.contentText,
                    mediaUrl: item.mediaUrl,
                    mediaUrls: item.mediaUrls,
                    channelSettings: mergedChannelSettings,
                    canonicalPayload: item.canonicalPayload,
                    variantSource: item.variantSource || "manual",
                    mediaAssetId: mediaAssetId || undefined,
                    uploadSessionId: item.uploadSessionId,
                    scheduledAt: scheduledUtcDate,
                    timezone: resolvedTz,
                    status: childStatus,
                    approvalStatus: ruleEval.requireApproval ? "pending" : "approved",
                    maxRetries: ruleEval.maxRetries ?? 3,
                    publishLogs: [{
                        event: "scheduled",
                        detail: `Scheduled for ${getPlatformLabel(item.platform)} at ${scheduledUtcDate.toISOString()} (${resolvedTz})`,
                    }],
                });
                scheduledDocs.push(doc);
            }

            if (scheduledDocs[0]?.socialAccountId && !mainPost.socialAccountId) {
                mainPost.socialAccountId = scheduledDocs[0].socialAccountId;
                await mainPost.save();
            }

            return res.status(201).json({
                success: true,
                post: {
                    ...normalizePost(mainPost.toObject()),
                    childPublications: scheduledDocs.map((d) => normalizePost(d.toObject())),
                },
                scheduledPosts: scheduledDocs.map((d) => normalizePost(d.toObject())),
                isScheduled: true,
            });
        }

        return res.status(201).json({
            success: true,
            post: normalizePost(mainPost.toObject()),
            isScheduled: false,
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// GET /api/posts
export const getPosts = async (req, res) => {
    try {
        const { status, limit = 100 } = req.query;
        const ownerId = getOwnerKey(req);
        const query = { userId: req.userId };
        const statusList = status ? status.split(",").map((s) => s.trim()).filter(Boolean) : null;
        if (statusList) {
            query.status = { $in: statusList };
        }

        const safeLimit = Math.min(200, Math.max(1, parseInt(limit, 10) || 100));
        const [posts, scheduledPosts] = await Promise.all([
            Post.find(query).sort({ createdAt: -1 }).limit(safeLimit).lean(),
            ScheduledPost.find({ $or: [{ workspaceOwnerId: ownerId }, { userId: req.userId }] })
                .sort({ scheduledAt: -1, createdAt: -1 })
                .limit(safeLimit)
                .lean(),
        ]);

        // Preserve exact lifecycle status (NEVER flatten failed/needs_action/processing to "scheduled")
        const normalizedScheduled = scheduledPosts.map((p) => ({
            ...normalizePost(p),
            isScheduledDoc: true,
        }));

        // Group child scheduled posts by parent postId
        const childrenByParent = new Map();
        for (const sp of normalizedScheduled) {
            if (sp.postId) {
                const key = String(sp.postId);
                if (!childrenByParent.has(key)) childrenByParent.set(key, []);
                childrenByParent.get(key).push(sp);
            }
        }

        const normalizedPosts = posts.map((p) => {
            const norm = normalizePost(p);
            const children = childrenByParent.get(String(p._id)) || [];
            if (children.length > 0) {
                norm.childPublications = children;
            }
            return norm;
        });

        const combinedPosts = [...normalizedPosts];
        const existingIds = new Set(combinedPosts.map((p) => String(p._id)));
        const linkedChildIds = new Set(
            normalizedScheduled.filter((sp) => sp.postId && existingIds.has(String(sp.postId))).map((sp) => String(sp._id))
        );

        for (const sp of normalizedScheduled) {
            const idStr = String(sp._id);
            if (existingIds.has(idStr) || linkedChildIds.has(idStr)) continue;
            if (!statusList || statusList.includes(sp.status)) {
                combinedPosts.push(sp);
                existingIds.add(idStr);
            }
        }

        return res.status(200).json({
            success: true,
            posts: combinedPosts,
            scheduledPosts: normalizedScheduled,
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// GET /api/posts/scheduled
export const getScheduledPosts = async (req, res) => {
    try {
        const ownerId = getOwnerKey(req);
        const scheduledPosts = await ScheduledPost.find({
            $or: [{ workspaceOwnerId: ownerId }, { userId: req.userId }],
        })
            .sort({ scheduledAt: -1 })
            .lean();
        return res.status(200).json({
            success: true,
            scheduledPosts: scheduledPosts.map((p) => ({ ...normalizePost(p), isScheduledDoc: true })),
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/posts/scheduled/:id/retry (also /api/posts/:id/retry)
export const retryScheduledPost = async (req, res) => {
    try {
        const ownerId = getOwnerKey(req);
        const post = await ScheduledPost.findOne({
            _id: req.params.id,
            $or: [{ workspaceOwnerId: ownerId }, { userId: req.userId }],
        });
        if (!post) return res.status(404).json({ success: false, message: "Scheduled post not found" });
        if (post.status === "published") {
            return res.status(409).json({ success: false, code: "ALREADY_PUBLISHED", message: "Published posts cannot be retried." });
        }

        if (!post.socialAccountId && post.platform) {
            const plt = normalizePlatformId(post.platform);
            const acc = await SocialAccount.findOne({
                userId: post.userId,
                platform: plt,
                isConnected: true,
            }).sort({ updatedAt: -1 }) || await SocialAccount.findOne({
                userId: post.userId,
                platform: plt,
            }).sort({ updatedAt: -1 });
            if (acc) post.socialAccountId = acc._id;
        }

        post.status = "pending";
        post.scheduledAt = new Date();
        post.nextRetryAt = null;
        post.retryCount = 0;
        post.lastError = null;
        post.publishLogs.push({ event: "manual_retry", detail: `Re-queued for ${getPlatformLabel(post.platform)}` });
        await post.save();
        if (post.postId) await syncParentPostStatus(post.postId);

        return res.status(200).json({
            success: true,
            message: `Post queued for retry on ${getPlatformLabel(post.platform)}`,
            post: { ...normalizePost(post.toObject()), isScheduledDoc: true },
        });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// DELETE /api/posts/:id
export const deletePost = async (req, res) => {
    try {
        const ownerId = getOwnerKey(req);
        const [deletedPost, deletedScheduled] = await Promise.all([
            Post.findOneAndDelete({ _id: req.params.id, userId: req.userId }),
            ScheduledPost.findOneAndDelete({
                _id: req.params.id,
                $or: [{ workspaceOwnerId: ownerId }, { userId: req.userId }],
            }),
        ]);
        if (deletedPost) {
            await ScheduledPost.deleteMany({ postId: deletedPost._id, status: { $ne: "published" } }).catch(() => {});
            if (deletedPost.status !== "published" && deletedPost.status !== "partial") {
                await releasePostCredit({
                    workspaceOwnerId: ownerId,
                    jobId: String(deletedPost._id),
                    reason: "Deleted before publication",
                }).catch(() => {});
            }
        }
        if (deletedScheduled?.postId) {
            await syncParentPostStatus(deletedScheduled.postId);
        } else if (deletedScheduled && deletedScheduled.status !== "published") {
            await releasePostCredit({
                workspaceOwnerId: ownerId,
                jobId: String(deletedScheduled._id),
                reason: "Deleted before publication",
            }).catch(() => {});
        }
        return res.status(200).json({ success: true, message: "Post deleted" });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// GET /api/posts/queue — return flat array preserving true platform metadata
export const getContentQueue = async (req, res) => {
    try {
        const [queueItems, queuedPosts] = await Promise.all([
            ContentQueue.find({ userId: req.userId }).sort({ createdAt: -1 }).lean(),
            Post.find({ userId: req.userId, status: "queued" }).sort({ createdAt: -1 }).lean(),
        ]);

        const normalized = [
            ...queuedPosts.map(normalizePost),
            ...queueItems.map((item) => {
                const plt = item.platform ? normalizePlatformId(item.platform) : null;
                return {
                    _id: item._id,
                    content: item.rawContent || item.title || "",
                    status: item.status || "pending",
                    platform: plt,
                    platforms: plt ? [plt] : [],
                    postType: item.contentType === "video" ? "video" : "text",
                    createdAt: item.createdAt,
                    source: item.source,
                    title: item.title,
                    isQueueItem: true,
                };
            }),
        ];

        return res.status(200).json(normalized);
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/posts/queue/:id/approve
export const approveContentQueue = async (req, res) => {
    try {
        const item = await ContentQueue.findOne({ _id: req.params.id, userId: req.userId });
        if (item) {
            item.status = "approved";
            await item.save();
            return res.status(200).json({ success: true, message: "Content approved" });
        }

        const post = await Post.findOne({ _id: req.params.id, userId: req.userId });
        if (post) {
            post.status = "approved";
            await post.save();
            return res.status(200).json({ success: true, message: "Post approved" });
        }

        return res.status(404).json({ success: false, message: "Item not found" });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/posts/queue/:id/reject
export const rejectContentQueue = async (req, res) => {
    try {
        const { reason = "Rejected by user" } = req.body;

        const item = await ContentQueue.findOne({ _id: req.params.id, userId: req.userId });
        if (item) {
            item.status = "rejected";
            item.decisionReason = reason;
            await item.save();
            return res.status(200).json({ success: true, message: "Content rejected" });
        }

        const post = await Post.findOne({ _id: req.params.id, userId: req.userId });
        if (post) {
            post.status = "rejected";
            await post.save();
            return res.status(200).json({ success: true, message: "Post rejected" });
        }

        return res.status(404).json({ success: false, message: "Item not found" });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/posts/queue/fetch
export const fetchExternalContent = async (req, res) => {
    try {
        const { topic = "technology", source = "rss", items = [] } = req.body;
        const savedItems = [];

        if (items && items.length > 0) {
            for (const it of items) {
                const doc = await ContentQueue.create({
                    userId: req.userId,
                    source: it.source || source,
                    contentType: it.contentType || "text_only",
                    title: it.title || `Content from ${source}`,
                    rawContent: it.content || it.rawContent || it.summary,
                    summary: it.summary,
                    mediaUrl: it.mediaUrl,
                    status: "pending",
                });
                savedItems.push(doc);
            }
        } else {
            const doc = await ContentQueue.create({
                userId: req.userId,
                source,
                contentType: "text_only",
                title: `Discovery: ${topic}`,
                rawContent: `Latest developments and insights regarding ${topic} across industry channels.`,
                status: "pending",
            });
            savedItems.push(doc);
        }

        return res.status(201).json({ success: true, count: savedItems.length, items: savedItems });
    } catch (error) {
        return res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/posts/:id/publish — Unified, idempotent instant publish via publishPost()
export const publishPostNow = async (req, res) => {
    try {
        const ownerId = getOwnerKey(req);
        let post = await Post.findOne({ _id: req.params.id, userId: req.userId });

        // Handle ContentQueue promotion ONLY when platform is explicitly known
        if (!post) {
            const queueItem = await ContentQueue.findOne({ _id: req.params.id, userId: req.userId });
            if (queueItem) {
                const requestedPlatform = normalizePlatformId(req.body?.platform || queueItem.platform || "");
                if (!requestedPlatform || requestedPlatform === "general") {
                    return res.status(400).json({
                        success: false,
                        code: "PLATFORM_REQUIRED",
                        message: "Select a destination platform before publishing this queued item.",
                    });
                }
                post = await Post.create({
                    userId: req.userId,
                    platform: requestedPlatform,
                    platforms: [requestedPlatform],
                    contentText: queueItem.rawContent || queueItem.title,
                    status: "queued",
                });
                await ContentQueue.deleteOne({ _id: queueItem._id });
            }
        }

        // Handle ScheduledPost directly with atomic duplicate-publish guard
        if (!post) {
            const existingSched = await ScheduledPost.findOne({
                _id: req.params.id,
                $or: [{ workspaceOwnerId: ownerId }, { userId: req.userId }],
            });
            if (!existingSched) {
                return res.status(404).json({ success: false, message: "Post not found" });
            }
            if (existingSched.status === "published") {
                return res.status(409).json({
                    success: false,
                    code: "ALREADY_PUBLISHED",
                    message: `This post has already been published to ${getPlatformLabel(existingSched.platform)}.`,
                });
            }

            const locked = await ScheduledPost.findOneAndUpdate(
                {
                    _id: existingSched._id,
                    status: { $nin: ["published", "publishing", "processing", "uploading"] },
                },
                { $set: { status: "publishing", lockedAt: new Date(), lastAttemptAt: new Date() } },
                { new: true }
            );
            if (!locked) {
                return res.status(409).json({
                    success: false,
                    code: "PUBLISH_IN_PROGRESS",
                    message: "This post is already being published.",
                });
            }

            const creditJobId = String(locked.postId || locked._id);
            const quotaRes = await reservePostCredit({
                workspaceOwnerId: ownerId,
                userId: req.userId,
                jobId: creditJobId,
                destinationCount: 1,
                source: "composer",
            });
            if (!quotaRes.allowed) {
                locked.status = "needs_action";
                locked.lastError = `Publishing quota exceeded (${quotaRes.window || "monthly"}: ${quotaRes.used}/${quotaRes.limit}).`;
                await locked.save();
                if (locked.postId) await syncParentPostStatus(locked.postId);
                return res.status(402).json({
                    success: false,
                    code: "QUOTA_EXCEEDED",
                    message: locked.lastError,
                });
            }

            try {
                const result = await publishPost(locked);
                locked.status = "published";
                locked.publishedAt = new Date();
                locked.externalPostId = result.id;
                locked.resultUrl = result.url || null;
                locked.lastError = null;
                locked.publishLogs.push({ event: "published_now", detail: `${getPlatformLabel(locked.platform)} ID: ${result.id}` });
                await locked.save();
                await commitPostCredit({ workspaceOwnerId: ownerId, jobId: creditJobId, destinationCount: 1, publishedCount: 1 });
                if (locked.postId) await syncParentPostStatus(locked.postId);

                return res.status(200).json({
                    success: true,
                    message: `Published to ${getPlatformLabel(locked.platform)}`,
                    postId: result.id,
                    url: result.url,
                    postIds: { [locked.platform]: result.id },
                    post: { ...normalizePost(locked.toObject()), isScheduledDoc: true },
                });
            } catch (err) {
                locked.status = err?.needsAction ? "needs_action" : "failed";
                locked.lastError = err.message;
                locked.publishLogs.push({ event: "publish_now_failed", detail: err.message });
                await locked.save();
                if (locked.postId) {
                    await syncParentPostStatus(locked.postId);
                } else if (err?.needsAction || err?.retryable === false) {
                    await releasePostCredit({ workspaceOwnerId: ownerId, jobId: creditJobId, reason: err.message }).catch(() => {});
                }

                const statusCode = err?.status || (err?.code === "AUTH_EXPIRED" ? 401 : 502);
                return res.status(statusCode).json({
                    success: false,
                    code: err?.code || "PUBLISH_FAILED",
                    requiresReconnect: err?.code === "AUTH_EXPIRED" || err?.code === "YOUTUBE_REAUTH_REQUIRED",
                    message: `${getPlatformLabel(locked.platform)} publishing failed: ${err.message}`,
                });
            }
        }

        // Handle parent Post with duplicate-publish guard & per-platform isolation
        if (post.status === "published") {
            return res.status(409).json({
                success: false,
                code: "ALREADY_PUBLISHED",
                message: "This post has already been published.",
            });
        }

        const platforms = [...new Set(
            (Array.isArray(post.platforms) && post.platforms.length > 0 ? post.platforms : [post.platform])
                .map((p) => normalizePlatformId(p))
                .filter((p) => p && p !== "general")
        )];
        if (platforms.length === 0) {
            return res.status(400).json({
                success: false,
                code: "PLATFORM_REQUIRED",
                message: "No destination platform specified for this post.",
            });
        }

        const lockedPost = await Post.findOneAndUpdate(
            { _id: post._id, status: { $nin: ["published", "publishing"] } },
            { $set: { status: "publishing" } },
            { new: true }
        );
        if (!lockedPost) {
            return res.status(409).json({
                success: false,
                code: "PUBLISH_IN_PROGRESS",
                message: "This post is already being published.",
            });
        }

        // PHASE 7: One unique post job consumes strictly 1 post credit across N connected destinations
        const creditJobId = String(lockedPost._id);
        const quotaRes = await reservePostCredit({
            workspaceOwnerId: ownerId,
            userId: req.userId,
            jobId: creditJobId,
            destinationCount: platforms.length,
            source: "composer",
        });
        if (!quotaRes.allowed) {
            lockedPost.status = "failed";
            lockedPost.lastError = `Publishing quota exhausted (${quotaRes.window || "monthly"}: ${quotaRes.used}/${quotaRes.limit}).`;
            await lockedPost.save();
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: quotaRes.window,
                used: quotaRes.used,
                limit: quotaRes.limit,
                message: lockedPost.lastError,
            });
        }

        const platformConfigs = lockedPost.channelSettings?.platformConfigs || {};
        const publishedPostIds = {};
        const platformResults = { ...(lockedPost.platformResults || {}) };
        const successLabels = [];
        const failureMessages = [];
        let firstSuccessId = lockedPost.platformPostId || null;
        let firstSuccessUrl = lockedPost.resultUrl || null;

        for (const plt of platforms) {
            const cfg = platformConfigs[plt] || {};
            const approvedCanonical = lockedPost.approvedPayloads?.[plt] || {};
            const pltMediaUrls = Array.isArray(approvedCanonical.mediaUrls) && approvedCanonical.mediaUrls.length > 0
                ? approvedCanonical.mediaUrls
                : Array.isArray(cfg.mediaUrls) && cfg.mediaUrls.length > 0
                    ? cfg.mediaUrls.filter(Boolean)
                    : (cfg.mediaUrl ? [cfg.mediaUrl] : (lockedPost.mediaUrls || []));
            const dispatchPayload = {
                ...lockedPost.toObject(),
                ...cfg,
                ...approvedCanonical,
                _id: lockedPost._id,
                userId: req.userId,
                workspaceOwnerId: ownerId,
                platform: plt,
                contentText: approvedCanonical.contentText ?? cfg.contentText ?? cfg.content ?? cfg.caption ?? lockedPost.contentText ?? lockedPost.content ?? "",
                mediaUrls: pltMediaUrls,
                mediaUrl: pltMediaUrls[0] || null,
                postType: (approvedCanonical.postType || cfg.postType || lockedPost.postType || "TEXT").toUpperCase(),
                socialAccountId: approvedCanonical.socialAccountId || cfg.socialAccountId || (platforms.length === 1 ? lockedPost.socialAccountId : null),
                targetId: approvedCanonical.targetId || cfg.targetId || lockedPost.targetId || null,
            };

            try {
                let resItem;
                if (plt === "youtube" && cfg.preUploadedVideoId) {
                    resItem = {
                        id: String(cfg.preUploadedVideoId),
                        url: cfg.preUploadedVideoUrl || buildPlatformPostUrl("youtube", cfg.preUploadedVideoId, { isShort: dispatchPayload.isShort }),
                    };
                } else {
                    resItem = await publishPost(dispatchPayload);
                }
                publishedPostIds[plt] = resItem.id;
                platformResults[plt] = {
                    status: "published",
                    id: resItem.id,
                    url: resItem.url || null,
                    error: null,
                    publishedAt: new Date().toISOString(),
                };
                if (!firstSuccessId) firstSuccessId = resItem.id;
                if (!firstSuccessUrl && resItem.url) firstSuccessUrl = resItem.url;
                successLabels.push(getPlatformLabel(plt));
            } catch (pltErr) {
                platformResults[plt] = {
                    status: pltErr?.needsAction ? "needs_action" : "failed",
                    id: null,
                    url: null,
                    error: pltErr.message,
                    code: pltErr?.code || "PUBLISH_FAILED",
                };
                failureMessages.push(`${getPlatformLabel(plt)}: ${pltErr.message}`);
            }
        }

        const successCount = successLabels.length;
        const failCount = failureMessages.length;

        lockedPost.platformResults = platformResults;
        lockedPost.platformPostId = firstSuccessId;
        lockedPost.resultUrl = firstSuccessUrl;
        if (successCount === platforms.length) {
            lockedPost.status = "published";
            lockedPost.publishedAt = new Date();
            lockedPost.lastError = null;
        } else if (successCount > 0) {
            lockedPost.status = "partial";
            lockedPost.publishedAt = new Date();
            lockedPost.lastError = failureMessages.join(" | ");
        } else {
            lockedPost.status = "failed";
            lockedPost.lastError = failureMessages.join(" | ");
        }
        await lockedPost.save();

        if (successCount === 0) {
            await releasePostCredit({
                workspaceOwnerId: ownerId,
                jobId: creditJobId,
                reason: `All ${platforms.length} destination(s) failed: ${failureMessages.join(" | ")}`,
            }).catch(() => {});
            const firstErr = Object.values(platformResults)[0];
            const statusCode = firstErr?.code === "AUTH_EXPIRED" ? 401 : 502;
            return res.status(statusCode).json({
                success: false,
                code: firstErr?.code || "PUBLISH_FAILED",
                message: `Publishing failed — ${failureMessages.join(" | ")}`,
                platformResults,
                post: normalizePost(lockedPost.toObject()),
            });
        }

        // At least 1 destination succeeded (full or partial): consume strictly 1 post credit
        await commitPostCredit({
            workspaceOwnerId: ownerId,
            jobId: creditJobId,
            destinationCount: platforms.length,
            publishedCount: successCount,
        }).catch(() => {});

        return res.status(200).json({
            success: failCount === 0,
            partial: failCount > 0,
            message: failCount === 0
                ? `Published to ${successLabels.join(" and ")}`
                : `Published to ${successLabels.join(", ")}. Failed: ${failureMessages.join(" | ")}`,
            postIds: publishedPostIds,
            postId: firstSuccessId,
            url: firstSuccessUrl,
            platformResults,
            post: normalizePost(lockedPost.toObject()),
        });
    } catch (error) {
        console.error("publishPostNow error:", error.response?.data || error.message);
        return res.status(500).json({
            success: false,
            message: error.message,
        });
    }
};
