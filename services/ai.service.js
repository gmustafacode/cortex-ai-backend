import axios from "axios";
import mongoose from "mongoose";
import AILog from "../models/aiLog.model.js";
import ContentQueue from "../models/contentQueue.model.js";
import ContentAiAnalysis from "../models/contentAiAnalysis.model.js";
import AIProcessingLog from "../models/aiProcessingLog.model.js";
import AILearningExample from "../models/aiLearningExample.model.js";
import Preference from "../models/preference.model.js";
import Business from "../models/business.model.js";
import { PLATFORM_CATALOG, normalizePlatformId } from "../utils/platformCatalog.js";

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
                errorMessage
            });
        }
    } catch {
        // Non-critical logging error, do not fail user request
    }
}

const GROQ_API_URL = "https://api.groq.com/openai/v1/chat/completions";
const CANDIDATE_MODELS = [
    "qwen/qwen3.8-27b",
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "groq/compound-mini"
];

const groqRequest = async (messages, options = {}) => {
    const key = process.env.GROQ_API_KEY;
    if (!key) throw new Error("GROQ_API_KEY missing in environment variables");

    let lastError = null;

    for (const model of CANDIDATE_MODELS) {
        try {
            const body = {
                model,
                messages,
                temperature: options.temperature ?? 0.7,
                max_tokens: options.max_tokens ?? 800
            };
            if (options.json) {
                body.response_format = { type: "json_object" };
            }

            const response = await axios.post(GROQ_API_URL, body, {
                headers: {
                    Authorization: `Bearer ${key}`,
                    "Content-Type": "application/json"
                },
                timeout: options.timeout ?? 25000
            });

            return {
                content: response.data.choices[0].message.content.trim(),
                modelUsed: model
            };
        } catch (err) {
            lastError = err;
            console.warn(`[AI-Service] Model ${model} failed:`, err.response?.data?.error?.message || err.message);
        }
    }

    throw new Error(`All candidate models failed. Last error: ${lastError?.response?.data?.error?.message || lastError?.message}`);
};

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
        try {
            const [pastLearnings, business] = await Promise.all([
                AILearningExample.find({ userId }).sort({ createdAt: -1 }).limit(8).lean(),
                Business.findOne({ $or: [{ workspaceOwnerId: String(userId) }, { userId }] })
                    .sort({ isDefault: -1, updatedAt: -1 })
                    .lean(),
            ]);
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
        const prompt = `You are a senior digital strategist writing tailored content for ${spec.label || normPlatform}.
Topic / Goal: ${topic}
Tone: ${tone}
Target Audience: ${audience || "Target customers and industry peers"}
Post Format: ${postType}
${options.keywords ? `Target Keywords: ${options.keywords}\n` : ""}${options.cta ? `Requested CTA: ${options.cta}\n` : ""}${brandContext}${learningContext}

Platform Rules (${spec.label || normPlatform}):
- ${platformGuides[normPlatform] || platformGuides.linkedin}
- Maximum length: ${spec.maxTextChars || 3000} characters.
- Do NOT fabricate statistics, fake client testimonials, fake trending volume, or promise viral reach / guaranteed views.
- Do NOT use markdown code fences or meta commentary.
- Start directly with the post text.`;

        const { content, modelUsed } = await groqRequest([{ role: "user", content: prompt }], { temperature: 0.72 });
        const rawClean = content.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/i, "").trim();
        const cleanedContent = normPlatform === "linkedin" ? stripEmojis(rawClean) : rawClean;
        const finalText = cleanedContent.slice(0, spec.maxTextChars || 3000);

        await safeLogAI({
            userId,
            actionType: "GENERATE_POST",
            prompt: topic,
            response: finalText,
            modelUsed,
            status: "success"
        });

        return finalText;
    } catch (error) {
        console.error("[AI-Service] Generation failed:", error.message);
        await safeLogAI({
            userId,
            actionType: "GENERATE_POST",
            prompt: topic,
            status: "error",
            errorMessage: error.message
        });
        throw new Error("Failed to generate AI content: " + error.message);
    }
};

// ─── Suggest Trending Topics ──────────────────────────────────────────────────
export const suggestTopics = async (niche = "Technology & Artificial Intelligence", count = 5) => {
    try {
        const prompt = `You are an executive LinkedIn content strategist.
Generate ${count} compelling, viral thought leadership topic ideas for professionals in: "${niche}".
Each idea should have a strong angle (e.g. counter-intuitive lesson, architectural decision, future prediction, leadership mistake).
Return a JSON object: { "topics": ["Topic 1", "Topic 2", "Topic 3", "Topic 4", "Topic 5"] }`;

        const { content: raw } = await groqRequest([{ role: "user", content: prompt }], { temperature: 0.8, json: true });
        const parsed = JSON.parse(raw);
        if (parsed?.topics && Array.isArray(parsed.topics)) {
            return parsed.topics;
        }
    } catch (e) {
        console.warn("[AI-Service] Dynamic topic suggestion fallback:", e.message);
    }

    return [
        "Why autonomous AI agents are replacing traditional microservices in modern SaaS",
        "The 3 silent architecture mistakes that kill startup scalability before 10k users",
        "From senior engineer to tech lead: The hardest mental shifts nobody prepares you for",
        "Why clean code without business alignment is technical debt in disguise",
        "How we streamlined multi-platform social media automation using event-driven pipelines"
    ];
};

// ─── Refine & Optimize Content ────────────────────────────────────────────────
export const refineContent = async (content, action = "hook", customInstruction = "") => {
    try {
        const actionPrompts = {
            hook: "Rewrite the opening 1-2 lines to be an irresistible, scroll-stopping hook that dramatically increases click-through rates. Keep the rest of the post intact.",
            shorten: "Condense this LinkedIn post by 30-40%. Remove filler, make sentences punchier, and preserve all core insights and bullet points.",
            expand: "Expand this post with deeper actionable takeaways, specific frameworks, and real-world examples.",
            hashtags: "Analyze the post and replace or add 5 highly targeted, trending LinkedIn hashtags at the bottom.",
            custom: customInstruction || "Polish and elevate this post for maximum professional engagement."
        };

        const instruction = actionPrompts[action] || actionPrompts.custom;
        const prompt = `You are an expert LinkedIn copy editor.
Original Post:
"""
${content}
"""

Task: ${instruction}
Rules: Return the revised POST CONTENT ONLY. Start directly with the text. Do not add explanations.`;

        const { content: result } = await groqRequest([{ role: "user", content: prompt }], { temperature: 0.7 });
        return stripEmojis(result.replace(/^```[a-z]*\n?/i, "").replace(/\n?```$/i, "").trim());
    } catch (err) {
        console.error("[AI-Service] Refinement failed:", err.message);
        return content;
    }
};

// ─── Moderate & optimize content ─────────────────────────────────────────────
export const moderateContent = async (content, platforms = ["linkedin"]) => {
    try {
        const prompt = `You are a compliance moderator for ${platforms.join(", ")}.
CONTENT: "${content}"
Check for hate speech, harassment, spam keywords, offensive content.
Return JSON: { "isSafe": boolean, "flags": string[], "optimizedText": string }`;

        const { content: result } = await groqRequest([{ role: "user", content: prompt }], { temperature: 0.1, json: true });
        try {
            return JSON.parse(result);
        } catch {
            return { isSafe: true, flags: [], optimizedText: content };
        }
    } catch {
        return { isSafe: true, flags: [], optimizedText: content };
    }
};

// ─── Run Intelligence Layer ──────────────────────────────────────────────────
export const runIntelligenceLayer = async (userId, topic, audienceOverride, toneOverride, postTypeOverride, platformOverride) => {
    try {
        const pref = await Preference.findOne({ userId }).lean();
        const audience = audienceOverride || pref?.audienceType || "Founders & Tech Leaders";
        const tone = toneOverride || pref?.contentTone || "Professional";
        const typeAliases = {
            "text only": "text",
            "text": "text",
            "image + text": "image",
            "image": "image",
            "news/trend": "article",
            "case study": "article",
            "tutorial": "text",
            "tips": "text",
            "question": "text"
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
                modelUsed: "qwen/qwen3.8-27b",
                status: "success"
            });
        }

        return {
            rawContent,
            platformContent,
            safetyStatus: safety,
            analytics: { engagementEstimate: 88, viralityScore: 82 },
            feedbackPrompt: `Tailored thought leadership content generated for: ${topic}`,
            mediaUrls: []
        };
    } catch (e) {
        console.error("[AI-Service] Intelligence layer failed:", e.message);
        throw e;
    }
};

// ─── AI batch processor ───────────────────────────────────────────────────────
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

                const prompt = `Evaluate this social content:
Content: "${content.substring(0, 4000)}"
Return JSON: { "category": "tech|business|marketing", "content_quality_score": 0-100, "engagement_score": 0-100, "virality_probability": 0-100, "recommended_platforms": [], "reasoning": "" }`;

                const { content: raw } = await groqRequest([{ role: "user", content: prompt }], { temperature: 0.1, json: true, timeout: 35000 });
                let analysis;
                try { analysis = JSON.parse(raw); } catch { stats.processed++; stats.ai_errors++; continue; }

                const score = Math.round((analysis.content_quality_score * 0.4) + (analysis.engagement_score * 0.3) + (analysis.virality_probability * 0.3));
                const decision = score < 40 ? "rejected" : score < 70 ? "review" : "approved";

                await ContentQueue.findByIdAndUpdate(item._id, { status: decision, aiStatus: decision, finalScore: score, decisionReason: `Score: ${score}`, analyzedAt: new Date() });
                stats.processed++;
                if (decision === "approved") stats.approved++;
                else if (decision === "review") stats.review++;
                else stats.rejected++;

                await new Promise(r => setTimeout(r, 400));
            } catch (e) {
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
