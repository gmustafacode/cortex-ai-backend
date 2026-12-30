import mongoose from "mongoose";

const advertisingAuditLogSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        actorUserId: { type: String, required: true },
        actorEmail: { type: String, default: null },
        action: { type: String, required: true, index: true },
        entityType: { type: String, required: true }, // campaign | ad_group | ad | account | automation_rule
        entityId: { type: String, required: true, index: true },
        provider: { type: String, default: null },
        financialImpact: { type: Boolean, default: false },
        confirmedBudgetAmount: { type: Number, default: null },
        currency: { type: String, default: null },
        details: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

advertisingAuditLogSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("AdvertisingAuditLog", advertisingAuditLogSchema);
