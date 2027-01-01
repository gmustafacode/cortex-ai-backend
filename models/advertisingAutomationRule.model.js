import mongoose from "mongoose";

const advertisingAutomationRuleSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true, maxlength: 200 },
        provider: { type: String, default: "all" },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCampaign", default: null },
        isEnabled: { type: Boolean, default: true, index: true },
        metric: { type: String, enum: ["cpa", "roas", "ctr", "spend"], required: true },
        operator: { type: String, enum: ["gt", "lt", "gte", "lte"], required: true },
        threshold: { type: Number, required: true },
        action: { type: String, enum: ["alert_only", "pause_campaign", "queue_budget_increase", "queue_budget_decrease"], default: "alert_only" },
        requireHumanApproval: { type: Boolean, default: true },
        cooldownHours: { type: Number, default: 12, min: 1, max: 720 },
        lastTriggeredAt: { type: Date, default: null },
    },
    { timestamps: true }
);

advertisingAutomationRuleSchema.index({ workspaceOwnerId: 1, isEnabled: 1 });

export default mongoose.model("AdvertisingAutomationRule", advertisingAutomationRuleSchema);
