import mongoose from "mongoose";

const aiAdRecommendationSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        campaignId: { type: mongoose.Schema.Types.ObjectId, ref: "AdvertisingCampaign", default: null, index: true },
        provider: { type: String, default: "all" },
        category: {
            type: String,
            enum: ["creative_refresh", "tracking_gap", "audience_saturation", "budget_reallocation", "pause_underperformer", "structural_readiness"],
            required: true,
        },
        title: { type: String, required: true },
        rationale: { type: String, required: true },
        groundedEvidence: { type: mongoose.Schema.Types.Mixed, default: {} },
        suggestedAction: { type: String, default: "review_only" }, // review_only | pause_campaign | adjust_budget | add_conversion_tracking | launch_ab_test
        proposedBudgetDelta: { type: Number, default: 0 },
        requiresSpendConfirmation: { type: Boolean, default: false },
        aiProviderUsed: { type: String, default: "deterministic_audit" },
        status: {
            type: String,
            enum: ["pending", "approved", "rejected", "applied", "dismissed"],
            default: "pending",
            index: true,
        },
        decidedByUserId: { type: String, default: null },
        decidedAt: { type: Date, default: null },
        decisionNote: { type: String, default: null },
    },
    { timestamps: true }
);

aiAdRecommendationSchema.index({ workspaceOwnerId: 1, status: 1, createdAt: -1 });

export default mongoose.model("AiAdRecommendation", aiAdRecommendationSchema);
