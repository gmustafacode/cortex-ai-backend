import mongoose from "mongoose";

const aiProviderSchema = new mongoose.Schema(
    {
        providerId: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, default: "" },
        adapterType: {
            type: String,
            enum: ["openai_compatible", "gemini", "anthropic", "cohere_v2", "tavily_search", "custom"],
            default: "openai_compatible",
        },
        category: {
            type: String,
            enum: ["llm", "router_aggregator", "search_rag", "multimodal", "custom"],
            default: "llm",
        },
        endpoint: { type: String, default: null },
        credentialEnvVar: { type: String, default: null },
        compositeAccountEnvVar: { type: String, default: null },
        encryptedApiKey: { type: String, default: null, select: false },
        encryptedAccountId: { type: String, default: null, select: false },
        keyHint: { type: String, default: null },
        credentialSource: { type: String, enum: ["none", "env", "db_encrypted", "both"], default: "none" },
        authHeaderType: { type: String, enum: ["bearer", "x_api_key", "google_key", "composite_bearer", "tavily_body"], default: "bearer" },
        sourceOrigin: { type: String, default: "builtin" }, // "freellmapi" | "builtin" | "admin_custom"

        enabled: { type: Boolean, default: true, index: true },
        priority: { type: Number, default: 100, index: true },
        timeoutMs: { type: Number, default: 25000 },
        maxRetries: { type: Number, default: 2 },
        cooldownMs: { type: Number, default: 60000 },

        isFreeTier: { type: Boolean, default: true },
        billingMode: { type: String, enum: ["free", "credit_grant", "paid", "unknown"], default: "free" },
        paidFallbackAuthorized: { type: Boolean, default: false },
        classificationStatus: {
            type: String,
            enum: ["ready", "requires_adapter", "requires_validation", "invalid", "expired", "unavailable", "unsupported", "duplicate", "missing_config"],
            default: "requires_validation",
        },

        healthStatus: {
            type: String,
            enum: ["unknown", "healthy", "degraded", "open_circuit", "invalid_credentials", "quota_exhausted", "unsupported", "disabled"],
            default: "unknown",
        },
        circuitState: { type: String, enum: ["closed", "open", "half_open"], default: "closed" },
        circuitOpenedAt: { type: Date, default: null },
        cooldownUntil: { type: Date, default: null },
        consecutiveFailures: { type: Number, default: 0 },
        lastError: { type: String, default: null },
        lastErrorCode: { type: String, default: null },
        lastCheckedAt: { type: Date, default: null },
        lastLatencyMs: { type: Number, default: null },
        avgLatencyMs: { type: Number, default: null },

        capabilities: {
            text: { type: Boolean, default: true },
            json: { type: Boolean, default: true },
            streaming: { type: Boolean, default: true },
            tools: { type: Boolean, default: false },
            vision: { type: Boolean, default: false },
            embeddings: { type: Boolean, default: false },
            audio: { type: Boolean, default: false },
            webSearch: { type: Boolean, default: false },
        },

        quotaInfo: {
            remainingRequests: { type: Number, default: null },
            remainingTokens: { type: Number, default: null },
            resetAt: { type: Date, default: null },
            note: { type: String, default: "Quota telemetry unknown until provider headers are observed" },
        },

        stats: {
            totalRequests: { type: Number, default: 0 },
            successes: { type: Number, default: 0 },
            failures: { type: Number, default: 0 },
            rateLimits: { type: Number, default: 0 },
            quotaExhaustions: { type: Number, default: 0 },
            fallbacksTriggered: { type: Number, default: 0 },
            tokensIn: { type: Number, default: 0 },
            tokensOut: { type: Number, default: 0 },
            estimatedCostUsd: { type: Number, default: 0 },
        },
        extraHeaders: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

export default mongoose.model("AiProvider", aiProviderSchema);
