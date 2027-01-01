import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import AiProvider from "../models/aiProvider.model.js";
import AiModel from "../models/aiModel.model.js";
import AiRoutingPolicy from "../models/aiRoutingPolicy.model.js";
import AiRequestTrace from "../models/aiRequestTrace.model.js";
import AiAgentRun from "../models/aiAgentRun.model.js";
import { AI_ROUTING_STRATEGIES } from "../config/aiCatalog.config.js";
import {
    ensureAiCatalogSeeded,
    runProviderHealthCheck,
    setProviderEncryptedCredential,
} from "../services/aiProvider.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();

// Strictly SUPER_ADMIN only — never exposes encrypted or raw API keys
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

function sanitizeProviderDoc(p) {
    const clean = { ...p };
    delete clean.encryptedApiKey;
    delete clean.encryptedAccountId;
    const envConfigured = Boolean(
        clean.credentialEnvVar &&
        process.env[clean.credentialEnvVar] &&
        (!clean.compositeAccountEnvVar || process.env[clean.compositeAccountEnvVar])
    );
    return {
        ...clean,
        hasCredential: Boolean(clean.keyHint || envConfigured),
        envConfigured,
    };
}

// GET /api/super-admin/ai/overview
router.get("/overview", async (req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const fromDate = req.query.from ? new Date(String(req.query.from)) : new Date(Date.now() - 30 * 86400000);
        const toDate = req.query.to ? new Date(String(req.query.to)) : new Date();
        const traceMatch = { createdAt: { $gte: fromDate, $lte: toDate } };

        const [providers, models, policy, traceSummary, tracesByProvider, tracesByModel, recentErrors, agentRuns] = await Promise.all([
            AiProvider.find({}).select("-encryptedApiKey -encryptedAccountId").sort({ priority: 1 }).lean(),
            AiModel.find({}).sort({ priority: 1 }).lean(),
            AiRoutingPolicy.findOne({ name: "default" }).lean(),
            AiRequestTrace.aggregate([
                { $match: traceMatch },
                {
                    $group: {
                        _id: "$status",
                        count: { $sum: 1 },
                        tokensIn: { $sum: "$tokensIn" },
                        tokensOut: { $sum: "$tokensOut" },
                        fallbacks: { $sum: "$fallbackCount" },
                        avgLatencyMs: { $avg: "$totalLatencyMs" },
                    },
                },
            ]),
            AiRequestTrace.aggregate([
                { $match: traceMatch },
                {
                    $group: {
                        _id: "$selectedProviderId",
                        requests: { $sum: 1 },
                        tokensIn: { $sum: "$tokensIn" },
                        tokensOut: { $sum: "$tokensOut" },
                        avgLatencyMs: { $avg: "$totalLatencyMs" },
                    },
                },
                { $sort: { requests: -1 } },
            ]),
            AiRequestTrace.aggregate([
                { $match: traceMatch },
                {
                    $group: {
                        _id: "$selectedModelId",
                        requests: { $sum: 1 },
                        tokensIn: { $sum: "$tokensIn" },
                        tokensOut: { $sum: "$tokensOut" },
                    },
                },
                { $sort: { requests: -1 } },
                { $limit: 15 },
            ]),
            AiRequestTrace.find({ ...traceMatch, status: "failed" }).sort({ createdAt: -1 }).limit(15).lean(),
            AiAgentRun.find({}).sort({ createdAt: -1 }).limit(20).lean(),
        ]);

        res.json({
            success: true,
            summary: {
                providersTotal: providers.length,
                providersEnabled: providers.filter((p) => p.enabled).length,
                providersHealthy: providers.filter((p) => p.healthStatus === "healthy").length,
                providersCircuitOpen: providers.filter((p) => p.circuitState === "open").length,
                modelsTotal: models.length,
                modelsEnabled: models.filter((m) => m.enabled).length,
                traceStats: traceSummary,
            },
            providers: providers.map(sanitizeProviderDoc),
            models,
            routingPolicy: policy,
            strategies: AI_ROUTING_STRATEGIES,
            tracesByProvider,
            tracesByModel,
            recentErrors,
            agentRuns,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET /api/super-admin/ai/providers
router.get("/providers", async (_req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const providers = await AiProvider.find({}).select("-encryptedApiKey -encryptedAccountId").sort({ priority: 1 }).lean();
        res.json({ success: true, providers: providers.map(sanitizeProviderDoc) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// POST /api/super-admin/ai/providers
router.post("/providers", async (req, res) => {
    try {
        const providerId = String(req.body.providerId || "").toLowerCase().replace(/[^a-z0-9_-]/g, "");
        if (!providerId || !req.body.name || !req.body.endpoint) {
            return res.status(400).json({ success: false, message: "providerId, name, and endpoint are required." });
        }
        const doc = await AiProvider.create({
            providerId,
            name: String(req.body.name).trim(),
            description: String(req.body.description || "").trim(),
            adapterType: req.body.adapterType || "openai_compatible",
            category: req.body.category || "llm",
            endpoint: String(req.body.endpoint).trim(),
            authHeaderType: req.body.authHeaderType || "bearer",
            sourceOrigin: "admin_custom",
            enabled: req.body.enabled !== false,
            priority: Number(req.body.priority) || 90,
            timeoutMs: Number(req.body.timeoutMs) || 25000,
            cooldownMs: Number(req.body.cooldownMs) || 60000,
            isFreeTier: req.body.isFreeTier !== false,
            billingMode: req.body.billingMode || "free",
            paidFallbackAuthorized: Boolean(req.body.paidFallbackAuthorized),
            classificationStatus: "requires_validation",
            capabilities: req.body.capabilities || { text: true, json: true, streaming: true },
        });
        if (req.body.apiKey) {
            await setProviderEncryptedCredential(providerId, { apiKey: req.body.apiKey, accountId: req.body.accountId || null });
        }
        await logAudit({ req, action: "admin.ai_provider_created", resourceType: "ai_provider", resourceId: providerId });
        const reloaded = await AiProvider.findById(doc._id).select("-encryptedApiKey -encryptedAccountId").lean();
        res.status(201).json({ success: true, provider: sanitizeProviderDoc(reloaded) });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// PATCH /api/super-admin/ai/providers/:providerId
router.patch("/providers/:providerId", async (req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const allow = {};
        for (const field of ["enabled", "priority", "timeoutMs", "maxRetries", "cooldownMs", "endpoint", "isFreeTier", "billingMode", "paidFallbackAuthorized", "classificationStatus", "capabilities", "description"]) {
            if (req.body[field] !== undefined) allow[field] = req.body[field];
        }
        if (allow.enabled === false) allow.healthStatus = "disabled";
        else if (allow.enabled === true && req.body.healthStatus === undefined) allow.circuitState = "closed";

        const updated = await AiProvider.findOneAndUpdate(
            { providerId: req.params.providerId.toLowerCase() },
            { $set: allow },
            { new: true }
        ).select("-encryptedApiKey -encryptedAccountId").lean();

        if (!updated) return res.status(404).json({ success: false, message: "AI provider not found." });
        await logAudit({ req, action: "admin.ai_provider_updated", resourceType: "ai_provider", resourceId: req.params.providerId, metadata: allow });
        res.json({ success: true, provider: sanitizeProviderDoc(updated) });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// POST /api/super-admin/ai/providers/:providerId/credentials — Encrypt & rotate/clear credential securely
router.post("/providers/:providerId/credentials", async (req, res) => {
    try {
        const result = await setProviderEncryptedCredential(req.params.providerId.toLowerCase(), {
            apiKey: req.body.apiKey !== undefined ? req.body.apiKey : null,
            accountId: req.body.accountId !== undefined ? req.body.accountId : null,
        });
        await logAudit({
            req,
            action: req.body.apiKey ? "admin.ai_credential_rotated" : "admin.ai_credential_cleared",
            resourceType: "ai_provider",
            resourceId: result.providerId,
            metadata: { keyHint: result.keyHint, credentialSource: result.credentialSource },
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(err.status || 400).json({ success: false, message: err.message });
    }
});

// POST /api/super-admin/ai/providers/:providerId/test — Live provider connection & model discovery
router.post("/providers/:providerId/test", async (req, res) => {
    try {
        const result = await runProviderHealthCheck(req.params.providerId.toLowerCase());
        await logAudit({
            req,
            action: "admin.ai_provider_tested",
            resourceType: "ai_provider",
            resourceId: req.params.providerId,
            metadata: { ok: result.ok, code: result.code, latencyMs: result.latencyMs },
        });
        res.json({ success: result.ok, result });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, message: err.message });
    }
});

// POST /api/super-admin/ai/providers/:providerId/reset-circuit
router.post("/providers/:providerId/reset-circuit", async (req, res) => {
    try {
        const updated = await AiProvider.findOneAndUpdate(
            { providerId: req.params.providerId.toLowerCase() },
            { $set: { circuitState: "closed", cooldownUntil: null, consecutiveFailures: 0, healthStatus: "unknown", lastError: null, lastErrorCode: null } },
            { new: true }
        ).select("-encryptedApiKey -encryptedAccountId").lean();
        if (!updated) return res.status(404).json({ success: false, message: "AI provider not found." });
        await logAudit({ req, action: "admin.ai_circuit_reset", resourceType: "ai_provider", resourceId: req.params.providerId });
        res.json({ success: true, provider: sanitizeProviderDoc(updated) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// GET/POST/PATCH Models
router.get("/models", async (req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const filter = req.query.providerId ? { providerId: String(req.query.providerId).toLowerCase() } : {};
        const models = await AiModel.find(filter).sort({ priority: 1, providerId: 1 }).lean();
        res.json({ success: true, models });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/models", async (req, res) => {
    try {
        const { providerId, modelId, displayName, taskTypes, capabilities, contextWindow, maxOutputTokens, freeTierEligible, priority, isDefault } = req.body || {};
        if (!providerId || !modelId) return res.status(400).json({ success: false, message: "providerId and modelId are required." });
        if (isDefault) await AiModel.updateMany({}, { $set: { isDefault: false } }).catch(() => {});
        const model = await AiModel.findOneAndUpdate(
            { providerId: String(providerId).toLowerCase(), modelId: String(modelId).trim() },
            {
                $set: {
                    displayName: displayName || modelId,
                    taskTypes: Array.isArray(taskTypes) ? taskTypes : ["chat"],
                    capabilities: capabilities || { text: true, json: true, streaming: true },
                    contextWindow: contextWindow ? Number(contextWindow) : null,
                    maxOutputTokens: maxOutputTokens ? Number(maxOutputTokens) : null,
                    freeTierEligible: freeTierEligible !== false,
                    priority: Number(priority) || 50,
                    enabled: true,
                    isDefault: Boolean(isDefault),
                    availabilityStatus: "available",
                },
            },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.ai_model_upserted", resourceType: "ai_model", resourceId: `${providerId}:${modelId}` });
        res.status(201).json({ success: true, model });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.patch("/models/:id", async (req, res) => {
    try {
        if (req.body.isDefault === true) {
            await AiModel.updateMany({}, { $set: { isDefault: false } }).catch(() => {});
        }
        const allow = {};
        for (const f of ["enabled", "isDefault", "priority", "taskTypes", "capabilities", "contextWindow", "maxOutputTokens", "freeTierEligible", "availabilityStatus"]) {
            if (req.body[f] !== undefined) allow[f] = req.body[f];
        }
        const model = await AiModel.findByIdAndUpdate(req.params.id, { $set: allow }, { new: true });
        if (!model) return res.status(404).json({ success: false, message: "Model not found." });
        await logAudit({ req, action: "admin.ai_model_updated", resourceType: "ai_model", resourceId: model._id, metadata: allow });
        res.json({ success: true, model });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// GET/PUT Routing Policy
router.get("/routing", async (_req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const policy = await AiRoutingPolicy.findOne({ name: "default" }).lean();
        res.json({ success: true, policy, strategies: AI_ROUTING_STRATEGIES });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.put("/routing", async (req, res) => {
    try {
        await ensureAiCatalogSeeded();
        const allow = { updatedBy: String(req.user._id) };
        for (const f of ["activeStrategy", "allowPaidFallback", "providerPriorityOrder", "fallbackOrder", "maxFallbackAttempts", "defaultTimeoutMs", "defaultCooldownMs", "circuitBreakerThreshold", "enableWebResearchInWorkflow"]) {
            if (req.body[f] !== undefined) allow[f] = req.body[f];
        }
        if (allow.activeStrategy && !AI_ROUTING_STRATEGIES.includes(allow.activeStrategy)) {
            return res.status(400).json({ success: false, message: "Invalid routing strategy." });
        }
        const policy = await AiRoutingPolicy.findOneAndUpdate(
            { name: "default" },
            { $set: allow },
            { upsert: true, new: true }
        );
        await logAudit({ req, action: "admin.ai_routing_updated", resourceType: "ai_routing_policy", resourceId: "default", metadata: allow });
        res.json({ success: true, policy });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// GET Request Traces & Agent Workflow Runs
router.get("/traces", async (req, res) => {
    try {
        const limit = Math.min(200, Number(req.query.limit) || 50);
        const filter = {};
        if (req.query.providerId) filter.selectedProviderId = String(req.query.providerId);
        if (req.query.status) filter.status = String(req.query.status);
        const traces = await AiRequestTrace.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
        res.json({ success: true, traces });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/agent-runs", async (_req, res) => {
    try {
        const runs = await AiAgentRun.find({}).sort({ createdAt: -1 }).limit(50).lean();
        res.json({ success: true, runs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
