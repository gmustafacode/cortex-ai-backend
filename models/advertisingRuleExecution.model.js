import mongoose from "mongoose";

const advertisingRuleExecutionSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        ruleId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingAutomationRule", required: true, index: true },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCampaign", default: null },
        idempotencyKey: { type: String, required: true, unique: true },
        observedValue: { type: Number, default: null },
        actionTaken: { type: String, required: true },
        executionStatus: {
            type: String,
            enum: ["executed", "awaiting_approval", "blocked_kill_switch", "skipped_cooldown", "failed"],
            required: true,
        },
        detail: { type: String, default: "" },
    },
    { timestamps: true }
);

advertisingRuleExecutionSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("AdvertisingRuleExecution", advertisingRuleExecutionSchema);
