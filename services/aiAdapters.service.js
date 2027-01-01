import axios from "axios";

/**
 * Normalizes provider HTTP / network errors into canonical classification codes
 * so circuit breakers, cooldowns, and fallback logic never retry permanently fatal failures.
 */
export function classifyAiHttpError(providerId, err) {
    const status = err?.response?.status || err?.status || null;
    const rawMsg =
        err?.response?.data?.error?.message ||
        err?.response?.data?.message ||
        err?.message ||
        "Unknown AI provider error";
    const lower = String(rawMsg).toLowerCase();

    let code = err?.code || "UNKNOWN_ERROR";
    let retryable = false;
    let tripCircuit = false;
    let cooldownMs = 60_000;

    if (status === 401 || /invalid api key|unauthorized|incorrect api key|authentication/i.test(lower)) {
        code = "INVALID_CREDENTIALS";
        tripCircuit = true;
        cooldownMs = 15 * 60_000;
    } else if (status === 402 || /insufficient.*balance|quota exceeded|credit.*exhausted|billing/i.test(lower)) {
        code = "QUOTA_EXHAUSTED";
        tripCircuit = true;
        cooldownMs = 10 * 60_000;
    } else if (status === 403 || /forbidden|permission denied/i.test(lower)) {
        code = "FORBIDDEN";
        tripCircuit = true;
        cooldownMs = 15 * 60_000;
    } else if (status === 404 || /model.*not found|does not exist|no such model/i.test(lower)) {
        code = "MODEL_OR_ENDPOINT_NOT_FOUND";
        retryable = false;
    } else if (status === 429 || /rate limit|too many requests/i.test(lower)) {
        code = "RATE_LIMITED";
        retryable = true;
        tripCircuit = true;
        cooldownMs = 90_000;
    } else if (/context length|maximum context|too many tokens|token limit/i.test(lower)) {
        code = "CONTEXT_OVERFLOW";
        retryable = false;
    } else if (status >= 500 && status < 600) {
        code = "PROVIDER_5XX";
        retryable = true;
        tripCircuit = true;
        cooldownMs = 60_000;
    } else if (err?.code === "ECONNABORTED" || /timeout/i.test(lower)) {
        code = "TIMEOUT";
        retryable = true;
        tripCircuit = true;
        cooldownMs = 45_000;
    } else if (["ENOTFOUND", "ECONNREFUSED", "ECONNRESET", "EAI_AGAIN", "ERR_NETWORK"].includes(err?.code)) {
        code = "CONNECTION_FAILED";
        retryable = true;
        tripCircuit = true;
        cooldownMs = 120_000;
    } else if (err?.code === "UNSUPPORTED_CAPABILITY") {
        code = "UNSUPPORTED_CAPABILITY";
        retryable = false;
    } else if (err?.code === "MALFORMED_JSON") {
        code = "MALFORMED_JSON";
        retryable = true;
    }

    const wrapped = new Error(`[${providerId}] ${rawMsg}`);
    wrapped.providerId = providerId;
    wrapped.status = status || 502;
    wrapped.code = code;
    wrapped.retryable = retryable;
    wrapped.tripCircuit = tripCircuit;
    wrapped.cooldownMs = cooldownMs;
    wrapped.originalError = err;
    return wrapped;
}

export function extractQuotaFromHeaders(headers = {}) {
    const getNum = (k) => {
        const v = headers[k] ?? headers[k?.toLowerCase()];
        if (v === undefined || v === null || v === "") return null;
        const n = Number(v);
        return Number.isFinite(n) ? n : null;
    };
    const remReq = getNum("x-ratelimit-remaining-requests");
    const remTok = getNum("x-ratelimit-remaining-tokens");
    const resetSec = headers["retry-after"] || headers["x-ratelimit-reset-requests"];
    let resetAt = null;
    if (resetSec) {
        const num = Number(String(resetSec).replace(/[^0-9.]/g, ""));
        if (Number.isFinite(num) && num > 0) {
            resetAt = new Date(Date.now() + num * 1000);
        }
    }
    if (remReq === null && remTok === null && !resetAt) return null;
    return {
        remainingRequests: remReq,
        remainingTokens: remTok,
        resetAt,
        note: "Observed from provider response headers",
    };
}

/**
 * Resolves effective endpoint template (e.g. Cloudflare `{accountId}` substitution).
 */
export function resolveProviderEndpoint(provider, credentials = {}) {
    const raw = String(provider?.endpoint || "").trim();
    if (!raw) return null;
    if (raw.includes("{accountId}")) {
        const acc = credentials.accountId || "";
        if (!acc) return null;
        return raw.replace("{accountId}", encodeURIComponent(acc));
    }
    return raw.replace(/\/+$/, "");
}

/**
 * Recovers JSON objects from LLM text wrapped in prose or markdown code fences.
 */
export function parseJsonLenient(text) {
    const raw = String(text || "").trim();
    if (!raw) throw Object.assign(new Error("Empty JSON output"), { code: "MALFORMED_JSON" });
    const stripped = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
        return JSON.parse(stripped);
    } catch {
        const firstBrace = stripped.indexOf("{");
        const lastBrace = stripped.lastIndexOf("}");
        if (firstBrace !== -1 && lastBrace > firstBrace) {
            return JSON.parse(stripped.slice(firstBrace, lastBrace + 1));
        }
        const firstArr = stripped.indexOf("[");
        const lastArr = stripped.lastIndexOf("]");
        if (firstArr !== -1 && lastArr > firstArr) {
            return JSON.parse(stripped.slice(firstArr, lastArr + 1));
        }
        throw Object.assign(new Error("Response is not valid JSON"), { code: "MALFORMED_JSON" });
    }
}

function buildAuthHeaders(provider, credentials) {
    const headers = { "Content-Type": "application/json", ...(provider.extraHeaders || {}) };
    if (provider.authHeaderType === "x_api_key") {
        headers["x-api-key"] = credentials.apiKey;
    } else if (provider.authHeaderType === "google_key") {
        headers["x-goog-api-key"] = credentials.apiKey;
    } else if (provider.authHeaderType === "bearer" || provider.authHeaderType === "composite_bearer") {
        headers.Authorization = `Bearer ${credentials.apiKey}`;
    }
    return headers;
}

/**
 * Base OpenAI-Compatible Adapter (Groq, OpenRouter, Cloudflare, HF Router, Reka, Zhipu, Airforce, etc.)
 */
export class OpenAICompatibleAdapter {
    async generateText(provider, credentials, { model, messages, temperature = 0.7, maxTokens = 1000, timeoutMs = 25000, json = false, tools = null }) {
        const baseUrl = resolveProviderEndpoint(provider, credentials);
        if (!baseUrl) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("Provider endpoint or account ID missing"), { status: 400 }));
        }
        if (!credentials?.apiKey) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("API credential missing"), { status: 401 }));
        }
        const body = {
            model,
            messages,
            temperature,
            max_tokens: maxTokens,
        };
        if (json && provider.capabilities?.json !== false) {
            body.response_format = { type: "json_object" };
        }
        if (Array.isArray(tools) && tools.length > 0 && provider.capabilities?.tools) {
            body.tools = tools;
        }

        const start = Date.now();
        try {
            const res = await axios.post(`${baseUrl}/chat/completions`, body, {
                headers: buildAuthHeaders(provider, credentials),
                timeout: timeoutMs,
            });
            const choice = res.data?.choices?.[0];
            const content = choice?.message?.content;
            if (!content && !choice?.message?.tool_calls) {
                throw Object.assign(new Error("Empty completion returned"), { code: "INVALID_RESPONSE" });
            }
            const usage = res.data?.usage || {};
            return {
                content: String(content || "").trim(),
                toolCalls: choice?.message?.tool_calls || null,
                providerId: provider.providerId,
                modelId: res.data?.model || model,
                latencyMs: Date.now() - start,
                tokensIn: usage.prompt_tokens || 0,
                tokensOut: usage.completion_tokens || 0,
                quotaInfo: extractQuotaFromHeaders(res.headers),
            };
        } catch (err) {
            // If `response_format` rejected with 400 on a provider that lacks strict json_object support, retry once cleanly without response_format
            if (json && err?.response?.status === 400 && /response_format|json_object/i.test(JSON.stringify(err.response?.data || ""))) {
                delete body.response_format;
                const retryRes = await axios.post(`${baseUrl}/chat/completions`, body, {
                    headers: buildAuthHeaders(provider, credentials),
                    timeout: timeoutMs,
                }).catch((e2) => {
                    throw classifyAiHttpError(provider.providerId, e2);
                });
                const usage = retryRes.data?.usage || {};
                return {
                    content: String(retryRes.data?.choices?.[0]?.message?.content || "").trim(),
                    toolCalls: null,
                    providerId: provider.providerId,
                    modelId: retryRes.data?.model || model,
                    latencyMs: Date.now() - start,
                    tokensIn: usage.prompt_tokens || 0,
                    tokensOut: usage.completion_tokens || 0,
                    quotaInfo: extractQuotaFromHeaders(retryRes.headers),
                };
            }
            throw classifyAiHttpError(provider.providerId, err);
        }
    }

    async generateStructuredOutput(provider, credentials, params) {
        const res = await this.generateText(provider, credentials, { ...params, json: true });
        try {
            const parsed = parseJsonLenient(res.content);
            return { ...res, parsed };
        } catch (e) {
            throw classifyAiHttpError(provider.providerId, e);
        }
    }

    async streamText(provider, credentials, params, onChunk) {
        const baseUrl = resolveProviderEndpoint(provider, credentials);
        if (!baseUrl || !credentials?.apiKey) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("Missing endpoint or credential"), { status: 400 }));
        }
        if (!provider.capabilities?.streaming) {
            const res = await this.generateText(provider, credentials, params);
            if (onChunk) onChunk(res.content);
            return res;
        }
        const start = Date.now();
        try {
            const res = await axios.post(
                `${baseUrl}/chat/completions`,
                {
                    model: params.model,
                    messages: params.messages,
                    temperature: params.temperature ?? 0.7,
                    max_tokens: params.maxTokens ?? 1000,
                    stream: true,
                },
                {
                    headers: buildAuthHeaders(provider, credentials),
                    timeout: params.timeoutMs || 35000,
                    responseType: "stream",
                }
            );
            let full = "";
            await new Promise((resolve, reject) => {
                res.data.on("data", (buf) => {
                    const lines = buf.toString("utf8").split(/\r?\n/);
                    for (const line of lines) {
                        const clean = line.replace(/^data:\s*/, "").trim();
                        if (!clean || clean === "[DONE]") continue;
                        try {
                            const chunk = JSON.parse(clean);
                            const delta = chunk?.choices?.[0]?.delta?.content || "";
                            if (delta) {
                                full += delta;
                                if (onChunk) onChunk(delta);
                            }
                        } catch { /* ignore partial SSE framing */ }
                    }
                });
                res.data.on("end", resolve);
                res.data.on("error", reject);
            });
            return {
                content: full.trim(),
                providerId: provider.providerId,
                modelId: params.model,
                latencyMs: Date.now() - start,
                tokensIn: 0,
                tokensOut: 0,
            };
        } catch (err) {
            throw classifyAiHttpError(provider.providerId, err);
        }
    }

    async generateWithTools(provider, credentials, params) {
        if (!provider.capabilities?.tools) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("Tool calling unsupported by provider"), { code: "UNSUPPORTED_CAPABILITY", status: 400 }));
        }
        return this.generateText(provider, credentials, params);
    }

    async generateEmbeddings(provider, credentials, { model, input, timeoutMs = 20000 }) {
        if (!provider.capabilities?.embeddings) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("Embeddings unsupported by provider"), { code: "UNSUPPORTED_CAPABILITY", status: 400 }));
        }
        const baseUrl = resolveProviderEndpoint(provider, credentials);
        try {
            const res = await axios.post(
                `${baseUrl}/embeddings`,
                { model, input },
                { headers: buildAuthHeaders(provider, credentials), timeout: timeoutMs }
            );
            return { embeddings: res.data?.data || [], providerId: provider.providerId, modelId: model };
        } catch (err) {
            throw classifyAiHttpError(provider.providerId, err);
        }
    }

    async getModels(provider, credentials, { timeoutMs = 12000 } = {}) {
        const baseUrl = resolveProviderEndpoint(provider, credentials);
        if (!baseUrl || !credentials?.apiKey) return [];
        if (provider.providerId === "cloudflare" && credentials.accountId) {
            const cfUrl = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(credentials.accountId)}/ai/models/search?per_page=30`;
            const cfRes = await axios.get(cfUrl, {
                headers: buildAuthHeaders(provider, credentials),
                timeout: timeoutMs,
            }).catch((e) => {
                throw classifyAiHttpError(provider.providerId, e);
            });
            const list = cfRes.data?.result || [];
            return Array.isArray(list)
                ? list.map((m) => ({
                      modelId: String(m.name || m.id || "").trim(),
                      displayName: m.name || m.id,
                      contextWindow: null,
                      discoveredFromApi: true,
                  })).filter((m) => m.modelId)
                : [];
        }
        const res = await axios.get(`${baseUrl}/models`, {
            headers: buildAuthHeaders(provider, credentials),
            timeout: timeoutMs,
        }).catch((e) => {
            throw classifyAiHttpError(provider.providerId, e);
        });
        const list = res.data?.data || res.data?.models || [];
        return Array.isArray(list)
            ? list.map((m) => ({
                  modelId: String(m.id || m.name || "").trim(),
                  displayName: m.name || m.id,
                  contextWindow: m.context_length || m.context_window || null,
                  discoveredFromApi: true,
              })).filter((m) => m.modelId)
            : [];
    }

    async checkHealth(provider, credentials) {
        const baseUrl = resolveProviderEndpoint(provider, credentials);
        if (!baseUrl) {
            return { ok: false, code: "MISSING_ENDPOINT", message: "Provider endpoint is not configured." };
        }
        if (!credentials?.apiKey) {
            return { ok: false, code: "MISSING_CREDENTIAL", message: "Provider API credential is not configured." };
        }
        const start = Date.now();
        try {
            // Zero-token-cost metadata probe via /models
            const models = await this.getModels(provider, credentials, { timeoutMs: 10000 });
            return {
                ok: true,
                latencyMs: Date.now() - start,
                discoveredModelsCount: models.length,
                models,
                message: `Healthy (${models.length} models listed via /models without consuming generation quota).`,
            };
        } catch (err) {
            return {
                ok: false,
                code: err.code || "HEALTH_CHECK_FAILED",
                latencyMs: Date.now() - start,
                message: err.message,
            };
        }
    }
}

/**
 * Google Gemini Adapter supporting native `AQ.` and `AIza` keys via `generativelanguage.googleapis.com`.
 */
export class GeminiAdapter {
    async generateText(provider, credentials, { model = "gemini-2.5-flash", messages, temperature = 0.7, maxTokens = 1000, timeoutMs = 25000, json = false }) {
        if (!credentials?.apiKey) {
            throw classifyAiHttpError("google", Object.assign(new Error("Google Gemini key missing"), { status: 401 }));
        }
        const baseUrl = resolveProviderEndpoint(provider, credentials) || "https://generativelanguage.googleapis.com/v1beta";
        const systemParts = messages.filter((m) => m.role === "system").map((m) => ({ text: m.content }));
        const contents = messages
            .filter((m) => m.role !== "system")
            .map((m) => ({
                role: m.role === "assistant" ? "model" : "user",
                parts: Array.isArray(m.parts) ? m.parts : [{ text: String(m.content || "") }],
            }));

        const start = Date.now();
        try {
            const res = await axios.post(
                `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
                {
                    ...(systemParts.length ? { systemInstruction: { parts: systemParts } } : {}),
                    contents: contents.length ? contents : [{ role: "user", parts: [{ text: "" }] }],
                    generationConfig: {
                        temperature,
                        maxOutputTokens: maxTokens,
                        ...(json ? { responseMimeType: "application/json" } : {}),
                    },
                },
                {
                    headers: {
                        "Content-Type": "application/json",
                        "x-goog-api-key": credentials.apiKey,
                    },
                    timeout: timeoutMs,
                }
            );
            const text = res.data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
            if (!text.trim()) throw Object.assign(new Error("Gemini returned empty response"), { code: "INVALID_RESPONSE" });
            const um = res.data?.usageMetadata || {};
            return {
                content: text.trim(),
                toolCalls: null,
                providerId: provider.providerId,
                modelId: model,
                latencyMs: Date.now() - start,
                tokensIn: um.promptTokenCount || 0,
                tokensOut: um.candidatesTokenCount || 0,
                quotaInfo: extractQuotaFromHeaders(res.headers),
            };
        } catch (err) {
            throw classifyAiHttpError(provider.providerId, err);
        }
    }

    async generateStructuredOutput(provider, credentials, params) {
        const res = await this.generateText(provider, credentials, { ...params, json: true });
        try {
            return { ...res, parsed: parseJsonLenient(res.content) };
        } catch (e) {
            throw classifyAiHttpError(provider.providerId, e);
        }
    }

    async streamText(provider, credentials, params, onChunk) {
        const res = await this.generateText(provider, credentials, params);
        if (onChunk) onChunk(res.content);
        return res;
    }

    async getModels(provider, credentials) {
        if (!credentials?.apiKey) return [];
        const baseUrl = resolveProviderEndpoint(provider, credentials) || "https://generativelanguage.googleapis.com/v1beta";
        const res = await axios.get(`${baseUrl}/models`, {
            headers: { "x-goog-api-key": credentials.apiKey },
            timeout: 10000,
        }).catch((e) => {
            throw classifyAiHttpError(provider.providerId, e);
        });
        const models = res.data?.models || [];
        return models.map((m) => ({
            modelId: String(m.name || "").replace(/^models\//, ""),
            displayName: m.displayName || m.name,
            contextWindow: m.inputTokenLimit || null,
            maxOutputTokens: m.outputTokenLimit || null,
            discoveredFromApi: true,
        })).filter((m) => m.modelId);
    }

    async checkHealth(provider, credentials) {
        if (!credentials?.apiKey) {
            return { ok: false, code: "MISSING_CREDENTIAL", message: "Google AI Studio API key is not configured." };
        }
        const start = Date.now();
        try {
            const models = await this.getModels(provider, credentials);
            return {
                ok: true,
                latencyMs: Date.now() - start,
                discoveredModelsCount: models.length,
                models,
                message: `Healthy (${models.length} Gemini models listed via /v1beta/models).`,
            };
        } catch (err) {
            return { ok: false, code: err.code || "HEALTH_CHECK_FAILED", latencyMs: Date.now() - start, message: err.message };
        }
    }
}

/**
 * Anthropic Messages API Adapter (`/v1/messages`).
 */
export class AnthropicAdapter {
    async generateText(provider, credentials, { model = "claude-3-5-haiku-latest", messages, temperature = 0.7, maxTokens = 1000, timeoutMs = 25000 }) {
        if (!credentials?.apiKey) {
            throw classifyAiHttpError(provider.providerId, Object.assign(new Error("Anthropic API key missing"), { status: 401 }));
        }
        const baseUrl = resolveProviderEndpoint(provider, credentials) || "https://api.anthropic.com/v1";
        const systemMsg = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
        const convo = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: m.content }));
        const start = Date.now();
        try {
            const res = await axios.post(
                `${baseUrl}/messages`,
                {
                    model,
                    max_tokens: maxTokens,
                    temperature,
                    ...(systemMsg ? { system: systemMsg } : {}),
                    messages: convo,
                },
                {
                    headers: {
                        "x-api-key": credentials.apiKey,
                        "anthropic-version": "2023-06-01",
                        "Content-Type": "application/json",
                    },
                    timeout: timeoutMs,
                }
            );
            const text = res.data?.content?.map((b) => b.text || "").join("") || "";
            if (!text.trim()) throw Object.assign(new Error("Anthropic returned empty response"), { code: "INVALID_RESPONSE" });
            return {
                content: text.trim(),
                providerId: provider.providerId,
                modelId: res.data?.model || model,
                latencyMs: Date.now() - start,
                tokensIn: res.data?.usage?.input_tokens || 0,
                tokensOut: res.data?.usage?.output_tokens || 0,
                quotaInfo: extractQuotaFromHeaders(res.headers),
            };
        } catch (err) {
            throw classifyAiHttpError(provider.providerId, err);
        }
    }

    async generateStructuredOutput(provider, credentials, params) {
        const res = await this.generateText(provider, credentials, params);
        try {
            return { ...res, parsed: parseJsonLenient(res.content) };
        } catch (e) {
            throw classifyAiHttpError(provider.providerId, e);
        }
    }

    async checkHealth(provider, credentials) {
        if (!credentials?.apiKey) return { ok: false, code: "MISSING_CREDENTIAL", message: "Anthropic API key not configured." };
        return { ok: true, latencyMs: 0, message: "Credential present; Anthropic does not expose zero-cost token ping beyond credential syntax." };
    }
}

/**
 * Tavily Search API Adapter (Web Research Tool Only — never handles LLM text completion).
 */
export class TavilySearchAdapter {
    async searchWeb(provider, credentials, { query, maxResults = 5, searchDepth = "basic", timeoutMs = 15000 }) {
        if (!credentials?.apiKey) {
            throw classifyAiHttpError("tavily", Object.assign(new Error("TAVILY_API_KEY missing"), { status: 401 }));
        }
        const baseUrl = resolveProviderEndpoint(provider, credentials) || "https://api.tavily.com";
        const start = Date.now();
        try {
            const res = await axios.post(
                `${baseUrl}/search`,
                {
                    api_key: credentials.apiKey,
                    query: String(query || "").slice(0, 400),
                    max_results: maxResults,
                    search_depth: searchDepth,
                    include_answer: true,
                },
                { headers: { "Content-Type": "application/json" }, timeout: timeoutMs }
            );
            return {
                answer: res.data?.answer || null,
                results: (res.data?.results || []).map((r) => ({
                    title: r.title,
                    url: r.url,
                    snippet: r.content,
                })),
                latencyMs: Date.now() - start,
                providerId: "tavily",
            };
        } catch (err) {
            throw classifyAiHttpError("tavily", err);
        }
    }

    async generateText() {
        throw classifyAiHttpError("tavily", Object.assign(new Error("Tavily is a Web Search API and does not support chat text generation"), { code: "UNSUPPORTED_CAPABILITY", status: 400 }));
    }

    async checkHealth(provider, credentials) {
        if (!credentials?.apiKey) return { ok: false, code: "MISSING_CREDENTIAL", message: "TAVILY_API_KEY not configured." };
        return { ok: true, latencyMs: 0, message: "Tavily search key configured (avoids burning search credits on passive ping)." };
    }
}

const ADAPTERS = {
    openai_compatible: new OpenAICompatibleAdapter(),
    cohere_v2: new OpenAICompatibleAdapter(),
    gemini: new GeminiAdapter(),
    anthropic: new AnthropicAdapter(),
    tavily_search: new TavilySearchAdapter(),
    custom: new OpenAICompatibleAdapter(),
};

export function getProviderAdapter(adapterType = "openai_compatible") {
    return ADAPTERS[adapterType] || ADAPTERS.openai_compatible;
}
