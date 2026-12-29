import mongoose from "mongoose";

const usageCounterSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        periodKey: { type: String, required: true }, // e.g. "2026-12"
        metric: {
            type: String,
            required: true,
            enum: ["ai_calls", "posts_published", "media_bytes", "api_calls"],
        },
        count: { type: Number, default: 0, min: 0 },
    },
    { timestamps: true }
);

usageCounterSchema.index({ workspaceOwnerId: 1, periodKey: 1, metric: 1 }, { unique: true });

export default mongoose.model("UsageCounter", usageCounterSchema);
