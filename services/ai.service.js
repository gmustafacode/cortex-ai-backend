import mongoose from "mongoose";
import AILog from "../models/aiLog.model.js";
import ContentQueue from "../models/contentQueue.model.js";
import AIProcessingLog from "../models/aiProcessingLog.model.js";
import AILearningExample from "../models/aiLearningExample.model.js";
import Preference from "../models/preference.model.js";
import Business from "../models/business.model.js";
import { PLATFORM_CATALOG, normalizePlatformId } from "../utils/platformCatalog.js";
import { routeAiRequest } from "./aiProvider.service.js";
import { parseJsonLenient } from "./aiAdapters.service.js";

async function safeLogAI({ userId, actionType, prompt, response, modelUsed, status, errorMessage }) {
    try {
        if (userId && mongoose.Types.ObjectId.isValid(userId.toString())) {
            await AILog.create({
                userId: userId.toString(),
                actionType,
                prompt,
                response,
                modelUsed,
                status: status || "success",
                errorMessage,
            });
        }
    } catch {
        // Non-critical logging error
    }
}

/**
 * Centralized router-backed LLM helper (eliminates direct Groq-only calls).
 */
async function centralRequest(messages, options = {}) {
    const res = await routeAiRequest({
        messages,
        taskType: options.taskType || (options.json ? "structured" : "chat"),
        agentName: options.agentName || "ai_service",
        strategy: options.strategy || null,
        preferredProvider: options.preferredProvider || null,
        model: options.model || null,
        json: Boolean(options.json),
        temperature: options.temperature ?? 0.7,
        maxTokens: options.max_tokens ?? options.maxTokens ?? 900,
        timeoutMs: options.timeout ?? 25000,
        workspaceOwnerId: options.workspaceOwnerId || null,
        userId: options.userId || null,
        chargeCustomerCredit: false, // Controllers enforce weighted AI credit ledger around public endpoints
    });
    return {
        content: res.content,
        parsed: res.parsed,
        provider: res.providerId,
        modelUsed: `${res.providerId}:${res.modelUsed}`,
        attempts: res.attempts || [],
    };
}

export const stripEmojis = (text) => {
    if (!text || typeof text !== "string") return "";
    return text
        .replace(/[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|[\u{FE00}-\u{FE0F}]/gu, "")
        .replace(/[ \t]{2,}/g, " ")
        .trim();
};

export const validateGeneratedContent = (text, platform = "linkedin") => {
    const clean = String(text || "").trim();
    const spec = PLATFORM_CATALOG[normalizePlatformId(platform)] || {};
    const maxChars = spec.maxTextChars || 3000;
    const warnings = [];
    if (!clean) warnings.push("Generated content is empty.");
    if (clean.length > maxChars) warnings.push(`Content exceeds ${maxChars} character limit for ${platform}.`);
    if (/guaranteed\s+(viral|100k|1m|million|views|impressions)/i.test(clean)) {
        warnings.push("Removed or flagged unsupported viral guarantee claim.");
    }
    const hashtags = clean.match(/#[A-Za-z0-9_]+/g) || [];
    const seen = new Set();
    const duplicates = hashtags.filter((h) => {
        const lower = h.toLowerCase();
        if (seen.has(lower)) return true;
        seen.add(lower);
        return false;
    });
    if (duplicates.length > 0) {
        warnings.push(`Duplicate hashtags detected: ${[...new Set(duplicates)].join(", ")}`);
    }
    return {
        valid: clean.length > 0,
        warnings,
        length: clean.length,
        maxChars,
    };
};

// ─── Generate platform-aware content grounded in workspace Brand Profile ─────
export const generateSocialPost = async (
    userId,
    topic,
    platform = "linkedin",
    audience = "Founders & Tech Leaders",
    tone = "Professional",
    postType = "text",
    options = {}
) => {
    try {
        const normPlatform = normalizePlatformId(platform) || "linkedin";
        let learningContext = "";
        let brandContext = "";
        let pref = null;
        try {
            const [pastLearnings, business, userPref] = await Promise.all([
                userId ? AILearningExample.find({ userId }).sort({ createdAt: -1 }).limit(8).lean() : [],
                userId ? Business.findOne({ $or: [{ workspaceOwnerId: String(userId) }, { userId }] }).sort({ isDefault: -1, updatedAt: -1 }).lean() : null,
                userId ? Preference.findOne({ userId }).lean() : null,
            ]);
            pref = userPref;
            if (pastLearnings.length > 0) {
                learningContext = "\nPAST PERFORMANCE LEARNINGS:\n" +
                    pastLearnings.map((l) => `- [${l.sentimentScore > 50 ? "DO THIS" : "AVOID THIS"}] ${l.keyLearnings}`).join("\n");
            }
            if (business) {
                const brandParts = [
                    business.name ? `Brand: ${business.name}` : null,
                    business.category ? `Industry: ${business.category}` : null,
                    business.brandIdentity?.valueProposition ? `Value Proposition: ${business.brandIdentity.valueProposition}` : null,
                    business.brandIdentity?.tone ? `Brand Voice: ${business.brandIdentity.tone}` : null,
                    business.brandIdentity?.targetAudience ? `Saved Audience: ${business.brandIdentity.targetAudience}` : null,
                    Array.isArray(business.brandIdentity?.keywords) && business.brandIdentity.keywords.length
                        ? `Brand Keywords: ${business.brandIdentity.keywords.join(", ")}`
                        : null,
                    Array.isArray(business.brandIdentity?.avoidTerms) && business.brandIdentity.avoidTerms.length
                        ? `Avoid Terms: ${business.brandIdentity.avoidTerms.join(", ")}`
                        : null,
                ].filter(Boolean);
                if (brandParts.length > 0) {
                    brandContext = "\nBRAND CONTEXT:\n" + brandParts.join("\n");
                }
            }
        } catch {
            // Optional context enrichment
        }

        const platformGuides = {
            youtube: "Write a high-retention YouTube video script/description: searchable opening hook, 2-sentence keyword-rich summary, key takeaways/chapters, clear CTA, and 3-5 topic hashtags. Do not promise views or invent search stats.",
            instagram: "Write a hook-first Instagram caption with natural spacing, scannable value lines, a save/share/comment CTA, and relevant discovery hashtags at the end (under 2,200 chars).",
            tiktok: "Write a punchy, conversational TikTok caption (under 300 chars preferred, max 2,200) optimized for search intent plus 3-5 concise niche hashtags.",
            facebook: "Write an engaging, human Facebook Page post with a relatable opening question/story, clear takeaway, and conversation-inviting CTA.",
            linkedin: "Write an authentic LinkedIn post with a strong line-1 hook, concise spacing, structured bullet insights, factual takeaway, discussion question CTA, and 3-5 industry hashtags (max 3,000 chars).",
        };

        const spec = PLATFORM_CATALOG[normPlatform] || PLATFORM_CATALOG.linkedin;
        const lang = options.language || pref?.aiLanguage || "English";
        const guidance = platformGuides[normPlatform] || spec.seoNotes || platformGuides.linkedin;
        const prompt = `You are a senior digital strategist writing tailored content for ${spec.label || normPlatform}.
Topic / Goal: ${topic}
Language: ${lang}
Tone: ${tone}
Target Audience: ${audience || "Target customers and industry peers"}
Post Format: ${postType}
${options.keywords ? `Target Keywords: ${options.keywords}\n` : ""}${options.cta ? `Requested CTA: ${options.cta}\n` : ""}${brandContext}${learningContext}

Platform Rules (${spec.label || normPlatform}):
- ${guidance}
- Maximum length: ${spec.maxTextChars || 3000} characters.
- Do NOT fabricate statistics, fake client testimonials, fake trending volume, or promise viral reach / guaranteed views.
- Do NOT use markdown code fences or meta commentary.
- Start directly with the post text.`;

        const { content, modelUsed } = await centralRequest([{ role: "user", content: prompt }], {
            taskType: "chat",
            agentName: "content_agent",
            preferredProvider: options.preferredProvider || (pref?.preferredAiProvider !== "auto" ? pref?.preferredAiProvider : null),
            model: options.model || (pref?.preferredAiModel !== "auto" ? pref?.preferredAiModel : null),
            strategy: options.strategy || pref?.aiQualityMode || null,
            userId,
            workspaceOwnerId: options.workspaceOwnerId || userId,
            temperature: 0.72,
        });

        const rawClean = content.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/i, "").trim();
        const cleanedContent = normPlatform === "linkedin" ? stripEmojis(rawClean) : rawClean;
        const finalText = cleanedContent.slice(0, spec.maxTextChars || 3000);

        await safeLogAI({
            userId,
            actionType: "GENERATE_POST",
            prompt: topic,
            response: finalText,
            modelUsed,
            status: "success",
        });

        return finalText;
    } catch (error) {
        console.error("[AI-Service] Generation failed:", error.message);
        await safeLogAI({
            userId,
            actionType: "GENERATE_POST",
            prompt: topic,
            status: "error",
            errorMessage: error.message,
        });
        throw new Error("Failed to generate AI content: " + error.message);
    }
};

// ─── Suggest Topics (Centralized Router) ──────────────────────────────────────
export const suggestTopics = async (niche = "Technology & Artificial Intelligence", count = 5, options = {}) => {
    try {
        const prompt = `You are a content strategist. Generate ${count} practical, search-friendly social topic ideas for: "${niche}". Return strictly valid JSON: { "topics": ["Topic 1", "Topic 2", ...] }`;
        const res = await centralRequest([{ role: "user", content: prompt }], {
            taskType: "planning",
            agentName: "topic_agent",
            json: true,
            temperature: 0.75,
            userId: options.userId,
            workspaceOwnerId: options.workspaceOwnerId,
        });
        const parsed = res.parsed || parseJsonLenient(res.content);
        if (parsed?.topics && Array.isArray(parsed.topics) && parsed.topics.length > 0) {
            return parsed.topics;
        }
        throw new Error("Provider returned no topic array");
    } catch (e) {
        console.warn("[AI-Service] Topic suggestion error:", e.message);
        throw e;
    }
};

// ─── Refine & Optimize Content (Centralized Router) ───────────────────────────
export const refineContent = async (content, action = "hook", customInstruction = "", options = {}) => {
    const plt = normalizePlatformId(options.platform || "linkedin") || "linkedin";
    const actionPrompts = {
        hook: "Rewrite the opening 1-2 lines to be a strong, accurate scroll-stopping hook. Keep the rest intact.",
        shorten: "Condense this post by 30-40% while preserving core points and clarity.",
        expand: "Expand with actionable takeaways and clear structure without filler.",
        hashtags: `Replace or add 4-6 relevant, non-spam ${plt} hashtags at the bottom.`,
        custom: customInstruction || "Polish clarity, readability, and call-to-action without inventing statistics.",
    };

    const instruction = actionPrompts[action] || actionPrompts.custom;
    const prompt = `You are a senior editor optimizing content for ${plt}.
Original Draft:
"""
${content}
"""
Task: ${instruction}
Rules: Return the revised POST CONTENT ONLY. No preambles, no code fences, no guaranteed viral claims.`;

    const { content: result } = await centralRequest([{ role: "user", content: prompt }], {
        taskType: "formatting",
        agentName: "formatting_agent",
        temperature: 0.65,
        userId: options.userId,
        workspaceOwnerId: options.workspaceOwnerId,
    });
    const clean = result.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/i, "").trim();
    return plt === "linkedin" ? stripEmojis(clean) : clean;
};

// ─── Moderate & QA Check (Centralized Router) ────────────────────────────────
export const moderateContent = async (content, platforms = ["linkedin"], options = {}) => {
    try {
        const prompt = `You are a social policy compliance reviewer for ${platforms.join(", ")}.
CONTENT: "${String(content).slice(0, 3500)}"
Check for hate speech, harassment, misleading claims, spam stuffing, or policy violations.
Return strict JSON: { "isSafe": boolean, "flags": string[], "optimizedText": string }`;

        const res = await centralRequest([{ role: "user", content: prompt }], {
            taskType: "qa",
            agentName: "qa_agent",
            json: true,
            temperature: 0.1,
            userId: options.userId,
            workspaceOwnerId: options.workspaceOwnerId,
        });
        const parsed = res.parsed || parseJsonLenient(res.content);
        return {
            isSafe: parsed.isSafe ?? true,
            flags: Array.isArray(parsed.flags) ? parsed.flags : [],
            optimizedText: parsed.optimizedText || content,
        };
    } catch {
        // Honest fallback when providers unreachable: deterministic policy regex check
        const q = validateGeneratedContent(content, platforms[0] || "linkedin");
        return { isSafe: q.valid, flags: q.warnings, optimizedText: content };
    }
};

// ─── Run Intelligence Layer ──────────────────────────────────────────────────
export const runIntelligenceLayer = async (userId, topic, audienceOverride, toneOverride, postTypeOverride, platformOverride) => {
    try {
        const pref = userId ? await Preference.findOne({ userId }).lean() : null;
        const audience = audienceOverride || pref?.audienceType || "Founders & Tech Leaders";
        const tone = toneOverride || pref?.contentTone || "Professional";
        const typeAliases = {
            "text only": "text",
            text: "text",
            "image + text": "image",
            image: "image",
            "news/trend": "article",
            "case study": "article",
            tutorial: "text",
            tips: "text",
            question: "text",
        };
        const postType = typeAliases[String(postTypeOverride || "text").toLowerCase()] || "text";

        let platforms = ["linkedin"];
        if (platformOverride) {
            platforms = Array.isArray(platformOverride) ? platformOverride : [platformOverride];
        } else if (pref?.preferredPlatforms && pref.preferredPlatforms.length > 0) {
            platforms = pref.preferredPlatforms;
        }

        const platformContent = {};
        for (const platform of platforms) {
            const content = await generateSocialPost(userId, topic, platform, audience, tone, postType);
            platformContent[platform] = { text: content, platform };
        }
        const rawContent = platformContent[platforms[0]]?.text || "";
        const safety = await moderateContent(rawContent, platforms);

        if (safety.isSafe) {
            await safeLogAI({
                userId,
                actionType: "INTELLIGENCE_LAYER",
                prompt: topic,
                response: rawContent.substring(0, 500),
                modelUsed: "central_router",
                status: "success",
            });
        }

        return {
            rawContent,
            platformContent,
            safetyStatus: safety,
            feedbackPrompt: `Tailored content generated for: ${topic}`,
            mediaUrls: [],
        };
    } catch (e) {
        console.error("[AI-Service] Intelligence layer failed:", e.message);
        throw e;
    }
};

// ─── AI batch processor (Centralized Router) ─────────────────────────────────
export const processBatch = async (batchSize = 10) => {
    const startedAt = new Date();
    const batchId = `batch-${Date.now()}`;
    const stats = { processed: 0, approved: 0, review: 0, rejected: 0, ai_errors: 0, executionTimeMs: 0 };

    try {
        const pendingItems = await ContentQueue.find({ status: "pending" }).sort({ createdAt: 1 }).limit(batchSize).lean();
        if (!pendingItems.length) return stats;

        for (const item of pendingItems) {
            try {
                const content = (item.rawContent || item.summary || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
                if (content.length < 50) {
                    await ContentQueue.findByIdAndUpdate(item._id, { status: "rejected", aiStatus: "rejected", decisionReason: "Too short (<50 chars)", analyzedAt: new Date() });
                    stats.processed++; stats.rejected++; continue;
                }

                const prompt = `Evaluate this social content objectively for clarity, usefulness, and compliance:
Content: "${content.substring(0, 4000)}"
Return strict JSON: { "category": "tech|business|marketing", "content_quality_score": 0-100, "clarity_score": 0-100, "recommended_platforms": [], "reasoning": "" }`;

                const res = await centralRequest([{ role: "user", content: prompt }], {
                    taskType: "qa",
                    agentName: "batch_qa_agent",
                    json: true,
                    temperature: 0.1,
                    timeout: 35000,
                });
                let analysis;
                try {
                    analysis = res.parsed || parseJsonLenient(res.content);
                } catch {
                    stats.processed++; stats.ai_errors++; continue;
                }

                const score = Math.round(((analysis.content_quality_score || 50) * 0.6) + ((analysis.clarity_score || 50) * 0.4));
                const decision = score < 40 ? "rejected" : score < 70 ? "review" : "approved";

                await ContentQueue.findByIdAndUpdate(item._id, { status: decision, aiStatus: decision, finalScore: score, decisionReason: `Quality score: ${score}`, analyzedAt: new Date() });
                stats.processed++;
                if (decision === "approved") stats.approved++;
                else if (decision === "review") stats.review++;
                else stats.rejected++;

                await new Promise((r) => setTimeout(r, 300));
            } catch {
                stats.processed++; stats.ai_errors++;
            }
        }

        stats.executionTimeMs = Date.now() - startedAt.getTime();
        await AIProcessingLog.create({ batchId, batchSize, ...stats, startedAt, finishedAt: new Date() });
        return stats;
    } catch (e) {
        console.error("[AI-Service] Batch failed:", e.message);
        throw e;
    }
};
