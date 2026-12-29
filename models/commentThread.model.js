import mongoose from "mongoose";

const commentThreadSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        socialAccountId: { type: mongoose.Schema.Types.ObjectId, ref: "SocialAccount", default: null },
        platform: {
            type: String,
            required: true,
            lowercase: true,
            enum: ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads"],
        },
        externalPostId: { type: String, default: null },
        externalCommentId: { type: String, required: true },
        authorName: { type: String, default: "Unknown" },
        authorHandle: { type: String, default: null },
        message: { type: String, required: true },
        status: { type: String, enum: ["unread", "read", "replied", "archived"], default: "unread", index: true },
        assignedTo: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null, index: true },
        sentiment: { type: String, enum: ["positive", "neutral", "negative", "unknown"], default: "unknown" },
        replies: [
            {
                authorName: { type: String, default: "You" },
                message: { type: String, required: true },
                externalReplyId: { type: String, default: null },
                createdAt: { type: Date, default: Date.now },
            },
        ],
        receivedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

commentThreadSchema.index({ workspaceOwnerId: 1, platform: 1, externalCommentId: 1 }, { unique: true });

export default mongoose.model("CommentThread", commentThreadSchema);
