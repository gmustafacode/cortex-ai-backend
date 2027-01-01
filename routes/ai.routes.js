import crypto from "crypto";
import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import {
    generatePostContent,
    moderatePostContent,
    runAiBatch,
    getAiLogs,
    suggestAiTopics,
    refinePostContent,
} from "../controllers/ai.controller.js";
import AiModel from "../models/aiModel.model.js";
import AiProvider from "../models/aiProvider.model.js";
import AiAgentRun from "../models/aiAgentRun.model.js";
import Preference from "../models/preference.model.js";
import { generateCompletion, getConfiguredProviders, ensureAiCatalogSeeded } from "../services/aiProvider.service.js";
import { generateMultiPlatformPackage } from "../services/aiOrchestrator.service.js";
import { reserveAiCredits, commitAiCredits, releaseAiCredits } from "../services/quota.service.js";
import { parseJsonLenient } from "../services/aiAdapters.service.js";

const router = express.Router();

router.get("/providers", authMiddleware, (_req, res) => {
    res.json({ success: true, providers: getConfiguredProviders() });
});

/**
 * Customer-safe AI options endpoint (no secrets, endpoints, or admin internals exposed).
 */
router.get("/options", authMiddleware, async (req, res) => {
    try {
        await ensureAiCatalogSeeded().catch(() => {});
        const [models, providers, prefs] = await Promise.all([
            AiModel.find({ enabled: true }).sort({ priority: 1 }).lean().catch(() => []),
            AiProvider.find({ enabled: true, category: { $ne: "search_rag" } }).select("providerId name isFreeTier healthStatus").lean().catch(() => []),
            Preference.findOne({ userId: req.user._id }).select("preferredAiModel preferredAiProvider aiQualityMode aiOutputLength aiLanguage allowAiFallback contentTone").lean().catch(() => null),
        ]);
        const activeProviderSet = new Set(providers.filter((p) => p.isFreeTier && p.healthStatus !== "invalid_credentials").map((p) => p.providerId));
        const safeModels = models
            .filter((m) => m.freeTierEligible && activeProviderSet.has(m.providerId))
            .slice(0, 25)
            .map((m) => ({
                id: m.modelId,
                providerId: m.providerId,
                displayName: m.displayName,
                taskTypes: m.taskTypes || [],
                isDefault: Boolean(m.isDefault),
            }));

        res.json({
            success: true,
            models: safeModels,
            preferences: {
                preferredAiModel: prefs?.preferredAiModel || "auto",
                preferredAiProvider: prefs?.preferredAiProvider || "auto",
                aiQualityMode: prefs?.aiQualityMode || "free_first",
                aiOutputLength: prefs?.aiOutputLength || "medium",
                aiLanguage: prefs?.aiLanguage || "English",
                allowAiFallback: prefs?.allowAiFallback !== false,
                contentTone: prefs?.contentTone || "Professional",
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

/**
 * Unified One-Click Multi-Platform Generation for Studio Composer.
 * Generates tailored variants for all selected platforms in ONE coordinated AI operation.
 */
router.post("/generate-all", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    let reservation = null;
    try {
        const {
            masterContent,
            topic,
            platforms = ["facebook", "instagram", "youtube", "tiktok", "linkedin"],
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
        } = req.body || {};

        const brief = String(masterContent || topic || "").trim();
        if (!brief) {
            return res.status(400).json({ success: false, message: "masterContent or topic is required." });
        }
        const platformList = Array.isArray(platforms) && platforms.length ? platforms : ["facebook", "instagram", "youtube", "tiktok", "linkedin"];
        const ownerId = resolveWorkspaceOwnerId(req.user);

        reservation = await reserveAiCredits({
            workspaceOwnerId: ownerId,
            userId: req.user._id,
            operation: platformList.length > 1 ? "multi_platform_package" : "platform_post_package",
            platformCount: platformList.length,
            idempotencyKey: idempotencyKey ? `genall:${ownerId}:${idempotencyKey}` : null,
        });
        if (!reservation.allowed) {
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: reservation.window,
                message: `AI credit quota exhausted (${reservation.window}: ${reservation.used}/${reservation.limit}).`,
            });
        }

        const result = await generateMultiPlatformPackage({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            masterContent: brief,
            platforms: platformList,
            contentType,
            mediaMeta,
            keywords,
            language,
            tone,
            audience,
            objective,
            cta,
            linkUrl,
            includeWebResearch: Boolean(includeWebResearch),
            preferredModel,
            preferredProvider,
            strategy,
            outputLength,
            idempotencyKey: idempotencyKey || crypto.randomBytes(6).toString("hex"),
        });

        await commitAiCredits(reservation.ledgerId);
        return res.json({
            success: true,
            ...result,
            creditsCharged: reservation.cost,
        });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        return res.status(err.status || 500).json({
            success: false,
            code: err.code || "AI_GENERATION_FAILED",
            message: err.message,
        });
    }
});

/**
 * Regenerate content for ONE selected platform without modifying sibling variants.
 */
router.post("/regenerate-platform", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    let reservation = null;
    try {
        const { platform, masterContent, topic, contentType = "text", keywords = [], language, tone, audience, cta, linkUrl, includeWebResearch = false } = req.body || {};
        const brief = String(masterContent || topic || "").trim();
        if (!platform || !brief) {
            return res.status(400).json({ success: false, message: "platform and masterContent are required." });
        }
        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({
            workspaceOwnerId: ownerId,
            userId: req.user._id,
            operation: "platform_post_package",
            platformCount: 1,
        });
        if (!reservation.allowed) {
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: reservation.window,
                message: `AI credit quota exhausted (${reservation.window}: ${reservation.used}/${reservation.limit}).`,
            });
        }

        const result = await generateMultiPlatformPackage({
            userId: req.user._id,
            workspaceOwnerId: ownerId,
            masterContent: brief,
            platforms: [platform],
            contentType,
            keywords,
            language,
            tone,
            audience,
            cta,
            linkUrl,
            includeWebResearch: Boolean(includeWebResearch),
        });

        await commitAiCredits(reservation.ledgerId);
        const normPlt = result.platforms[0];
        return res.json({
            success: true,
            platform: normPlt,
            variant: result.variants[normPlt],
            provider: result.provider,
            model: result.model,
            fallbackUsed: result.fallbackUsed,
            statusMessage: result.statusMessage,
            creditsCharged: reservation.cost,
        });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        return res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// Workflow Run History & Cancellation
router.get("/runs", authMiddleware, authorizePermissions(PERMISSIONS.content.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const runs = await AiAgentRun.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(30).lean();
        res.json({ success: true, runs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/runs/:runId/cancel", authMiddleware, authorizePermissions(PERMISSIONS.content.update), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const run = await AiAgentRun.findOneAndUpdate(
            { runId: req.params.runId, workspaceOwnerId: ownerId, status: { $in: ["running", "awaiting_approval"] } },
            { $set: { status: "cancelled", cancelledAt: new Date() } },
            { new: true }
        );
        if (!run) return res.status(404).json({ success: false, message: "Active workflow run not found." });
        res.json({ success: true, run });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/generate", authMiddleware, authorizePermissions(PERMISSIONS.content.create), generatePostContent);
router.post("/suggest-topics", authMiddleware, authorizePermissions(PERMISSIONS.content.create), suggestAiTopics);
router.get("/suggest-topics", authMiddleware, authorizePermissions(PERMISSIONS.content.create), suggestAiTopics);
router.post("/refine", authMiddleware, authorizePermissions(PERMISSIONS.content.create), refinePostContent);
router.post("/moderate", authMiddleware, authorizePermissions(PERMISSIONS.content.create), moderatePostContent);
router.post("/batch", authMiddleware, authorizePermissions(PERMISSIONS.automation.create), runAiBatch);
router.get("/logs", authMiddleware, authorizePermissions(PERMISSIONS.automation.read), getAiLogs);

// Hashtag research
router.post("/hashtags", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    let reservation = null;
    try {
        const topic = String(req.body.topic || "").trim();
        const platform = String(req.body.platform || "instagram").toLowerCase();
        const count = Math.min(20, Math.max(3, Number(req.body.count) || 10));
        if (!topic) return res.status(400).json({ success: false, message: "topic is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({ workspaceOwnerId: ownerId, userId: req.user._id, operation: "hashtags" });
        if (!reservation.allowed) {
            return res.status(402).json({ success: false, code: "QUOTA_EXCEEDED", window: reservation.window, message: "AI credit quota reached." });
        }

        const result = await generateCompletion(
            [
                { role: "system", content: `Return JSON {"hashtags":["#tag1",...]} with ${count} relevant, high-reach and niche hashtags for ${platform}. Never invent search volumes or metrics. No spaces inside tags.` },
                { role: "user", content: topic },
            ],
            { workspaceOwnerId: ownerId, userId: req.user._id, alreadyReservedCredit: true, taskType: "seo", agentName: "hashtag_agent", json: true, max_tokens: 300, temperature: 0.6 }
        );
        let hashtags = [];
        try {
            const parsed = result.parsed || parseJsonLenient(result.content);
            hashtags = Array.isArray(parsed.hashtags) ? parsed.hashtags : [];
        } catch {
            hashtags = result.content.match(/#[A-Za-z0-9_]+/g) || [];
        }
        if (hashtags.length === 0) {
            await releaseAiCredits(reservation.ledgerId, "No hashtags generated");
            return res.status(502).json({ success: false, message: "No hashtags generated; credits were not deducted." });
        }
        await commitAiCredits(reservation.ledgerId);
        res.json({ success: true, hashtags, creditsCharged: reservation.cost, provider: result.provider, model: result.modelUsed });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// SEO description / platform-specific optimization
router.post("/seo", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    let reservation = null;
    try {
        const topic = String(req.body.topic || req.body.content || "").trim();
        const platform = String(req.body.platform || "general").toLowerCase().trim();
        const keywords = Array.isArray(req.body.keywords) ? req.body.keywords.join(", ") : String(req.body.keywords || "");
        if (!topic) return res.status(400).json({ success: false, message: "topic is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({ workspaceOwnerId: ownerId, userId: req.user._id, operation: "seo_single" });
        if (!reservation.allowed) {
            return res.status(402).json({ success: false, code: "QUOTA_EXCEEDED", window: reservation.window, message: "AI credit quota reached." });
        }

        const platformHint = {
            youtube: "Focus on searchable YouTube title (<=70 chars, primary keyword near front), engaging description with keyword-rich intro, relevant tags, and hashtags. Do not promise views or invent search volume.",
            instagram: "Focus on hook-first caption, discoverable keywords naturally woven in, altText if helpful, and balanced high-relevance hashtags. Do not promise reach/views.",
            tiktok: "Focus on searchable short-form caption, spoken/search keyword phrases, and concise niche hashtags. Do not promise virality.",
            facebook: "Focus on engaging conversational opening, scannable formatting, clear CTA, and relevant keywords.",
            linkedin: "Focus on professional thought-leadership structure, strong opening line, industry keywords, scannable bullets, and 3-5 niche hashtags.",
        }[platform] || "Optimize clearly for search discoverability and reader value without promising views.";

        const result = await generateCompletion(
            [
                {
                    role: "system",
                    content: `Return strict JSON {"title":"<=70 chars","metaDescription":"<=155 chars","longDescription":"2-4 crisp sentences optimized for ${platform}","keywords":["kw1",...],"tags":["tag1",...],"hashtags":["#tag1",...],"recommendations":["tip1",...]}. ${platformHint}`,
                },
                { role: "user", content: `Platform: ${platform}\nSubject/Draft: ${topic}\nTarget keywords: ${keywords || "relevant industry terms"}` },
            ],
            { workspaceOwnerId: ownerId, userId: req.user._id, alreadyReservedCredit: true, taskType: "seo", agentName: "seo_agent", json: true, max_tokens: 650, temperature: 0.5 }
        );
        let seo = {};
        try { seo = result.parsed || parseJsonLenient(result.content); } catch { seo = { longDescription: result.content }; }
        if (!seo || (!seo.title && !seo.longDescription)) {
            await releaseAiCredits(reservation.ledgerId, "SEO returned empty payload");
            return res.status(502).json({ success: false, message: "SEO assistant produced no output; credits not deducted." });
        }
        await commitAiCredits(reservation.ledgerId);
        res.json({ success: true, platform, seo, creditsCharged: reservation.cost, provider: result.provider, model: result.modelUsed });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// Weekly content planner (creates plan output ONLY; never auto-publishes)
router.post("/weekly-plan", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    let reservation = null;
    try {
        const niche = String(req.body.niche || "").trim();
        const goal = String(req.body.goal || "Audience growth and clear brand messaging").trim();
        const platforms = Array.isArray(req.body.platforms) && req.body.platforms.length
            ? req.body.platforms.join(", ")
            : "linkedin, instagram, facebook";
        if (!niche) return res.status(400).json({ success: false, message: "niche is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({ workspaceOwnerId: ownerId, userId: req.user._id, operation: "weekly_plan" });
        if (!reservation.allowed) {
            return res.status(402).json({ success: false, code: "QUOTA_EXCEEDED", window: reservation.window, message: "AI credit quota reached." });
        }

        const result = await generateCompletion(
            [
                {
                    role: "system",
                    content: 'Create a 7-day social content plan as JSON: {"days":[{"day":"Monday","platform":"linkedin","format":"text","hook":"...","captionIdea":"...","cta":"..."}]}.',
                },
                { role: "user", content: `Niche/Brand: ${niche}\nGoal: ${goal}\nPlatforms: ${platforms}` },
            ],
            { workspaceOwnerId: ownerId, userId: req.user._id, alreadyReservedCredit: true, taskType: "planning", agentName: "planning_agent", json: true, max_tokens: 1400, temperature: 0.7 }
        );
        let plan = { days: [] };
        try { plan = result.parsed || parseJsonLenient(result.content); } catch { plan = { raw: result.content, days: [] }; }
        await commitAiCredits(reservation.ledgerId);
        res.json({
            success: true,
            plan,
            creditsCharged: reservation.cost,
            approvalNotice: "Generated plan items are ideas only and require human approval before scheduling or publishing.",
            provider: result.provider,
            model: result.modelUsed,
        });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
