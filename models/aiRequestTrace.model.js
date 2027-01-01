import mongoose from "mongoose";

const attemptSchema = new mongoose.Schema(
    {
        providerId: { type: String, required: true },
        modelId: { type: String, default: null },
        status: { type: String, enum: ["success", "failed", "skipped"], required: true },
        errorCode: { type: String, default: null },
        errorMessage: { type: String, default: null },
        latencyMs: { type: Number, default: 0 },
        tokensIn: { type: Number, default: 0 },
        tokensOut: { type: Number, default: 0 },
    },
    { _id: false }
);

const aiRequestTraceSchema = new mongoose.Schema(
    {
        requestId: { type: String, required: true, unique: true, index: true },
        idempotencyKey: { type: String, default: null, index: true, sparse: true },
        workspaceOwnerId: { type: String, default: null, index: true },
        userId: { type: String, default: null, index: true },
        taskType: { type: String, default: "chat", index: true },
        agentName: { type: String, default: "router" },
        strategy: { type: String, default: "free_first" },
        selectedProviderId: { type: String, default: null, index: true },
        selectedModelId: { type: String, default: null },
        status: { type: String, enum: ["pending", "completed", "failed", "deduplicated"], default: "pending", index: true },
        fallbackCount: { type: Number, default: 0 },
        attempts: [attemptSchema],
        totalLatencyMs: { type: Number, default: 0 },
        tokensIn: { type: Number, default: 0 },
        tokensOut: { type: Number, default: 0 },
        estimatedCostUsd: { type: Number, default: 0 },
        customerCreditsCharged: { type: Number, default: 0 },
        errorCode: { type: String, default: null },
        errorMessage: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

export default mongoose.model("AiRequestTrace", aiRequestTraceSchema);
