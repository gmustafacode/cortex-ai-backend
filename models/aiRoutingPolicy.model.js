import mongoose from "mongoose";

const aiRoutingPolicySchema = new mongoose.Schema(
    {
        name: { type: String, required: true, unique: true, default: "default" },
        activeStrategy: {
            type: String,
            enum: [
                "free_first",
                "quality_first",
                "lowest_latency",
                "highest_reliability",
                "capability_based",
                "admin_priority",
                "user_selected",
            ],
            default: "free_first",
        },
        allowPaidFallback: { type: Boolean, default: false },
        paidProviderIds: [{ type: String }],
        providerPriorityOrder: [{ type: String }],
        fallbackOrder: [{ type: String }],
        maxFallbackAttempts: { type: Number, default: 4, min: 1, max: 12 },
        defaultTimeoutMs: { type: Number, default: 25000, min: 3000, max: 120000 },
        defaultCooldownMs: { type: Number, default: 60000, min: 5000, max: 3600000 },
        circuitBreakerThreshold: { type: Number, default: 3, min: 1, max: 20 },
        enableWebResearchInWorkflow: { type: Boolean, default: true },
        updatedBy: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("AiRoutingPolicy", aiRoutingPolicySchema);
