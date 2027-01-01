import crypto from "crypto";
import mongoose from "mongoose";
import Business from "../models/business.model.js";
import Preference from "../models/preference.model.js";
import AiAgentRun from "../models/aiAgentRun.model.js";
import { routeAiRequest, runTavilyResearch } from "./aiProvider.service.js";
import {
    PLATFORM_CATALOG,
    PLATFORM_CAPABILITY_MATRIX,
    CORE_COMPOSER_PLATFORMS,
    UNIVERSAL_PLATFORM_IDS,
    normalizePlatformId,
} from "../utils/platformCatalog.js";

function getSupportedFieldsForPlatform(platform) {
    const plt = normalizePlatformId(platform);
    if (plt === "facebook") return ["text", "openingHook", "hashtags", "cta", "linkUrl"];
    if (plt === "instagram") return ["caption", "openingHook", "hashtags", "cta", "altText", "mentions"];
    if (plt === "youtube") return ["title", "description", "tags", "keywords", "hashtags", "cta", "thumbnailConcept"];
    if (plt === "tiktok") return ["caption", "openingHook", "hashtags", "cta"];
    if (plt === "linkedin") return ["text", "openingHook", "hashtags", "cta", "linkUrl", "documentTitle"];

    const spec = PLATFORM_CAPABILITY_MATRIX[plt] || PLATFORM_CATALOG[plt] || {};
    const s = spec.supports || {};
    const fields = ["text", "cta"];
    if (s.title || spec.maxTitleChars) fields.push("title");
    if (s.description) fields.push("description");
    if (s.hashtags || (spec.maxHashtags && spec.maxHashtags > 0)) fields.push("hashtags");
    if (s.tags || spec.maxTagCount) fields.push("tags", "keywords");
    if (s.links) fields.push("linkUrl");
    if (s.altText) fields.push("altText");
    fields.push("openingHook");
    return [...new Set(fields)];
}

function sanitizeHashtags(raw) {
    const arr = Array.isArray(raw)
        ? raw
        : String(raw || "").split(/[\s,]+/);
    const seen = new Set();
    const out = [];
    for (const item of arr) {
        const clean = String(item || "").trim().replace(/^#+/, "");
        if (!clean || !/^[A-Za-z0-9_]+$/.test(clean)) continue;
        const lower = clean.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(`#${clean}`);
    }
    return out;
}

/**
 * Deterministic explainable QA evaluator — works universally across all 32+ platforms
 * using each platform's genuine official limits and metadata fields.
 * Never predicts viral performance or guarantees views.
 */
export function evaluateVariantQuality(platform, variant = {}, { keywords = [] } = {}) {
    const plt = normalizePlatformId(platform);
    const spec = PLATFORM_CAPABILITY_MATRIX[plt] || PLATFORM_CATALOG[plt] || PLATFORM_CATALOG.linkedin;
    const supports = spec.supports || {};
    const usesCaption = plt === "instagram" || plt === "tiktok";
    const usesDescOnly = plt === "youtube";
    const body = String(
        usesDescOnly ? (variant.description || "") : usesCaption ? (variant.caption || variant.text || "") : (variant.text || variant.description || "")
    ).trim();
    const title = String(variant.title || "").trim();
    const hashtags = sanitizeHashtags(variant.hashtags);
    const tags = Array.isArray(variant.tags) ? variant.tags.filter(Boolean) : [];
    const cta = String(variant.cta || "").trim();
    const mergedLen = body.length + (hashtags.length && (supports.hashtags || spec.maxHashtags > 0) ? hashtags.join(" ").length + 2 : 0);

    const checks = [];
    const warnings = [];
    const recommendations = [];
    const missingFields = [];

    // 1. Content presence & exact platform char budget
    const hasBody = body.length > 0;
    checks.push({ id: "non_empty", label: "Non-empty core copy", passed: hasBody, scoreWeight: 20 });
    if (!hasBody) missingFields.push(usesDescOnly ? "description" : usesCaption ? "caption" : "text");

    const maxChars = spec.maxTextChars || 3000;
    const withinLimit = mergedLen <= maxChars;
    checks.push({ id: "char_limit", label: `Within ${maxChars.toLocaleString()} char limit`, passed: withinLimit, scoreWeight: 15 });
    if (!withinLimit) warnings.push(`Exceeds ${spec.label || plt} limit (${mergedLen}/${maxChars} chars).`);

    // 2. Title check for title-required/SEO-headline platforms (YouTube, Reddit, Pinterest, Blogs, Newsletters)
    const needsTitle = plt === "youtube" || plt === "reddit" || plt === "dribbble" || Boolean(supports.title && spec.maxTitleChars);
    if (plt === "youtube" || plt === "reddit" || plt === "dribbble" || ["wordpress", "medium", "devto", "hashnode", "listmonk", "pinterest"].includes(plt)) {
        const maxTitle = spec.maxTitleChars || 150;
        const titleOk = title.length >= 6 && title.length <= maxTitle;
        checks.push({ id: "title", label: `${spec.label || plt} SEO title (<= ${maxTitle} chars)`, passed: titleOk, scoreWeight: 20 });
        if (!title) missingFields.push("title");
        else if (title.length > maxTitle) warnings.push(`${spec.label || plt} title exceeds ${maxTitle} chars (${title.length}).`);
    } else {
        const firstLine = body.split(/\r?\n/)[0] || "";
        const hookOk = firstLine.trim().length >= 10;
        checks.push({ id: "hook", label: "Clear opening hook", passed: hookOk, scoreWeight: 15 });
        if (!hookOk) recommendations.push("Strengthen your opening line so readers immediately see the key takeaway.");
    }

    // 3. Natural keyword alignment
    const combinedLower = `${title} ${body}`.toLowerCase();
    const cleanKeywords = (Array.isArray(keywords) ? keywords : String(keywords || "").split(","))
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
    const kwPassed = cleanKeywords.length === 0 ? body.length >= 25 : cleanKeywords.some((k) => combinedLower.includes(k));
    checks.push({ id: "keywords", label: "Keyword alignment", passed: kwPassed, scoreWeight: 15 });
    if (cleanKeywords.length > 0 && !kwPassed) {
        recommendations.push(`Include target keyword(s) naturally: ${cleanKeywords.join(", ")}.`);
    }

    // 4. Hashtags or topic tags discipline
    if (supports.tags || spec.maxTagCount) {
        const maxT = spec.maxTagCount || 10;
        const tagOk = tags.length >= 1 && tags.length <= maxT;
        checks.push({ id: "tags", label: `Topic tags (1-${maxT})`, passed: tagOk, scoreWeight: 15 });
        if (tags.length === 0) recommendations.push(`Add 2-${Math.min(5, maxT)} relevant discovery tags.`);
    } else if ((spec.maxHashtags ?? 0) > 0) {
        const tagCount = hashtags.length;
        const cap = Math.min(spec.maxHashtags, plt === "linkedin" ? 6 : 15);
        const idealTagOk = plt === "youtube" ? (tagCount <= 10) : (tagCount >= 1 && tagCount <= cap);
        checks.push({ id: "hashtags", label: "Relevant non-stuffed hashtags", passed: idealTagOk, scoreWeight: 15 });
        if (tagCount > spec.maxHashtags) {
            warnings.push(`Too many hashtags (${tagCount}); trim to relevant topic tags.`);
        }
    }

    // 5. CTA suitability
    const ctaOk = cta.length > 0 || /\b(comment|share|subscribe|follow|save|learn|read|reply|thoughts|check|join|try|discover)\b/i.test(body);
    checks.push({ id: "cta", label: "Clear reader CTA", passed: ctaOk, scoreWeight: 15 });
    if (!ctaOk) recommendations.push("Add a clear, honest call-to-action inviting feedback or next steps.");

    // 6. Misleading viral claims check
    if (/guaranteed\s+(viral|100k|1m|million|views|followers|impressions|#1)/i.test(`${title} ${body}`)) {
        warnings.push("Contains unsupported reach/view guarantee claim — removed or edit before publishing.");
    }

    const totalWeight = checks.reduce((s, c) => s + c.scoreWeight, 0);
    const earnedWeight = checks.filter((c) => c.passed).reduce((s, c) => s + c.scoreWeight, 0);
    const qualityScore = Math.max(0, Math.min(100, Math.round((earnedWeight / Math.max(1, totalWeight)) * 100) - warnings.length * 10));

    return {
        valid: warnings.filter((w) => /Exceeds/.test(w)).length === 0 && hasBody && (!needsTitle || title.length > 0 || !["youtube", "reddit", "dribbble", "wordpress", "medium", "devto", "hashnode"].includes(plt)),
        qualityScore,
        charCount: mergedLen,
        maxChars,
        checks,
        warnings,
        recommendations,
        missingFields,
    };
}

function sanitizeVariantForPlatform(platform, raw = {}, fallbackTopic = "") {
    const plt = normalizePlatformId(platform);
    const spec = PLATFORM_CAPABILITY_MATRIX[plt] || PLATFORM_CATALOG[plt];
    const allowed = new Set(getSupportedFieldsForPlatform(plt));
    const maxHash = spec?.maxHashtags ?? 12;
    const hashtags = maxHash > 0
        ? sanitizeHashtags(raw.hashtags).slice(0, plt === "linkedin" ? 5 : Math.min(12, maxHash))
        : [];

    const out = {
        platform: plt,
        variantSource: "ai_generated",
    };
    if (allowed.has("title")) {
        out.title = String(raw.title || fallbackTopic || "").trim().slice(0, spec?.maxTitleChars || 150);
    }
    if (allowed.has("text")) {
        out.text = String(raw.text || raw.caption || raw.description || "").trim().slice(0, spec?.maxTextChars || 3000);
    }
    if (allowed.has("caption")) {
        out.caption = String(raw.caption || raw.text || "").trim().slice(0, spec?.maxTextChars || 2200);
    }
    if (allowed.has("description")) {
        out.description = String(raw.description || raw.text || raw.caption || "").trim().slice(0, spec?.maxTextChars || 5000);
    }
    if (allowed.has("openingHook")) {
        out.openingHook = String(raw.openingHook || "").trim();
    }
    if (allowed.has("hashtags") && maxHash > 0) {
        out.hashtags = hashtags;
        out.hashtagsText = hashtags.join(" ");
    }
    if (allowed.has("tags")) {
        const maxTags = spec?.maxTagCount || 15;
        const cleanTags = (Array.isArray(raw.tags) ? raw.tags : String(raw.tags || "").split(","))
            .map((t) => String(t).trim().replace(/^#/, ""))
            .filter(Boolean)
            .slice(0, maxTags);
        out.tags = cleanTags;
        out.tagsText = cleanTags.join(", ");
    }
    if (allowed.has("keywords")) {
        out.keywords = (Array.isArray(raw.keywords) ? raw.keywords : []).map((k) => String(k).trim()).filter(Boolean).slice(0, 10);
    }
    if (allowed.has("cta")) {
        out.cta = String(raw.cta || "").trim();
    }
    if (allowed.has("linkUrl") && raw.linkUrl) {
        out.linkUrl = String(raw.linkUrl).trim();
    }
    if (allowed.has("altText") && raw.altText) {
        out.altText = String(raw.altText).trim().slice(0, 300);
    }
    if (allowed.has("mentions") && Array.isArray(raw.mentions)) {
        out.mentions = raw.mentions.map((m) => String(m).trim()).filter(Boolean).slice(0, 5);
    }
    if (allowed.has("thumbnailConcept") && raw.thumbnailConcept) {
        out.thumbnailConcept = String(raw.thumbnailConcept).trim().slice(0, 200);
    }
    if (allowed.has("documentTitle") && raw.documentTitle) {
        out.documentTitle = String(raw.documentTitle).trim().slice(0, 150);
    }
    return out;
}

function buildDynamicPlatformSchemaPrompt(plt, { effLanguage, linkUrl }) {
    if (plt === "facebook") {
        return `"facebook": { "openingHook": "...", "text": "Engaging Facebook Page copy in ${effLanguage}", "hashtags": ["#tag1"], "cta": "..."${linkUrl ? `, "linkUrl": "${linkUrl}"` : ""} }`;
    }
    if (plt === "instagram") {
        return `"instagram": { "openingHook": "...", "caption": "Hook-first Instagram caption <= 2200 chars", "hashtags": ["#tag1","#tag2"], "cta": "...", "altText": "Accessible media description if image/video provided" }`;
    }
    if (plt === "youtube") {
        return `"youtube": { "title": "Searchable SEO title <= 70 chars", "description": "Keyword-rich YouTube description + timestamps/summary <= 5000 chars", "tags": ["tag1","tag2"], "keywords": ["kw1"], "hashtags": ["#tag1"], "cta": "...", "thumbnailConcept": "Clear concise thumbnail text idea" }`;
    }
    if (plt === "tiktok") {
        return `"tiktok": { "openingHook": "...", "caption": "Punchy searchable TikTok caption <= 300 chars preferred", "hashtags": ["#tag1","#tag2"], "cta": "..." }`;
    }
    if (plt === "linkedin") {
        return `"linkedin": { "openingHook": "...", "text": "Thoughtful LinkedIn post <= 3000 chars with line spacing and insight bullets", "hashtags": ["#tag1","#tag2","#tag3"], "cta": "..."${linkUrl ? `, "linkUrl": "${linkUrl}"` : ""} }`;
    }

    const spec = PLATFORM_CAPABILITY_MATRIX[plt] || PLATFORM_CATALOG[plt] || {};
    const s = spec.supports || {};
    const maxLen = spec.maxTextChars || 2000;
    const parts = [`"openingHook": "..."`];
    if (s.title || spec.maxTitleChars) {
        parts.push(`"title": "Compelling SEO title for ${spec.label || plt} <= ${spec.maxTitleChars || 120} chars"`);
    }
    const textHint = s.markdown
        ? `Structured Markdown article/campaign body in ${effLanguage} optimized for ${spec.label || plt}`
        : `Tailored ${spec.label || plt} post in ${effLanguage} (<= ${maxLen} chars)`;
    parts.push(`"text": "${textHint}"`);
    if (s.hashtags || (spec.maxHashtags && spec.maxHashtags > 0)) {
        parts.push(`"hashtags": ["#relevantTag1", "#relevantTag2"]`);
    }
    if (s.tags || spec.maxTagCount) {
        parts.push(`"tags": ["topic1", "topic2", "topic3"]`);
        parts.push(`"keywords": ["seo keyword"]`);
    }
    parts.push(`"cta": "..."`);
    if (s.links && linkUrl) parts.push(`"linkUrl": "${linkUrl}"`);
    return `"${plt}": { ${parts.join(", ")} } // Guidance: ${spec.seoNotes || spec.label}`;
}

export async function loadWorkspaceAiContext(userId, workspaceOwnerId) {
    const owner = String(workspaceOwnerId || userId || "");
    const [business, prefs] = await Promise.all([
        userId || owner
            ? Business.findOne({ $or: [{ workspaceOwnerId: owner }, ...(userId ? [{ userId }] : [])] })
                .sort({ isDefault: -1, updatedAt: -1 })
                .lean()
                .catch(() => null)
            : null,
        userId
            ? Preference.findOne({ userId }).lean().catch(() => null)
            : null,
    ]);
    return { business, prefs };
}

/**
 * Universal Multi-Platform AI Orchestration Engine:
 * Supports ALL 32+ registered platforms (no hardcoded 5-platform filter).
 * Coordinates Intent -> Optional Research -> Content & SEO -> Platform Formatting -> QA Scoring.
 */
export async function generateMultiPlatformPackage({
    userId,
    workspaceOwnerId,
    masterContent,
    platforms = [],
    contentType = "text",
    mediaMeta = {},
    keywords = [],
    language = null,
    tone = null,
    audience = null,
    objective = "",
    cta = "",
    linkUrl = "",
    includeWebResearch = false,
    preferredModel = null,
    preferredProvider = null,
    strategy = null,
    outputLength = null,
    idempotencyKey = null,
    _routeFn = null,
    _researchFn = null,
} = {}) {
    const validSet = new Set(UNIVERSAL_PLATFORM_IDS);
    const targetPlatforms = [...new Set(
        (Array.isArray(platforms) && platforms.length ? platforms : CORE_COMPOSER_PLATFORMS)
            .map((p) => normalizePlatformId(p))
            .filter((p) => validSet.has(p))
    )];

    if (targetPlatforms.length === 0) {
        throw Object.assign(new Error("Select at least one valid target platform."), { status: 400 });
    }
    if (!String(masterContent || "").trim()) {
        throw Object.assign(new Error("Master content or topic brief is required."), { status: 400 });
    }

    const runId = `run_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const steps = [];
    const { business, prefs } = await loadWorkspaceAiContext(userId, workspaceOwnerId);

    const effLanguage = language || prefs?.aiLanguage || "English";
    const effTone = tone || prefs?.contentTone || business?.brandIdentity?.tone || "Professional";
    const effAudience = audience || prefs?.audienceType || business?.brandIdentity?.targetAudience || "Target customers & industry peers";
    const effLength = outputLength || prefs?.aiOutputLength || "medium";
    const effModel = preferredModel && preferredModel !== "auto" ? preferredModel : (prefs?.preferredAiModel && prefs.preferredAiModel !== "auto" ? prefs.preferredAiModel : null);
    const effProvider = preferredProvider && preferredProvider !== "auto" ? preferredProvider : (prefs?.preferredAiProvider && prefs.preferredAiProvider !== "auto" ? prefs.preferredAiProvider : null);
    const effStrategy = strategy || prefs?.aiQualityMode || null;

    // Step 1: Intent & Research Agent (uses live Tavily web results only when requested)
    let researchSummary = "";
    let citations = [];
    const researchStep = { agentName: "ResearchAgent", status: "skipped", summary: "Disabled for this request", startedAt: new Date() };
    if (includeWebResearch) {
        researchStep.status = "running";
        const rFn = _researchFn || runTavilyResearch;
        const res = await rFn(`${masterContent.slice(0, 200)} ${keywords.slice(0, 3).join(" ")}`.trim(), { maxResults: 3 });
        researchStep.finishedAt = new Date();
        if (res?.results?.length) {
            researchStep.status = "completed";
            researchStep.providerId = "tavily";
            researchStep.summary = `Retrieved ${res.results.length} grounded web source(s).`;
            citations = res.results;
            researchSummary = "\nGROUNDED WEB RESEARCH CITATIONS (cite facts conservatively, do NOT invent statistics):\n" +
                res.results.map((r, i) => `[${i + 1}] ${r.title} (${r.url}): ${String(r.snippet || "").slice(0, 240)}`).join("\n");
        } else {
            researchStep.status = "completed";
            researchStep.summary = res?.reason || "No external sources retrieved.";
        }
    }
    steps.push(researchStep);

    const brandLines = [
        business?.name ? `Brand: ${business.name}` : null,
        business?.category ? `Industry: ${business.category}` : null,
        business?.brandIdentity?.valueProposition ? `Value Proposition: ${business.brandIdentity.valueProposition}` : null,
        Array.isArray(business?.brandIdentity?.keywords) && business.brandIdentity.keywords.length
            ? `Brand Keywords: ${business.brandIdentity.keywords.join(", ")}`
            : null,
        Array.isArray(business?.brandIdentity?.avoidTerms) && business.brandIdentity.avoidTerms.length
            ? `Terms to avoid: ${business.brandIdentity.avoidTerms.join(", ")}`
            : null,
    ].filter(Boolean).join("\n");

    // Batch in groups of up to 8 platforms per LLM JSON call so even 20-32 simultaneous platforms never truncate tokens
    const routerCall = _routeFn || routeAiRequest;
    const batchSize = 8;
    const combinedRawVariants = {};
    let combinedAnalysis = null;
    let lastRouteResult = null;

    for (let i = 0; i < targetPlatforms.length; i += batchSize) {
        const chunk = targetPlatforms.slice(i, i + batchSize);
        const platformSchemaInstructions = chunk.map((plt) => buildDynamicPlatformSchemaPrompt(plt, { effLanguage, linkUrl })).join(",\n    ");

        const sysPrompt = `You are Cortex AI's Universal Multi-Platform Content, SEO, and Formatting Orchestrator.
Return STRICT VALID JSON matching this exact structure (no markdown code fences, no extra prose):
{
  "analysis": { "coreAngle": "...", "searchIntent": "..." },
  "variants": {
    ${platformSchemaInstructions}
  }
}
Mandatory Rules:
1. Generate tailored platform-native variants for ONLY these requested platforms: ${chunk.join(", ")}.
2. Keep each platform strictly within its schema fields and character limits above (never invent unsupported fields or force hashtags onto platforms without hashtags).
3. Language: ${effLanguage}. Tone: ${effTone}. Length preference: ${effLength}.
4. Do NOT guarantee viral reach, views, impressions, or rankings, and do NOT invent search volumes, statistics, or trending claims.`;

        const userPrompt = `Master Content / Brief:
${masterContent}

Content Format: ${contentType}
Target Audience: ${effAudience}
Campaign Objective: ${objective || "Clear brand communication & audience engagement"}
Target Keywords: ${Array.isArray(keywords) ? keywords.join(", ") : keywords || "relevant industry topics"}
Requested CTA: ${cta || "Invite thoughtful audience response"}
Attached Media Info: ${mediaMeta?.kind ? `${mediaMeta.kind} (${mediaMeta.name || "asset"})` : "text or link"}
${linkUrl ? `Reference URL: ${linkUrl}` : ""}
${brandLines ? `\n${brandLines}` : ""}${researchSummary}`;

        const genStep = { agentName: `ContentSeoFormattingAgent${targetPlatforms.length > batchSize ? `[${i / batchSize + 1}]` : ""}`, status: "running", startedAt: new Date() };
        try {
            const routerResult = await routerCall({
                messages: [
                    { role: "system", content: sysPrompt },
                    { role: "user", content: userPrompt },
                ],
                taskType: "seo",
                agentName: "composer_multi_platform",
                strategy: effStrategy,
                preferredProvider: effProvider,
                model: effModel,
                json: true,
                temperature: 0.65,
                maxTokens: Math.min(4000, 700 + chunk.length * 480),
                workspaceOwnerId,
                userId,
                chargeCustomerCredit: false, // Controller manages weighted multi_platform_package credit
                idempotencyKey: idempotencyKey ? `${idempotencyKey}:b${i}` : null,
            });
            lastRouteResult = routerResult;
            if (!combinedAnalysis && routerResult.parsed?.analysis) combinedAnalysis = routerResult.parsed.analysis;
            const chunkVariants = routerResult.parsed?.variants || routerResult.parsed || {};
            Object.assign(combinedRawVariants, chunkVariants);

            genStep.status = "completed";
            genStep.providerId = routerResult.providerId;
            genStep.modelId = routerResult.modelUsed;
            genStep.latencyMs = routerResult.latencyMs;
            genStep.summary = `Generated ${chunk.length} variant(s) via ${routerResult.providerId}/${routerResult.modelUsed}`;
            genStep.finishedAt = new Date();
            steps.push(genStep);
        } catch (err) {
            genStep.status = "failed";
            genStep.error = err.message;
            genStep.finishedAt = new Date();
            steps.push(genStep);
            if (Object.keys(combinedRawVariants).length === 0) {
                if (mongoose.connection.readyState === 1 && workspaceOwnerId) {
                    await AiAgentRun.create({
                        runId,
                        workspaceOwnerId: String(workspaceOwnerId),
                        userId: userId ? String(userId) : null,
                        workflowType: "composer_multi_platform",
                        status: "failed",
                        platforms: targetPlatforms,
                        steps,
                        inputSummary: masterContent.slice(0, 200),
                        outputsSummary: err.message,
                    }).catch(() => {});
                }
                throw err;
            }
        }
    }

    const variants = {};
    const partialErrors = {};
    const qaStep = { agentName: "QualityAssuranceAgent", status: "completed", startedAt: new Date(), finishedAt: new Date(), summary: "Evaluated schema & SEO quality across all generated variants." };
    for (const plt of targetPlatforms) {
        const rawEntry = combinedRawVariants[plt];
        if (!rawEntry || (typeof rawEntry === "object" && Object.keys(rawEntry).length === 0)) {
            partialErrors[plt] = `No variant returned for ${PLATFORM_CATALOG[plt]?.label || plt}. Click Regenerate for this platform.`;
        }
        const sanitized = sanitizeVariantForPlatform(plt, rawEntry || {}, masterContent.slice(0, 80));
        const qa = evaluateVariantQuality(plt, sanitized, { keywords });
        variants[plt] = {
            ...sanitized,
            validation: qa,
        };
    }
    steps.push(qaStep);

    const anyPartialErr = Object.keys(partialErrors).length > 0;
    if (mongoose.connection.readyState === 1 && workspaceOwnerId) {
        await AiAgentRun.create({
            runId,
            workspaceOwnerId: String(workspaceOwnerId),
            userId: userId ? String(userId) : null,
            workflowType: "composer_multi_platform",
            status: anyPartialErr ? "partial" : "completed",
            platforms: targetPlatforms,
            steps,
            inputSummary: masterContent.slice(0, 200),
            outputsSummary: `Generated ${targetPlatforms.length - Object.keys(partialErrors).length}/${targetPlatforms.length} platform variants`,
        }).catch(() => {});
    }

    return {
        runId,
        analysis: combinedAnalysis,
        platforms: targetPlatforms,
        variants,
        partialErrors,
        citations,
        provider: lastRouteResult?.providerId || "router",
        model: lastRouteResult?.modelUsed || "auto",
        fallbackUsed: Boolean(lastRouteResult?.fallbackUsed),
        attempts: lastRouteResult?.attempts || [],
        statusMessage: anyPartialErr
            ? `Completed with ${Object.keys(partialErrors).length} partial platform warning(s) via ${lastRouteResult?.providerId || "router"}.`
            : lastRouteResult?.fallbackUsed
                ? `Completed after automatic provider failover (${lastRouteResult.providerId}/${lastRouteResult.modelUsed}).`
                : `Completed cleanly via ${lastRouteResult?.providerId || "router"}/${lastRouteResult?.modelUsed || "auto"}.`,
    };
}
