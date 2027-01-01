import mongoose from "mongoose";

const scheduledPostSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, default: null, index: true },
        postId: { type: mongoose.Schema.Types.ObjectId, ref: "Post", default: null, index: true },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "Campaign", default: null, index: true },
        socialAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "SocialAccount", default: null },
        platform: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            index: true,
        },
        postType: { type: String, default: "TEXT" },
        title: { type: String, default: null },
        description: { type: String, default: null },
        tags: [{ type: String }],
        isShort: { type: Boolean, default: false },
        categoryId: { type: String, default: null },
        playlistId: { type: String, default: null },
        selfDeclaredMadeForKids: { type: Boolean, default: false },
        coverUrl: { type: String, default: null },
        coverTimestampMs: { type: Number, default: 0 },
        shareToFeed: { type: Boolean, default: true },
        disableComment: { type: Boolean, default: false },
        disableDuet: { type: Boolean, default: false },
        disableStitch: { type: Boolean, default: false },
        resultUrl: { type: String, default: null },
        uploadSessionId: { type: String, default: null },
        parentPostId: { type: mongoose.Schema.Types.ObjectId, ref: "ScheduledPost", default: null },
        channelSettings: { type: mongoose.Schema.Types.Mixed, default: {} },
        canonicalPayload: { type: mongoose.Schema.Types.Mixed, default: null },
        variantSource: { type: String, enum: ["manual", "ai_generated", "user_edited", "approved_canonical"], default: "manual" },
        mediaAssetId: { type: mongoose.Schema.Types.ObjectId, ref: "MediaAsset", default: null },
        shortUrl: { type: String, default: null },
        source: { type: String, default: "composer" },
        privacyStatus: { type: String, default: "public" },
        contentText: { type: String, required: true },
        mediaUrl: { type: String, default: null },
        mediaUrls: [{ type: String }],
        linkUrl: { type: String, default: null },
        targetType: { type: String, default: "FEED" },
        targetId: { type: String, default: null },
        status: {
            type: String,
            enum: [
                "draft",
                "awaiting_approval",
                "pending",
                "queued",
                "scheduled",
                "uploading",
                "processing",
                "publishing",
                "retrying",
                "published",
                "failed",
                "needs_action",
                "cancelled",
                "rejected",
            ],
            default: "pending",
            index: true,
        },
        // Mandatory human approval metadata for AI-generated content
        isAiGenerated: { type: Boolean, default: false },
        approvalStatus: {
            type: String,
            enum: ["not_required", "pending", "approved", "rejected"],
            default: "approved",
            index: true,
        },
        approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
        approvedAt: { type: Date, default: null },
        // Scheduling & recurrence
        scheduledAt: { type: Date, index: true },
        publishedAt: { type: Date, default: null },
        timezone: { type: String, default: "UTC" },
        recurrence: {
            enabled: { type: Boolean, default: false },
            frequency: { type: String, enum: ["none", "daily", "weekly", "monthly"], default: "none" },
            interval: { type: Number, default: 1, min: 1 },
            daysOfWeek: [{ type: Number, min: 0, max: 6 }],
            endDate: { type: Date, default: null },
        },
        // Reliability, locking, retries, idempotency
        lockedAt: { type: Date, default: null },
        externalPostId: { type: String, default: null },
        contentId: { type: mongoose.Schema.Types.ObjectId, default: null },
        idempotencyKey: { type: String, default: null },
        automationTriggerKey: { type: String, default: null },
        retryCount: { type: Number, default: 0 },
        maxRetries: { type: Number, default: 3 },
        nextRetryAt: { type: Date, default: null },
        lastAttemptAt: { type: Date, default: null },
        lastError: { type: String, default: null },
        publishLogs: [
            {
                at: { type: Date, default: Date.now },
                event: { type: String },
                detail: { type: String },
            },
        ],
    },
    { timestamps: true }
);

scheduledPostSchema.index(
    { userId: 1, automationTriggerKey: 1, platform: 1, socialAccountId: 1 },
    { unique: true, sparse: true }
);
scheduledPostSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
scheduledPostSchema.index({ status: 1, scheduledAt: 1 });

export default mongoose.model("ScheduledPost", scheduledPostSchema);
