import axios from "axios";
import { consumeQuota } from "./quota.service.js";

const DEFAULT_GROQ_MODELS = ["llama-3.3-70b-versatile", "llama-3.1-8b-instant"];

function parseOrder() {
    const raw = process.env.AI_PROVIDER_ORDER || "groq,openai,gemini";
    return raw.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
}

async function callGroq(messages, options = {}) {
    const key = process.env.GROQ_API_KEY;
    if (!key) throw new Error("GROQ_API_KEY not configured");
    const models = process.env.GROQ_MODELS
        ? process.env.GROQ_MODELS.split(",").map((s) => s.trim()).filter(Boolean)
        : DEFAULT_GROQ_MODELS;

    let lastErr;
    for (const model of models) {
        try {
            const body = {
                model,
                messages,
                temperature: options.temperature ?? 0.7,
                max_tokens: options.max_tokens ?? 800,
            };
            if (options.json) body.response_format = { type: "json_object" };
            const res = await axios.post("https://api.groq.com/openai/v1/chat/completions", body, {
                headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
                timeout: options.timeout ?? 25000,
            });
            return {
                content: res.data.choices[0].message.content.trim(),
                provider: "groq",
                modelUsed: model,
            };
        } catch (err) {
            lastErr = err;
        }
    }
    throw lastErr || new Error("All Groq models failed");
}

async function callOpenAI(messages, options = {}) {
    const key = process.env.OPENAI_API_KEY;
    if (!key) throw new Error("OPENAI_API_KEY not configured");
    const model = options.model || process.env.OPENAI_MODEL || "gpt-4o-mini";
    const body = {
        model,
        messages,
        temperature: options.temperature ?? 0.7,
        max_tokens: options.max_tokens ?? 800,
    };
    if (options.json) body.response_format = { type: "json_object" };
    const res = await axios.post("https://api.openai.com/v1/chat/completions", body, {
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        timeout: options.timeout ?? 30000,
    });
    return {
        content: res.data.choices[0].message.content.trim(),
        provider: "openai",
        modelUsed: model,
    };
}

async function callGemini(messages, options = {}) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error("GEMINI_API_KEY not configured");
    const model = options.model || process.env.GEMINI_MODEL || "gemini-1.5-flash";
    const prompt = messages.map((m) => `${m.role.toUpperCase()}: ${m.content}`).join("\n\n");
    const res = await axios.post(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
        {
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
                temperature: options.temperature ?? 0.7,
                maxOutputTokens: options.max_tokens ?? 800,
                ...(options.json ? { responseMimeType: "application/json" } : {}),
            },
        },
        {
            params: { key },
            headers: { "Content-Type": "application/json" },
            timeout: options.timeout ?? 30000,
        }
    );
    const text = res.data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    if (!text) throw new Error("Gemini returned empty response");
    return { content: text.trim(), provider: "gemini", modelUsed: model };
}

const PROVIDERS = { groq: callGroq, openai: callOpenAI, gemini: callGemini };

export function getConfiguredProviders() {
    return [
        { id: "groq", configured: Boolean(process.env.GROQ_API_KEY) },
        { id: "openai", configured: Boolean(process.env.OPENAI_API_KEY) },
        { id: "gemini", configured: Boolean(process.env.GEMINI_API_KEY) },
    ];
}

/**
 * Provider-independent AI completion with configurable fallback order
 * and optional atomic workspace quota enforcement.
 */
export async function generateCompletion(messages, options = {}) {
    if (options.workspaceOwnerId) {
        const quota = await consumeQuota(options.workspaceOwnerId, "ai_calls", 1);
        if (!quota.allowed) {
            const err = new Error(`Monthly AI usage limit reached (${quota.used}/${quota.limit}).`);
            err.status = 402;
            err.code = "QUOTA_EXCEEDED";
            throw err;
        }
    }

    const order = options.provider ? [options.provider, ...parseOrder()] : parseOrder();
    const tried = new Set();
    const errors = [];

    for (const providerId of order) {
        if (tried.has(providerId) || !PROVIDERS[providerId]) continue;
        tried.add(providerId);
        try {
            return await PROVIDERS[providerId](messages, options);
        } catch (err) {
            errors.push(`${providerId}: ${err.response?.data?.error?.message || err.message}`);
        }
    }

    const err = new Error(`No AI provider succeeded. Errors: ${errors.join(" | ")}`);
    err.status = 503;
    err.code = "AI_PROVIDERS_UNAVAILABLE";
    throw err;
}
