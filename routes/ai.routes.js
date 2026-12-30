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
import { generateCompletion, getConfiguredProviders } from "../services/aiProvider.service.js";
import { reserveAiCredits, commitAiCredits, releaseAiCredits } from "../services/quota.service.js";

const router = express.Router();

router.get("/providers", authMiddleware, (_req, res) => {
    res.json({ success: true, providers: getConfiguredProviders() });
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
            { workspaceOwnerId: ownerId, json: true, max_tokens: 300, temperature: 0.6 }
        );
        let hashtags = [];
        try {
            const parsed = JSON.parse(result.content);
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
            { workspaceOwnerId: ownerId, json: true, max_tokens: 650, temperature: 0.5 }
        );
        let seo = {};
        try { seo = JSON.parse(result.content); } catch { seo = { longDescription: result.content }; }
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
            { workspaceOwnerId: ownerId, json: true, max_tokens: 1400, temperature: 0.7 }
        );
        let plan = { days: [] };
        try { plan = JSON.parse(result.content); } catch { plan = { raw: result.content, days: [] }; }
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
