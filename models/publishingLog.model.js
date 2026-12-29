import mongoose from "mongoose";

const publishingLogSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true, index: true },
        postId: { type: String, default: null, index: true },
        scheduledPostId: { type: String, default: null, index: true },
        platform: { type: String, required: true, index: true },
        status: {
            type: String,
            enum: ["queued", "processing", "published", "retrying", "failed", "needs_action", "skipped_frozen"],
            required: true,
            index: true,
        },
        attemptNumber: { type: Number, default: 1 },
        idempotencyKey: { type: String, default: null, index: true },
        platformPostId: { type: String, default: null },
        platformUrl: { type: String, default: null },
        errorCode: { type: String, default: null },
        errorMessage: { type: String, default: null },
        durationMs: { type: Number, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

publishingLogSchema.index({ createdAt: -1 });
publishingLogSchema.index({ platform: 1, status: 1, createdAt: -1 });

export default mongoose.model("PublishingLog", publishingLogSchema);
