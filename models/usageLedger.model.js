import mongoose from "mongoose";

const usageLedgerSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, default: null },
        subscriptionId: { type: String, default: null },
        category: {
            type: String,
            enum: ["posts", "ai_credits", "api_calls", "media_bytes", "social_accounts", "team_seats"],
            required: true,
            index: true,
        },
        operation: { type: String, required: true }, // e.g. "publish_job", "seo_single", "public_api"
        periodKeys: [{ type: String }],
        amount: { type: Number, required: true },
        previousBalance: { type: Number, default: 0 },
        newBalance: { type: Number, default: 0 },
        relatedJobId: { type: String, default: null, index: true },
        destinationCount: { type: Number, default: 1 },
        source: {
            type: String,
            enum: ["composer", "scheduler", "api", "ai_studio", "admin_adjustment", "system"],
            default: "system",
        },
        status: {
            type: String,
            enum: ["reserved", "consumed", "released", "failed"],
            default: "consumed",
            index: true,
        },
        idempotencyKey: { type: String, default: null },
        reason: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

usageLedgerSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
usageLedgerSchema.index({ workspaceOwnerId: 1, category: 1, createdAt: -1 });

export default mongoose.model("UsageLedger", usageLedgerSchema);
