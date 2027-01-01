import mongoose from "mongoose";

const aiModelSchema = new mongoose.Schema(
    {
        modelId: { type: String, required: true, trim: true, index: true },
        providerId: { type: String, required: true, lowercase: true, trim: true, index: true },
        displayName: { type: String, required: true, trim: true },
        taskTypes: [{ type: String }], // ["chat", "seo", "planning", "qa", "research", "analytics", "reasoning", "formatting"]
        capabilities: {
            text: { type: Boolean, default: true },
            json: { type: Boolean, default: true },
            streaming: { type: Boolean, default: false },
            tools: { type: Boolean, default: false },
            vision: { type: Boolean, default: false },
            embeddings: { type: Boolean, default: false },
            audio: { type: Boolean, default: false },
            webSearch: { type: Boolean, default: false },
        },
        contextWindow: { type: Number, default: null },
        maxOutputTokens: { type: Number, default: null },
        freeTierEligible: { type: Boolean, default: true },
        pricing: {
            inputPer1kUsd: { type: Number, default: null },
            outputPer1kUsd: { type: Number, default: null },
            verified: { type: Boolean, default: false },
        },
        priority: { type: Number, default: 100 },
        enabled: { type: Boolean, default: true, index: true },
        isDefault: { type: Boolean, default: false },
        availabilityStatus: {
            type: String,
            enum: ["available", "unverified", "degraded", "deprecated", "disabled"],
            default: "unverified",
        },
        avgLatencyMs: { type: Number, default: null },
        successRate: { type: Number, default: null },
        discoveredFromApi: { type: Boolean, default: false },
        lastSyncedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

aiModelSchema.index({ providerId: 1, modelId: 1 }, { unique: true });

export default mongoose.model("AiModel", aiModelSchema);
