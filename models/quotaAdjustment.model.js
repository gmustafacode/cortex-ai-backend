import mongoose from "mongoose";

const quotaAdjustmentSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        targetUserId: { type: String, default: null },
        targetEmail: { type: String, default: null },
        category: {
            type: String,
            enum: ["posts", "ai_credits", "api_calls", "social_accounts", "team_seats", "storage_mb", "automations"],
            required: true,
            index: true,
        },
        period: {
            type: String,
            enum: ["daily", "weekly", "monthly", "yearly", "custom"],
            default: "monthly",
        },
        adjustmentType: {
            type: String,
            enum: ["increase", "decrease", "set_limit", "temporary_grant", "revoke_grant"],
            required: true,
        },
        amount: { type: Number, required: true },
        previousEntitlement: { type: Number, default: null },
        newEntitlement: { type: Number, default: null },
        startsAt: { type: Date, default: Date.now },
        expiresAt: { type: Date, default: null, index: true },
        isActive: { type: Boolean, default: true, index: true },
        revokedAt: { type: Date, default: null },
        revokedBy: { type: String, default: null },
        revokeReason: { type: String, default: null },
        reason: { type: String, required: true },
        actingAdminId: { type: String, required: true },
        actingAdminEmail: { type: String, default: null },
    },
    { timestamps: true }
);

quotaAdjustmentSchema.index({ workspaceOwnerId: 1, category: 1, isActive: 1, expiresAt: 1 });

export default mongoose.model("QuotaAdjustment", quotaAdjustmentSchema);
