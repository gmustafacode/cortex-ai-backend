import crypto from "crypto";
import mongoose from "mongoose";
import AiProvider from "../models/aiProvider.model.js";
import AiModel from "../models/aiModel.model.js";
import AiRoutingPolicy from "../models/aiRoutingPolicy.model.js";
import AiRequestTrace from "../models/aiRequestTrace.model.js";
import { PROVIDER_CATALOG_SEED, maskApiKey } from "../config/aiCatalog.config.js";
import { getProviderAdapter, TavilySearchAdapter } from "./aiAdapters.service.js";
import { decrypt, encrypt } from "../utils/encryption.js";
import { reserveAiCredits, commitAiCredits, releaseAiCredits } from "./quota.service.js";

// In-process fallback state when running unit tests without MongoDB
const memoryCircuitState = new Map();
let catalogSeedPromise = null;

function isDbConnected() {
    return mongoose.connection.readyState === 1;
}

export function resolveCredentialsForProvider(providerDoc) {
    const envVar = providerDoc.credentialEnvVar;
    const accEnvVar = providerDoc.compositeAccountEnvVar;
    let apiKey = null;
    let accountId = null;

    if (providerDoc.encryptedApiKey) {
        try {
            apiKey = decrypt(providerDoc.encryptedApiKey);
        } catch { /* fallback to env */ }
    }
    if (!apiKey && envVar && process.env[envVar]) {
        apiKey = String(process.env[envVar]).trim();
    }

    if (providerDoc.encryptedAccountId) {
        try {
            accountId = decrypt(providerDoc.encryptedAccountId);
        } catch { /* fallback to env */ }
    }
    if (!accountId && accEnvVar && process.env[accEnvVar]) {
        accountId = String(process.env[accEnvVar]).trim();
    }
    if (accEnvVar && !accountId && apiKey && apiKey.includes(":")) {
        const idx = apiKey.indexOf(":");
        accountId = apiKey.slice(0, idx).trim();
        apiKey = apiKey.slice(idx + 1).trim();
    }

    return { apiKey, accountId };
}

/**
 * Seeds or syncs provider catalog + default models safely without overwriting
 * existing admin overrides, encrypted keys, or live health telemetry.
 */
export async function ensureAiCatalogSeeded() {
    if (!isDbConnected()) return;
    if (catalogSeedPromise) return catalogSeedPromise;

    catalogSeedPromise = (async () => {
        try {
            for (const spec of PROVIDER_CATALOG_SEED) {
                const envKey = spec.credentialEnvVar ? process.env[spec.credentialEnvVar]?.trim() : "";
                const accKey = spec.compositeAccountEnvVar ? process.env[spec.compositeAccountEnvVar]?.trim() : "";
                const hasEnv = spec.compositeAccountEnvVar ? Boolean(envKey && accKey) : Boolean(envKey);

                await AiProvider.findOneAndUpdate(
                    { providerId: spec.providerId },
                    {
                        $setOnInsert: {
                            providerId: spec.providerId,
                            name: spec.name,
                            description: spec.description,
                            adapterType: spec.adapterType,
                            category: spec.category,
                            endpoint: spec.endpoint,
                            credentialEnvVar: spec.credentialEnvVar || null,
                            compositeAccountEnvVar: spec.compositeAccountEnvVar || null,
                            authHeaderType: spec.authHeaderType || "bearer",
                            sourceOrigin: spec.sourceOrigin || "builtin",
                            enabled: spec.enabled !== undefined ? spec.enabled : true,
                            priority: spec.priority,
                            isFreeTier: spec.isFreeTier,
                            billingMode: spec.billingMode,
                            paidFallbackAuthorized: Boolean(spec.paidFallbackAuthorized),
                            classificationStatus: spec.classificationStatus,
                            capabilities: spec.capabilities,
                            extraHeaders: spec.extraHeaders || {},
                            keyHint: hasEnv ? maskApiKey(envKey) : null,
                            credentialSource: hasEnv ? "env" : "none",
                        },
                    },
                    { upsert: true }
                ).catch(() => {});

                // If provider exists without keyHint yet and env key is set, record masked hint only (never expose key)
                if (hasEnv) {
                    await AiProvider.updateOne(
                        { providerId: spec.providerId, keyHint: null },
                        { $set: { keyHint: maskApiKey(envKey), credentialSource: "env" } }
                    ).catch(() => {});
                }

                for (const m of spec.models || []) {
                    await AiModel.findOneAndUpdate(
                        { providerId: spec.providerId, modelId: m.modelId },
                        {
                            $setOnInsert: {
                                providerId: spec.providerId,
                                modelId: m.modelId,
                                displayName: m.displayName,
                                taskTypes: m.taskTypes || ["chat"],
                                capabilities: { text: true, json: true, streaming: true, ...(m.capabilities || {}) },
                                contextWindow: m.contextWindow || null,
                                maxOutputTokens: m.maxOutputTokens || null,
                                freeTierEligible: m.freeTierEligible !== false,
                                pricing: m.pricing || { verified: false },
                                priority: m.priority || 100,
                                enabled: true,
                                isDefault: Boolean(m.isDefault),
                                availabilityStatus: "available",
                            },
                        },
                        { upsert: true }
                    ).catch(() => {});
                }
            }

            await AiRoutingPolicy.findOneAndUpdate(
                { name: "default" },
                {
                    $setOnInsert: {
                        name: "default",
                        activeStrategy: "free_first",
                        allowPaidFallback: process.env.AI_ALLOW_PAID_FALLBACK === "true",
                        providerPriorityOrder: PROVIDER_CATALOG_SEED.filter((p) => p.category !== "search_rag").map((p) => p.providerId),
                        fallbackOrder: ["groq", "google", "openrouter", "cloudflare", "cohere", "huggingface", "reka", "zhipu", "routeway", "airforce"],
                        maxFallbackAttempts: 5,
                        defaultTimeoutMs: 25000,
                        defaultCooldownMs: 60000,
                        circuitBreakerThreshold: 3,
                    },
                },
                { upsert: true }
            ).catch(() => {});
        } finally {
            catalogSeedPromise = null;
        }
    })();

    return catalogSeedPromise;
}

async function getEffectiveCatalogAndPolicy() {
    if (isDbConnected()) {
        await ensureAiCatalogSeeded();
        const [providers, models, policy] = await Promise.all([
            AiProvider.find({}).select("+encryptedApiKey +encryptedAccountId").sort({ priority: 1 }).lean(),
            AiModel.find({ enabled: true }).sort({ priority: 1 }).lean(),
            AiRoutingPolicy.findOne({ name: "default" }).lean(),
        ]);
        if (providers.length > 0) {
            return { providers, models, policy: policy || { activeStrategy: "free_first", allowPaidFallback: false, maxFallbackAttempts: 5 } };
        }
    }

    // Fallback in-memory catalog (for isolated unit tests or pre-DB startup)
    const providers = PROVIDER_CATALOG_SEED.map((p) => {
        const mem = memoryCircuitState.get(p.providerId) || {};
        return { ...p, ...mem };
    });
    const models = PROVIDER_CATALOG_SEED.flatMap((p) =>
        (p.models || []).map((m) => ({ providerId: p.providerId, enabled: true, ...m }))
    );
    return {
        providers,
        models,
        policy: {
            activeStrategy: "free_first",
            allowPaidFallback: process.env.AI_ALLOW_PAID_FALLBACK === "true",
            providerPriorityOrder: providers.map((p) => p.providerId),
            fallbackOrder: (process.env.AI_PROVIDER_ORDER || "groq,google,openrouter,cloudflare,cohere,huggingface,reka,zhipu").split(","),
            maxFallbackAttempts: 5,
            defaultTimeoutMs: 25000,
            defaultCooldownMs: 60000,
            circuitBreakerThreshold: 3,
        },
    };
}

function isProviderCircuitOpen(providerDoc, now = new Date()) {
    if (providerDoc.circuitState === "open") {
        if (providerDoc.cooldownUntil && new Date(providerDoc.cooldownUntil) > now) {
            return true;
        }
        // Cooldown expired -> allow half-open probe
        return false;
    }
    return false;
}

function selectModelForProvider(providerDoc, modelsForProvider, options = {}) {
    if (options.model && (options.provider === providerDoc.providerId || options.preferredProvider === providerDoc.providerId || options.provider === undefined)) {
        // Explicit user/caller model if belonging to or compatible with provider
        const matched = modelsForProvider.find((m) => m.modelId === options.model);
        if (matched) return matched.modelId;
        if (options.provider === providerDoc.providerId || options.preferredProvider === providerDoc.providerId) {
            return options.model;
        }
    }

    const taskType = options.taskType || "chat";
    const needJson = Boolean(options.json);
    const needTools = Boolean(options.tools);
    const needVision = Boolean(options.vision);

    const eligible = modelsForProvider.filter((m) => {
        if (needJson && m.capabilities?.json === false) return false;
        if (needTools && !m.capabilities?.tools) return false;
        if (needVision && !m.capabilities?.vision) return false;
        return true;
    });

    const pool = eligible.length > 0 ? eligible : modelsForProvider;
    const taskMatched = pool.filter((m) => Array.isArray(m.taskTypes) && m.taskTypes.includes(taskType));
    const ordered = (taskMatched.length > 0 ? taskMatched : pool).sort((a, b) => (a.priority || 100) - (b.priority || 100));
    return ordered[0]?.modelId || (providerDoc.providerId === "groq" ? "llama-3.3-70b-versatile" : providerDoc.providerId === "google" ? "gemini-2.5-flash" : "gpt-4o-mini");
}

function scoreAndOrderProviders(providers, models, policy, options = {}) {
    const strategy = options.strategy || policy?.activeStrategy || "free_first";
    const allowPaid = Boolean(options.allowPaidFallback && (policy?.allowPaidFallback || options.paidFallbackAuthorized));
    const explicitProvider = options.provider || options.preferredProvider;
    const reqCaps = options.requiredCapabilities || [];

    const now = new Date();
    const candidates = providers.filter((p) => {
        if (p.category === "search_rag") return false;
        if (p.enabled === false) return false;
        if (!p.endpoint && p.adapterType !== "gemini" && p.adapterType !== "anthropic") return false;
        const creds = options._credentialResolver ? options._credentialResolver(p) : resolveCredentialsForProvider(p);
        if (!creds?.apiKey) return false;
        if (p.endpoint?.includes("{accountId}") && !creds?.accountId) return false;
        if (!p.isFreeTier && !allowPaid && !p.paidFallbackAuthorized && explicitProvider !== p.providerId) return false;
        if (p.classificationStatus === "unsupported" || p.classificationStatus === "missing_config") return false;
        for (const cap of reqCaps) {
            if (!p.capabilities?.[cap]) return false;
        }
        if (isProviderCircuitOpen(p, now)) return false;
        return true;
    });

    // Respect optional custom provider priority order
    const priorityMap = new Map((policy?.providerPriorityOrder || []).map((id, i) => [id, i]));

    const sorted = [...candidates].sort((a, b) => {
        // Explicit user choice goes first
        if (explicitProvider) {
            if (a.providerId === explicitProvider && b.providerId !== explicitProvider) return -1;
            if (b.providerId === explicitProvider && a.providerId !== explicitProvider) return 1;
        }

        if (strategy === "free_first") {
            if (a.isFreeTier !== b.isFreeTier) return a.isFreeTier ? -1 : 1;
        } else if (strategy === "lowest_latency") {
            const al = a.avgLatencyMs ?? a.lastLatencyMs ?? 1500;
            const bl = b.avgLatencyMs ?? b.lastLatencyMs ?? 1500;
            if (al !== bl) return al - bl;
        } else if (strategy === "highest_reliability") {
            const aRate = (a.stats?.totalRequests || 0) > 0 ? (a.stats.successes / a.stats.totalRequests) : 0.9;
            const bRate = (b.stats?.totalRequests || 0) > 0 ? (b.stats.successes / b.stats.totalRequests) : 0.9;
            if (aRate !== bRate) return bRate - aRate;
        } else if (strategy === "admin_priority" && priorityMap.size > 0) {
            const ai = priorityMap.has(a.providerId) ? priorityMap.get(a.providerId) : 999;
            const bi = priorityMap.has(b.providerId) ? priorityMap.get(b.providerId) : 999;
            if (ai !== bi) return ai - bi;
        }

        // Tie-breaker: admin priority
        return (a.priority || 100) - (b.priority || 100);
    });

    return sorted.map((p) => ({
        provider: p,
        modelId: selectModelForProvider(p, models.filter((m) => m.providerId === p.providerId), options),
    }));
}

async function recordProviderOutcome({ providerId, modelId, ok, latencyMs = 0, tokensIn = 0, tokensOut = 0, err = null, quotaInfo = null, circuitThreshold = 3, defaultCooldownMs = 60000 }) {
    const updateStats = (prev = {}) => {
        const failures = ok ? 0 : (prev.consecutiveFailures || 0) + 1;
        const shouldTrip = !ok && (err?.tripCircuit || failures >= circuitThreshold);
        const cooldown = err?.cooldownMs || defaultCooldownMs;
        return {
            healthStatus: ok
                ? "healthy"
                : err?.code === "INVALID_CREDENTIALS"
                    ? "invalid_credentials"
                    : err?.code === "QUOTA_EXHAUSTED"
                        ? "quota_exhausted"
                        : shouldTrip
                            ? "open_circuit"
                            : "degraded",
            circuitState: ok ? "closed" : shouldTrip ? "open" : (prev.circuitState || "closed"),
            circuitOpenedAt: ok ? null : shouldTrip ? new Date() : prev.circuitOpenedAt,
            cooldownUntil: ok ? null : shouldTrip ? new Date(Date.now() + cooldown) : prev.cooldownUntil,
            consecutiveFailures: failures,
            lastError: ok ? null : err?.message || "Unknown failure",
            lastErrorCode: ok ? null : err?.code || "ERROR",
            lastCheckedAt: new Date(),
            lastLatencyMs: latencyMs,
        };
    };

    if (!isDbConnected()) {
        const prev = memoryCircuitState.get(providerId) || {};
        memoryCircuitState.set(providerId, { ...prev, ...updateStats(prev) });
        return;
    }

    const existing = await AiProvider.findOne({ providerId }).lean().catch(() => null);
    if (!existing) return;
    const nextFields = updateStats(existing);
    const totalReq = (existing.stats?.totalRequests || 0) + 1;
    const prevAvg = existing.avgLatencyMs || latencyMs;
    const nextAvg = ok ? Math.round((prevAvg * 0.7) + (latencyMs * 0.3)) : existing.avgLatencyMs;

    await AiProvider.updateOne(
        { providerId },
        {
            $set: {
                ...nextFields,
                ...(nextAvg ? { avgLatencyMs: nextAvg } : {}),
                ...(quotaInfo ? { quotaInfo } : {}),
            },
            $inc: {
                "stats.totalRequests": 1,
                ...(ok ? { "stats.successes": 1 } : { "stats.failures": 1 }),
                ...(err?.code === "RATE_LIMITED" ? { "stats.rateLimits": 1 } : {}),
                ...(err?.code === "QUOTA_EXHAUSTED" ? { "stats.quotaExhaustions": 1 } : {}),
                "stats.tokensIn": tokensIn || 0,
                "stats.tokensOut": tokensOut || 0,
            },
        }
    ).catch(() => {});

    if (modelId) {
        await AiModel.updateOne(
            { providerId, modelId },
            {
                $set: {
                    lastSyncedAt: new Date(),
                    availabilityStatus: ok ? "available" : "degraded",
                    ...(ok && latencyMs ? { avgLatencyMs: latencyMs } : {}),
                },
            }
        ).catch(() => {});
    }
}

/**
 * Central AI Router with:
 * - Task-aware multi-provider ranking & policy enforcement (free-first default, paid guard)
 * - Automatic failover across eligible providers
 * - Circuit breakers, cooldowns, request deadline, and jittered transient retry
 * - Idempotency protection & full telemetry trace
 * - Customer billing quota strictly separated from provider quota
 */
export async function routeAiRequest({
    messages,
    taskType = "chat",
    agentName = "router",
    strategy = null,
    provider = null,
    preferredProvider = null,
    model = null,
    json = false,
    stream = false,
    onChunk = null,
    tools = null,
    requiredCapabilities = [],
    temperature = 0.7,
    maxTokens = 1000,
    timeoutMs = null,
    deadlineMs = 45000,
    allowPaidFallback = false,
    workspaceOwnerId = null,
    userId = null,
    chargeCustomerCredit = false,
    creditOperation = "basic_caption",
    idempotencyKey = null,
    metadata = {},
    // Dependency-injection hooks for automated testing without touching network:
    _adapterOverride = null,
    _credentialResolver = null,
    _catalogOverride = null,
} = {}) {
    const requestId = `aireq_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const startedAt = Date.now();

    // Idempotent cached trace lookup
    if (idempotencyKey && isDbConnected()) {
        const prev = await AiRequestTrace.findOne({ idempotencyKey, status: "completed" }).lean().catch(() => null);
        if (prev?.metadata?.cachedResponse) {
            return {
                ...prev.metadata.cachedResponse,
                deduplicated: true,
                requestId: prev.requestId,
            };
        }
    }

    // Optional customer billing reservation ONLY when caller requests per-call billing
    let customerReservation = null;
    if (workspaceOwnerId && chargeCustomerCredit) {
        customerReservation = await reserveAiCredits({
            workspaceOwnerId,
            userId,
            operation: creditOperation,
            idempotencyKey: idempotencyKey ? `aicred:${idempotencyKey}` : null,
        });
        if (!customerReservation.allowed) {
            const qErr = new Error(`AI credit quota reached (${customerReservation.window}: ${customerReservation.used}/${customerReservation.limit}).`);
            qErr.status = 402;
            qErr.code = "QUOTA_EXCEEDED";
            throw qErr;
        }
    }

    const { providers, models, policy } = _catalogOverride || await getEffectiveCatalogAndPolicy();
    const ranked = scoreAndOrderProviders(providers, models, policy, {
        strategy,
        provider,
        preferredProvider,
        model,
        taskType,
        json,
        tools: Boolean(tools),
        requiredCapabilities,
        allowPaidFallback,
        _credentialResolver,
    });

    if (ranked.length === 0) {
        if (customerReservation?.ledgerId) await releaseAiCredits(customerReservation.ledgerId, "No eligible AI providers").catch(() => {});
        const err = new Error("No eligible enabled AI providers with valid credentials matched this request.");
        err.status = 503;
        err.code = "AI_PROVIDERS_UNAVAILABLE";
        throw err;
    }

    const maxAttempts = Math.min(ranked.length, Math.max(1, Number(policy?.maxFallbackAttempts || 5)));
    const attempts = [];
    const errors = [];
    let winner = null;

    for (let i = 0; i < ranked.length && attempts.length < maxAttempts; i++) {
        const elapsed = Date.now() - startedAt;
        if (elapsed >= deadlineMs) {
            errors.push("deadline: Request deadline exceeded before all fallbacks completed");
            break;
        }

        const { provider: pDoc, modelId } = ranked[i];
        const creds = _credentialResolver ? _credentialResolver(pDoc) : resolveCredentialsForProvider(pDoc);
        const adapter = _adapterOverride ? _adapterOverride(pDoc) : getProviderAdapter(pDoc.adapterType);
        const callTimeout = Math.min(Number(timeoutMs || pDoc.timeoutMs || policy?.defaultTimeoutMs || 25000), deadlineMs - elapsed);

        try {
            let result;
            if (stream && typeof adapter.streamText === "function") {
                result = await adapter.streamText(
                    pDoc,
                    creds,
                    { model: modelId, messages, temperature, maxTokens, timeoutMs: callTimeout, json },
                    onChunk
                );
            } else if (json && typeof adapter.generateStructuredOutput === "function") {
                result = await adapter.generateStructuredOutput(
                    pDoc,
                    creds,
                    { model: modelId, messages, temperature, maxTokens, timeoutMs: callTimeout, tools }
                );
            } else if (tools && typeof adapter.generateWithTools === "function") {
                result = await adapter.generateWithTools(
                    pDoc,
                    creds,
                    { model: modelId, messages, temperature, maxTokens, timeoutMs: callTimeout, tools }
                );
            } else {
                result = await adapter.generateText(
                    pDoc,
                    creds,
                    { model: modelId, messages, temperature, maxTokens, timeoutMs: callTimeout, json }
                );
            }

            if (!result?.content || !String(result.content).trim()) {
                throw Object.assign(new Error("Empty response from provider"), { code: "INVALID_RESPONSE", retryable: true });
            }

            await recordProviderOutcome({
                providerId: pDoc.providerId,
                modelId: result.modelId || modelId,
                ok: true,
                latencyMs: result.latencyMs || (Date.now() - startedAt),
                tokensIn: result.tokensIn || 0,
                tokensOut: result.tokensOut || 0,
                quotaInfo: result.quotaInfo || null,
                circuitThreshold: policy?.circuitBreakerThreshold || 3,
                defaultCooldownMs: policy?.defaultCooldownMs || 60000,
            });

            attempts.push({
                providerId: pDoc.providerId,
                modelId: result.modelId || modelId,
                status: "success",
                latencyMs: result.latencyMs || 0,
                tokensIn: result.tokensIn || 0,
                tokensOut: result.tokensOut || 0,
            });

            winner = {
                ...result,
                provider: pDoc.providerId,
                providerId: pDoc.providerId,
                modelUsed: result.modelId || modelId,
                requestId,
                fallbackUsed: attempts.length > 1,
                fallbackCount: attempts.length - 1,
                attempts,
                strategyUsed: strategy || policy?.activeStrategy || "free_first",
            };
            break;
        } catch (err) {
            const lat = Date.now() - startedAt;
            attempts.push({
                providerId: pDoc.providerId,
                modelId,
                status: "failed",
                errorCode: err.code || "PROVIDER_ERROR",
                errorMessage: err.message,
                latencyMs: lat,
            });
            errors.push(`${pDoc.providerId}: ${err.message}`);
            await recordProviderOutcome({
                providerId: pDoc.providerId,
                modelId,
                ok: false,
                latencyMs: lat,
                err,
                circuitThreshold: policy?.circuitBreakerThreshold || 3,
                defaultCooldownMs: pDoc.cooldownMs || policy?.defaultCooldownMs || 60000,
            });
            if (isDbConnected() && i > 0) {
                await AiProvider.updateOne({ providerId: pDoc.providerId }, { $inc: { "stats.fallbacksTriggered": 1 } }).catch(() => {});
            }
        }
    }

    if (!winner) {
        if (customerReservation?.ledgerId) {
            await releaseAiCredits(customerReservation.ledgerId, "All eligible AI providers failed").catch(() => {});
        }
        if (isDbConnected()) {
            await AiRequestTrace.create({
                requestId,
                idempotencyKey: idempotencyKey || undefined,
                workspaceOwnerId: workspaceOwnerId ? String(workspaceOwnerId) : null,
                userId: userId ? String(userId) : null,
                taskType,
                agentName,
                strategy: strategy || policy?.activeStrategy || "free_first",
                status: "failed",
                fallbackCount: Math.max(0, attempts.length - 1),
                attempts,
                totalLatencyMs: Date.now() - startedAt,
                errorCode: "AI_PROVIDERS_UNAVAILABLE",
                errorMessage: errors.join(" | ").slice(0, 800),
                metadata,
            }).catch(() => {});
        }
        const failErr = new Error(`All eligible AI providers failed. ${errors.join(" | ")}`);
        failErr.status = 503;
        failErr.code = "AI_PROVIDERS_UNAVAILABLE";
        failErr.attempts = attempts;
        throw failErr;
    }

    if (customerReservation?.ledgerId) {
        await commitAiCredits(customerReservation.ledgerId).catch(() => {});
        winner.customerCreditsCharged = customerReservation.cost || 1;
    }

    if (isDbConnected()) {
        await AiRequestTrace.create({
            requestId,
            idempotencyKey: idempotencyKey || undefined,
            workspaceOwnerId: workspaceOwnerId ? String(workspaceOwnerId) : null,
            userId: userId ? String(userId) : null,
            taskType,
            agentName,
            strategy: winner.strategyUsed,
            selectedProviderId: winner.providerId,
            selectedModelId: winner.modelUsed,
            status: "completed",
            fallbackCount: winner.fallbackCount,
            attempts,
            totalLatencyMs: Date.now() - startedAt,
            tokensIn: winner.tokensIn || 0,
            tokensOut: winner.tokensOut || 0,
            customerCreditsCharged: winner.customerCreditsCharged || 0,
            metadata: idempotencyKey ? { ...metadata, cachedResponse: { content: winner.content, parsed: winner.parsed, providerId: winner.providerId, modelUsed: winner.modelUsed } } : metadata,
        }).catch(() => {});
    }

    return winner;
}

/**
 * Grounded Web Research helper via Tavily Search (explicitly separated from text generation LLMs).
 */
export async function runTavilyResearch(query, { maxResults = 5 } = {}) {
    let providerDoc = isDbConnected() ? await AiProvider.findOne({ providerId: "tavily" }).select("+encryptedApiKey").lean().catch(() => null) : null;
    if (!providerDoc) {
        providerDoc = PROVIDER_CATALOG_SEED.find((p) => p.providerId === "tavily");
    }
    if (!providerDoc || providerDoc.enabled === false) {
        return { enabled: false, results: [], reason: "Tavily research provider disabled." };
    }
    const creds = resolveCredentialsForProvider(providerDoc);
    if (!creds?.apiKey) {
        return { enabled: false, results: [], reason: "TAVILY_API_KEY not configured." };
    }
    const adapter = new TavilySearchAdapter();
    try {
        const res = await adapter.searchWeb(providerDoc, creds, { query, maxResults });
        await recordProviderOutcome({ providerId: "tavily", modelId: "tavily-search-basic", ok: true, latencyMs: res.latencyMs });
        return { enabled: true, ...res };
    } catch (err) {
        await recordProviderOutcome({ providerId: "tavily", modelId: "tavily-search-basic", ok: false, err });
        return { enabled: true, error: err.message, results: [] };
    }
}

export async function runProviderHealthCheck(providerId) {
    await ensureAiCatalogSeeded();
    const provider = await AiProvider.findOne({ providerId }).select("+encryptedApiKey +encryptedAccountId");
    if (!provider) throw Object.assign(new Error(`Provider "${providerId}" not found`), { status: 404 });
    const creds = resolveCredentialsForProvider(provider);
    const adapter = getProviderAdapter(provider.adapterType);
    const res = await adapter.checkHealth(provider, creds);

    provider.lastCheckedAt = new Date();
    provider.lastLatencyMs = res.latencyMs || 0;
    if (res.ok) {
        provider.healthStatus = "healthy";
        provider.circuitState = "closed";
        provider.consecutiveFailures = 0;
        provider.cooldownUntil = null;
        provider.lastError = null;
        provider.lastErrorCode = null;
        if (provider.classificationStatus === "requires_validation") {
            provider.classificationStatus = "ready";
        }
        // Upsert discovered models if returned
        for (const m of (res.models || []).slice(0, 40)) {
            await AiModel.findOneAndUpdate(
                { providerId: provider.providerId, modelId: m.modelId },
                {
                    $setOnInsert: {
                        providerId: provider.providerId,
                        modelId: m.modelId,
                        displayName: m.displayName || m.modelId,
                        contextWindow: m.contextWindow || null,
                        maxOutputTokens: m.maxOutputTokens || null,
                        freeTierEligible: provider.isFreeTier,
                        enabled: true,
                        discoveredFromApi: true,
                    },
                    $set: { availabilityStatus: "available", lastSyncedAt: new Date() },
                },
                { upsert: true }
            ).catch(() => {});
        }
    } else {
        provider.healthStatus = res.code === "INVALID_CREDENTIALS" ? "invalid_credentials" : res.code === "MISSING_CREDENTIAL" ? "unknown" : "degraded";
        provider.lastError = res.message;
        provider.lastErrorCode = res.code;
    }
    await provider.save();
    return res;
}

export async function setProviderEncryptedCredential(providerId, { apiKey = null, accountId = null } = {}) {
    await ensureAiCatalogSeeded();
    const provider = await AiProvider.findOne({ providerId }).select("+encryptedApiKey +encryptedAccountId");
    if (!provider) throw Object.assign(new Error(`Provider "${providerId}" not found`), { status: 404 });

    if (apiKey !== null) {
        if (!String(apiKey).trim()) {
            provider.encryptedApiKey = null;
            provider.keyHint = null;
            provider.credentialSource = provider.credentialEnvVar && process.env[provider.credentialEnvVar] ? "env" : "none";
        } else {
            provider.encryptedApiKey = encrypt(String(apiKey).trim());
            provider.keyHint = maskApiKey(String(apiKey).trim());
            provider.credentialSource = "db_encrypted";
            provider.healthStatus = "unknown";
            provider.circuitState = "closed";
            provider.cooldownUntil = null;
            provider.consecutiveFailures = 0;
        }
    }
    if (accountId !== null && provider.compositeAccountEnvVar) {
        provider.encryptedAccountId = String(accountId).trim() ? encrypt(String(accountId).trim()) : null;
    }
    await provider.save();
    return { providerId: provider.providerId, keyHint: provider.keyHint, credentialSource: provider.credentialSource };
}

export function getConfiguredProviders() {
    return PROVIDER_CATALOG_SEED.map((p) => {
        const keyPresent = Boolean(p.credentialEnvVar && process.env[p.credentialEnvVar]);
        const accPresent = p.compositeAccountEnvVar ? Boolean(process.env[p.compositeAccountEnvVar]) : true;
        return {
            id: p.providerId,
            name: p.name,
            category: p.category,
            adapterType: p.adapterType,
            configured: keyPresent && accPresent,
            isFreeTier: p.isFreeTier,
        };
    });
}

/**
 * Backward-compatible `generateCompletion(messages, options)` powered by central `routeAiRequest`.
 * Note: Callers who ALREADY reserved weighted AI credits pass `alreadyReservedCredit: true`;
 * legacy callers like `inbox.routes.js` pass `{ workspaceOwnerId }` cleanly without double-charging on failure.
 */
export async function generateCompletion(messages, options = {}) {
    const shouldBill = Boolean(options.workspaceOwnerId && !options.alreadyReservedCredit && options.chargeCustomerCredit !== false);
    return routeAiRequest({
        messages,
        taskType: options.taskType || (options.json ? "structured" : "chat"),
        agentName: options.agentName || "legacy_completion",
        strategy: options.strategy || null,
        provider: options.provider || null,
        preferredProvider: options.preferredProvider || null,
        model: options.model || null,
        json: Boolean(options.json),
        stream: Boolean(options.stream),
        onChunk: options.onChunk || null,
        temperature: options.temperature ?? 0.7,
        maxTokens: options.max_tokens ?? options.maxTokens ?? 800,
        timeoutMs: options.timeout ?? options.timeoutMs ?? 25000,
        allowPaidFallback: Boolean(options.allowPaidFallback),
        workspaceOwnerId: options.workspaceOwnerId || null,
        userId: options.userId || null,
        chargeCustomerCredit: shouldBill,
        creditOperation: options.creditOperation || "basic_caption",
        idempotencyKey: options.idempotencyKey || null,
    });
}

export { _testResetMemoryState };
function _testResetMemoryState() {
    memoryCircuitState.clear();
}
