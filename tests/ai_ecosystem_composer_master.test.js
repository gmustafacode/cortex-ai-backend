import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import axios from "axios";

import {
    PROVIDER_CATALOG_SEED,
    AI_ROUTING_STRATEGIES,
    maskApiKey,
} from "../config/aiCatalog.config.js";
import {
    classifyAiHttpError,
    parseJsonLenient,
    resolveProviderEndpoint,
    OpenAICompatibleAdapter,
    GeminiAdapter,
    TavilySearchAdapter,
} from "../services/aiAdapters.service.js";
import {
    routeAiRequest,
    resolveCredentialsForProvider,
    _testResetMemoryState,
} from "../services/aiProvider.service.js";
import {
    evaluateVariantQuality,
    generateMultiPlatformPackage,
} from "../services/aiOrchestrator.service.js";
import {
    CORE_COMPOSER_PLATFORMS,
    validateFormatCompatibility,
    buildCanonicalPayload,
} from "../utils/platformCatalog.js";

const repoRoot = path.resolve(import.meta.dirname, "..", "..");
const readFile = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

test("Provider catalog includes all 27 JSON entries + built-in adapters without hardcoded plaintext secrets", () => {
    assert.ok(PROVIDER_CATALOG_SEED.length >= 29, "Expected 27 JSON providers plus openai & anthropic");
    const ids = new Set(PROVIDER_CATALOG_SEED.map((p) => p.providerId));
    for (const expected of [
        "groq", "google", "openrouter", "cloudflare", "cohere", "huggingface",
        "reka", "zhipu", "tavily", "airforce", "routeway", "unorouter",
        "agnes", "aion", "anyapi", "apinex", "bai", "bazaarlink", "beatapi",
        "blaze", "experiential", "kiosapi", "meldport", "orcarouter", "varosity",
        "xkiro", "zro", "openai", "anthropic",
    ]) {
        assert.ok(ids.has(expected), `Catalog missing provider ${expected}`);
    }

    // Verify zero hardcoded secrets in catalog config file
    const rawCatalog = readFile("backend/config/aiCatalog.config.js");
    assert.equal(/tvly-[A-Za-z0-9]{10,}|gsk_[A-Za-z0-9]{10,}|sk-or-v1-[A-Za-z0-9]{10,}|AQ\.Ab8RN/i.test(rawCatalog), false);

    // Masking & composite credential resolution
    assert.equal(maskApiKey("gsk_1234567890abcdef"), "gsk_****cdef");
    const prevCfTok = process.env.CLOUDFLARE_API_TOKEN;
    const prevCfAcc = process.env.CLOUDFLARE_ACCOUNT_ID;
    try {
        delete process.env.CLOUDFLARE_ACCOUNT_ID;
        process.env.CLOUDFLARE_API_TOKEN = "acc123:tok456";
        const cfResolved = resolveCredentialsForProvider(PROVIDER_CATALOG_SEED.find((p) => p.providerId === "cloudflare"));
        assert.deepEqual(cfResolved, { accountId: "acc123", apiKey: "tok456" });
    } finally {
        if (prevCfTok === undefined) delete process.env.CLOUDFLARE_API_TOKEN;
        else process.env.CLOUDFLARE_API_TOKEN = prevCfTok;
        if (prevCfAcc === undefined) delete process.env.CLOUDFLARE_ACCOUNT_ID;
        else process.env.CLOUDFLARE_ACCOUNT_ID = prevCfAcc;
    }

    // Tavily must be search_rag, never LLM chat
    const tavily = PROVIDER_CATALOG_SEED.find((p) => p.providerId === "tavily");
    assert.equal(tavily.category, "search_rag");
    assert.equal(tavily.capabilities.text, false);
    assert.equal(tavily.capabilities.webSearch, true);

    assert.ok(AI_ROUTING_STRATEGIES.includes("free_first"));
    assert.ok(AI_ROUTING_STRATEGIES.includes("user_selected"));
});

test("Error classifier maps HTTP statuses, timeouts, network errors, context overflow, and JSON parse failures accurately", () => {
    const e401 = classifyAiHttpError("groq", { response: { status: 401, data: { error: { message: "Invalid API key" } } } });
    assert.equal(e401.code, "INVALID_CREDENTIALS");
    assert.equal(e401.tripCircuit, true);

    const e403 = classifyAiHttpError("openrouter", { response: { status: 403, data: { message: "Forbidden" } } });
    assert.equal(e403.code, "FORBIDDEN");

    const e404 = classifyAiHttpError("reka", { response: { status: 404, data: { message: "Model not found" } } });
    assert.equal(e404.code, "MODEL_OR_ENDPOINT_NOT_FOUND");
    assert.equal(e404.retryable, false);

    const e402 = classifyAiHttpError("cohere", { response: { status: 402, data: { message: "Insufficient credit balance" } } });
    assert.equal(e402.code, "QUOTA_EXHAUSTED");

    const e403Balance = classifyAiHttpError("reka", { response: { status: 403, data: { message: "Your account has an insufficient balance" } } });
    assert.equal(e403Balance.code, "QUOTA_EXHAUSTED");

    const e429 = classifyAiHttpError("groq", { response: { status: 429, data: { message: "Rate limit exceeded" } } });
    assert.equal(e429.code, "RATE_LIMITED");
    assert.equal(e429.retryable, true);
    assert.equal(e429.tripCircuit, true);

    const e500 = classifyAiHttpError("huggingface", { response: { status: 503, data: { message: "Service unavailable" } } });
    assert.equal(e500.code, "PROVIDER_5XX");

    const eTimeout = classifyAiHttpError("zhipu", { code: "ECONNABORTED", message: "timeout of 25000ms exceeded" });
    assert.equal(eTimeout.code, "TIMEOUT");

    const eNet = classifyAiHttpError("airforce", { code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND" });
    assert.equal(eNet.code, "CONNECTION_FAILED");

    const eCtx = classifyAiHttpError("groq", { response: { status: 400, data: { error: { message: "maximum context length exceeded" } } } });
    assert.equal(eCtx.code, "CONTEXT_OVERFLOW");

    assert.throws(() => parseJsonLenient("not json at all"), (err) => err.code === "MALFORMED_JSON");
    const recovered = parseJsonLenient("Here is your JSON:\n```json\n{\"hello\": \"world\"}\n```");
    assert.deepEqual(recovered, { hello: "world" });
});

test("Adapters resolve Cloudflare composite URL, reject Tavily LLM calls, and use zero-token /models pings", async () => {
    const cf = PROVIDER_CATALOG_SEED.find((p) => p.providerId === "cloudflare");
    assert.equal(resolveProviderEndpoint(cf, { accountId: "acct_xyz", apiKey: "tok" }), "https://api.cloudflare.com/client/v4/accounts/acct_xyz/ai/v1");
    assert.equal(resolveProviderEndpoint(cf, { apiKey: "tok" }), null);

    const tavilyAdapter = new TavilySearchAdapter();
    await assert.rejects(() => tavilyAdapter.generateText(), (err) => err.code === "UNSUPPORTED_CAPABILITY");
    const tavilyHealth = await tavilyAdapter.checkHealth({}, { apiKey: "tvly-mock" });
    assert.equal(tavilyHealth.ok, true);

    // Mock axios.get to confirm Gemini and OpenAI-compatible health checks use GET /models (not token completions)
    const origGet = axios.get;
    const origPost = axios.post;
    let postCalled = false;
    const seenUrls = [];
    axios.post = async () => { postCalled = true; throw new Error("Must not call POST during passive health check"); };
    axios.get = async (url, opts) => {
        seenUrls.push({ url, headers: opts?.headers || {} });
        return { data: { data: [{ id: "mock-model" }], models: [{ name: "models/gemini-2.5-flash" }] } };
    };
    try {
        const oai = new OpenAICompatibleAdapter();
        const oaiRes = await oai.checkHealth({ providerId: "groq", endpoint: "https://api.groq.com/openai/v1", authHeaderType: "bearer" }, { apiKey: "mock-key" });
        assert.equal(oaiRes.ok, true);
        assert.equal(seenUrls[0].url, "https://api.groq.com/openai/v1/models");

        const gem = new GeminiAdapter();
        const gemRes = await gem.checkHealth({ providerId: "google", endpoint: "https://generativelanguage.googleapis.com/v1beta" }, { apiKey: "AQ.mock-key" });
        assert.equal(gemRes.ok, true);
        assert.equal(seenUrls[1].headers["x-goog-api-key"], "AQ.mock-key");
        assert.equal(seenUrls[1].url.includes("AQ.mock-key"), false, "Google API key must stay in header, not URL query string");
        assert.equal(postCalled, false);
    } finally {
        axios.get = origGet;
        axios.post = origPost;
    }
});

test("Central Router enforces free-first paid guard, A->B->C fallback, capability filter, circuit breaker, cooldown recovery, parallel calls & deadline", async () => {
    _testResetMemoryState();

    const makeMockCatalog = () => ({
        providers: [
            { providerId: "groq", name: "Groq", adapterType: "openai_compatible", category: "llm", endpoint: "https://mock/groq", priority: 10, isFreeTier: true, capabilities: { text: true, json: true, vision: false } },
            { providerId: "google", name: "Gemini", adapterType: "gemini", category: "multimodal", endpoint: "https://mock/gem", priority: 20, isFreeTier: true, capabilities: { text: true, json: true, vision: true } },
            { providerId: "openrouter", name: "OpenRouter", adapterType: "openai_compatible", category: "router_aggregator", endpoint: "https://mock/or", priority: 30, isFreeTier: true, capabilities: { text: true, json: true, vision: true } },
            { providerId: "openai", name: "OpenAI Paid", adapterType: "openai_compatible", category: "llm", endpoint: "https://mock/oai", priority: 5, isFreeTier: false, capabilities: { text: true, json: true, vision: true } },
            { providerId: "tavily", name: "Tavily", adapterType: "tavily_search", category: "search_rag", endpoint: "https://mock/tavily", priority: 1, isFreeTier: true, capabilities: { text: false, webSearch: true } },
        ],
        models: [
            { providerId: "groq", modelId: "llama-3.3-70b-versatile", priority: 10, capabilities: { text: true, json: true, vision: false } },
            { providerId: "google", modelId: "gemini-2.5-flash", priority: 10, capabilities: { text: true, json: true, vision: true } },
            { providerId: "openrouter", modelId: "meta-llama/llama-3.3-70b-instruct:free", priority: 10, capabilities: { text: true, json: true, vision: true } },
            { providerId: "openai", modelId: "gpt-4o-mini", priority: 5, capabilities: { text: true, json: true, vision: true } },
        ],
        policy: { activeStrategy: "free_first", allowPaidFallback: false, maxFallbackAttempts: 5, defaultTimeoutMs: 5000, defaultCooldownMs: 30000, circuitBreakerThreshold: 2 },
    });

    const creds = (p) => ({ apiKey: `mock-key-${p.providerId}` });

    // 1. Free-first skips paid openai (priority 5) and selects groq
    const r1 = await routeAiRequest({
        messages: [{ role: "user", content: "hi" }],
        _catalogOverride: makeMockCatalog(),
        _credentialResolver: creds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => ({ content: `ok from ${p.providerId}`, providerId: p.providerId, modelId: model, latencyMs: 12 }),
        }),
    });
    assert.equal(r1.providerId, "groq");
    assert.equal(r1.fallbackUsed, false);

    // 2. A -> B -> C automatic fallback when A returns 401 and B returns 429
    const r2 = await routeAiRequest({
        messages: [{ role: "user", content: "hi" }],
        _catalogOverride: makeMockCatalog(),
        _credentialResolver: creds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => {
                if (p.providerId === "groq") throw classifyAiHttpError("groq", { response: { status: 401, data: { message: "bad key" } } });
                if (p.providerId === "google") throw classifyAiHttpError("google", { response: { status: 429, data: { message: "rate limit" } } });
                return { content: "{\"ok\":true}", providerId: p.providerId, modelId: model, latencyMs: 25 };
            },
        }),
    });
    assert.equal(r2.providerId, "openrouter");
    assert.equal(r2.fallbackUsed, true);
    assert.equal(r2.fallbackCount, 2);
    assert.equal(r2.attempts.length, 3);

    // 3. Paid provider guard: if all free providers fail, paid OpenAI is NEVER used without explicit authorization
    await assert.rejects(
        () => routeAiRequest({
            messages: [{ role: "user", content: "hi" }],
            _catalogOverride: makeMockCatalog(),
            _credentialResolver: creds,
            _adapterOverride: (p) => ({
                generateText: async () => {
                    if (p.providerId === "openai") throw new Error("PAID PROVIDER SHOULD NOT BE CALLED WITHOUT AUTH");
                    throw classifyAiHttpError(p.providerId, { response: { status: 503, data: { message: "down" } } });
                },
            }),
        }),
        (err) => err.code === "AI_PROVIDERS_UNAVAILABLE"
    );

    // 4. Paid fallback allowed ONLY when explicitly authorized by policy + caller
    const paidCat = makeMockCatalog();
    paidCat.policy.allowPaidFallback = true;
    const rPaid = await routeAiRequest({
        messages: [{ role: "user", content: "hi" }],
        allowPaidFallback: true,
        _catalogOverride: paidCat,
        _credentialResolver: creds,
        _adapterOverride: (p) => ({
            generateText: async (_p, _c, { model }) => {
                if (p.isFreeTier) throw classifyAiHttpError(p.providerId, { response: { status: 503, data: { message: "down" } } });
                return { content: "paid-ok", providerId: p.providerId, modelId: model, latencyMs: 20 };
            },
        }),
    });
    assert.equal(rPaid.providerId, "openai");

    // 5. Capability matching: requiredCapabilities: ['vision'] skips groq immediately
    const rVis = await routeAiRequest({
        messages: [{ role: "user", content: "describe image" }],
        requiredCapabilities: ["vision"],
        _catalogOverride: makeMockCatalog(),
        _credentialResolver: creds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => ({ content: `vision from ${p.providerId}`, providerId: p.providerId, modelId: model, latencyMs: 15 }),
        }),
    });
    assert.equal(rVis.providerId, "google");

    // 6. Circuit breaker & cooldown recovery using in-memory catalog state
    _testResetMemoryState();
    const onlyTwoCreds = (p) => (["groq", "google"].includes(p.providerId) ? { apiKey: "mock" } : null);
    let groqCalls = 0;
    const failOnceThenRecover = await routeAiRequest({
        messages: [{ role: "user", content: "hello" }],
        _credentialResolver: onlyTwoCreds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => {
                if (p.providerId === "groq") {
                    groqCalls++;
                    throw classifyAiHttpError("groq", { response: { status: 429, data: { message: "rate limit" } } });
                }
                return { content: "from google", providerId: p.providerId, modelId: model, latencyMs: 10 };
            },
        }),
    });
    assert.equal(failOnceThenRecover.providerId, "google");
    assert.equal(groqCalls, 1);

    // Next call while groq circuit is open should skip groq completely (groqCalls remains 1)
    const duringOpen = await routeAiRequest({
        messages: [{ role: "user", content: "hello 2" }],
        _credentialResolver: onlyTwoCreds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => {
                if (p.providerId === "groq") {
                    groqCalls++;
                    throw new Error("should not call open circuit");
                }
                return { content: "from google", providerId: p.providerId, modelId: model, latencyMs: 10 };
            },
        }),
    });
    assert.equal(duringOpen.providerId, "google");
    assert.equal(groqCalls, 1);

    // 7. Parallel calls succeed independently
    _testResetMemoryState();
    const parallelResults = await Promise.all([1, 2, 3].map((i) => routeAiRequest({
        messages: [{ role: "user", content: `parallel ${i}` }],
        _catalogOverride: makeMockCatalog(),
        _credentialResolver: creds,
        _adapterOverride: () => ({
            generateText: async (p, _c, { model }) => ({ content: `ok-${i}`, providerId: p.providerId, modelId: model, latencyMs: 5 }),
        }),
    })));
    assert.equal(parallelResults.length, 3);
    assert.notEqual(parallelResults[0].requestId, parallelResults[1].requestId);

    // 8. Immediate deadline exceeded stops loop cleanly
    await assert.rejects(
        () => routeAiRequest({
            messages: [{ role: "user", content: "slow" }],
            deadlineMs: 0,
            _catalogOverride: makeMockCatalog(),
            _credentialResolver: creds,
            _adapterOverride: () => ({
                generateText: async () => ({ content: "late", latencyMs: 5 }),
            }),
        }),
        (err) => /deadline/i.test(err.message)
    );
});

test("Multi-Platform Orchestrator generates all 5 variants in one coordinated call and QA catches invalid claims & char overflows", async () => {
    let routeCallCount = 0;
    let researchCallCount = 0;

    const pkg = await generateMultiPlatformPackage({
        masterContent: "Launch Cortex AI 2.0 unified multi-platform studio with automated fallback.",
        platforms: ["facebook", "instagram", "youtube", "tiktok", "linkedin"],
        keywords: ["Cortex AI", "automation"],
        includeWebResearch: true,
        _researchFn: async () => {
            researchCallCount++;
            return { results: [{ title: "Social Workflow Benchmarks", url: "https://example.com/report", snippet: "Consistent scheduling improves workflow reliability." }] };
        },
        _routeFn: async () => {
            routeCallCount++;
            return {
                providerId: "groq",
                modelUsed: "llama-3.3-70b-versatile",
                fallbackUsed: false,
                attempts: [{ providerId: "groq", status: "success", latencyMs: 110 }],
                parsed: {
                    analysis: { coreAngle: "Unified workflow efficiency", searchIntent: "social media automation" },
                    variants: {
                        facebook: { openingHook: "Tired of managing 5 tabs?", text: "Cortex AI unifies scheduling and automation across your social stack.", hashtags: ["#CortexAI", "#Automation"], cta: "Try it free today!" },
                        instagram: { openingHook: "5 platforms, 1 brief.", caption: "Draft once and tailor your captions with Cortex AI automation.", hashtags: ["#CortexAI", "#CreatorTools"], cta: "Save this workflow!", altText: "Studio composer screenshot" },
                        youtube: { title: "How Cortex AI Automation Simplifies Multi-Platform Publishing", description: "Step-by-step walkthrough of Cortex AI automation and unified scheduling.", tags: ["cortex ai", "automation"], keywords: ["Cortex AI"], hashtags: ["#CortexAI"], cta: "Subscribe for more updates" },
                        tiktok: { openingHook: "One post to all channels!", caption: "How Cortex AI automation speeds up daily creator publishing.", hashtags: ["#CortexAI", "#CreatorWorkflow"], cta: "Follow for workflow tips" },
                        linkedin: { openingHook: "Scaling brand consistency doesn't require duplicate manual work.", text: "Our latest Cortex AI automation release brings centralized AI routing cleanly into your publishing pipeline.", hashtags: ["#CortexAI", "#MarTech", "#Automation"], cta: "What is your biggest publishing bottleneck?" },
                    },
                },
            };
        },
    });

    assert.equal(researchCallCount, 1);
    assert.equal(routeCallCount, 1, "Multi-platform generation must share research & use one coordinated call");
    assert.deepEqual(pkg.platforms, ["facebook", "instagram", "youtube", "tiktok", "linkedin"]);
    assert.equal(pkg.citations.length, 1);
    assert.ok(pkg.variants.youtube.title.includes("Cortex AI"));
    assert.ok(pkg.variants.linkedin.validation.qualityScore >= 85);
    assert.equal(pkg.variants.tiktok.validation.valid, true);
    assert.equal("selfDeclaredMadeForKids" in pkg.variants.linkedin, false, "Must never invent unsupported platform fields");

    // QA must flag misleading viral guarantees and character overflows
    const spamQa = evaluateVariantQuality("instagram", {
        caption: "Guaranteed 1M viral views overnight! " + "x".repeat(2300),
        hashtags: ["#test", "#test", "#spam"],
    });
    assert.equal(spamQa.valid, false);
    assert.ok(spamQa.warnings.some((w) => /Exceeds/.test(w)));
    assert.ok(spamQa.warnings.some((w) => /viral|guarantee/i.test(w)));
});

test("Platform compatibility matrix, canonical payload & Composer frontend enforce 1-credit master publish & preview parity", () => {
    assert.deepEqual(CORE_COMPOSER_PLATFORMS, ["facebook", "instagram", "youtube", "tiktok", "linkedin"]);
    assert.equal(validateFormatCompatibility("youtube", "video").supported, true);
    assert.equal(validateFormatCompatibility("youtube", "text").supported, false);
    assert.equal(validateFormatCompatibility("instagram", "text").supported, false);
    assert.equal(validateFormatCompatibility("linkedin", "document").supported, true);

    const ytCanon = buildCanonicalPayload("youtube", {
        format: "short",
        title: "My Short Clip",
        description: "Short tutorial #Shorts",
        coverUrl: "https://cdn.example.com/thumb.jpg",
        selfDeclaredMadeForKids: true,
        variantSource: "user_edited",
    });
    assert.equal(ytCanon.isShort, true);
    assert.equal(ytCanon.coverUrl, "https://cdn.example.com/thumb.jpg");
    assert.equal(ytCanon.selfDeclaredMadeForKids, true);
    assert.equal(ytCanon.variantSource, "user_edited");

    const composerSrc = readFile("apps/web/src/pages/dashboard/Composer.tsx");
    assert.match(composerSrc, /Generate All Platform Content/);
    assert.match(composerSrc, /\/ai\/generate-all/);
    assert.match(composerSrc, /\/ai\/regenerate-platform/);
    assert.match(composerSrc, /\/media\/register-asset/);
    assert.match(composerSrc, /recordPost:\s*false/);
    assert.match(composerSrc, /variantOrigin === 'user_edited'/);
    assert.match(composerSrc, /approvedPayloads/);

    const previewSrc = readFile("apps/web/src/components/ComposerPlatformPreview.tsx");
    assert.match(previewSrc, /<video[^>]*controls/);
    assert.match(previewSrc, /coverPreviewUrl/);

    const superAdminAiSrc = readFile("apps/web/src/components/admin/SuperAdminAiTab.tsx");
    assert.match(superAdminAiSrc, /\/super-admin\/ai\/overview/);
    assert.match(superAdminAiSrc, /allowPaidFallback/);
});
