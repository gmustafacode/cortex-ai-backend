import mongoose from "mongoose";

const postSchema = new mongoose.Schema({
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    socialAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "SocialAccount" },
    platform: { type: String, default: "general" },
    platforms: [{ type: String }],
    
    postType: { type: String, default: "TEXT" },
    contentText: { type: String, required: true },
    content: { type: String },
    mediaUrls: [{ type: String }],
    
    targetType: { type: String, default: "FEED" },
    targetId: { type: String },
    visibility: { type: String, default: "PUBLIC" },
    
    status: { 
        type: String, 
        enum: [
            "draft",
            "awaiting_approval",
            "scheduled",
            "queued",
            "uploading",
            "processing",
            "publishing",
            "retrying",
            "partial",
            "published",
            "failed",
            "needs_action",
            "cancelled",
            "approved",
            "rejected",
        ], 
        default: "draft" 
    },
    scheduledAt: { type: Date },
    publishedAt: { type: Date, default: null },
    timezone: { type: String, default: "UTC" },
    title: { type: String, default: null },
    description: { type: String, default: null },
    linkUrl: { type: String, default: null },
    tags: [{ type: String }],
    isShort: { type: Boolean, default: false },
    channelSettings: { type: mongoose.Schema.Types.Mixed, default: {} },
    masterContent: { type: mongoose.Schema.Types.Mixed, default: null },
    aiVariants: { type: mongoose.Schema.Types.Mixed, default: {} },
    userEditedVariants: { type: mongoose.Schema.Types.Mixed, default: {} },
    approvedPayloads: { type: mongoose.Schema.Types.Mixed, default: {} },
    mediaAssetId: { type: mongoose.Schema.Types.ObjectId, ref: "MediaAsset", default: null },
    platformResults: { type: mongoose.Schema.Types.Mixed, default: {} },
    resultUrl: { type: String, default: null },
    
    platformPostId: { type: String },
    lastError: { type: String }
}, { timestamps: true, strict: false });

postSchema.pre("validate", function(next) {
    if (!this.contentText && this.content) {
        this.contentText = this.content;
    }
    if (!this.content && this.contentText) {
        this.content = this.contentText;
    }
    next();
});

export default mongoose.model("Post", postSchema);
