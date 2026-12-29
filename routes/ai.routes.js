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
    try {
        const topic = String(req.body.topic || "").trim();
        const platform = String(req.body.platform || "instagram").toLowerCase();
        const count = Math.min(20, Math.max(3, Number(req.body.count) || 10));
        if (!topic) return res.status(400).json({ success: false, message: "topic is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const result = await generateCompletion(
            [
                { role: "system", content: `Return JSON {"hashtags":["#tag1",...]} with ${count} relevant, high-reach and niche hashtags for ${platform}. No spaces inside tags.` },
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
        res.json({ success: true, hashtags, provider: result.provider, model: result.modelUsed });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// SEO description / product copy
router.post("/seo", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const topic = String(req.body.topic || "").trim();
        const keywords = Array.isArray(req.body.keywords) ? req.body.keywords.join(", ") : String(req.body.keywords || "");
        if (!topic) return res.status(400).json({ success: false, message: "topic is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const result = await generateCompletion(
            [
                { role: "system", content: 'Return JSON {"title":"<=60 chars","metaDescription":"<=155 chars","longDescription":"2-3 concise sentences"} optimized for search.' },
                { role: "user", content: `Subject: ${topic}\nTarget keywords: ${keywords || "relevant industry terms"}` },
            ],
            { workspaceOwnerId: ownerId, json: true, max_tokens: 450, temperature: 0.5 }
        );
        let seo = {};
        try { seo = JSON.parse(result.content); } catch { seo = { longDescription: result.content }; }
        res.json({ success: true, seo, provider: result.provider, model: result.modelUsed });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

// Weekly content planner (creates plan output ONLY; never auto-publishes)
router.post("/weekly-plan", authMiddleware, authorizePermissions(PERMISSIONS.content.create), async (req, res) => {
    try {
        const niche = String(req.body.niche || "").trim();
        const goal = String(req.body.goal || "Audience growth and engagement").trim();
        const platforms = Array.isArray(req.body.platforms) && req.body.platforms.length
            ? req.body.platforms.join(", ")
            : "linkedin, instagram, x";
        if (!niche) return res.status(400).json({ success: false, message: "niche is required." });

        const ownerId = resolveWorkspaceOwnerId(req.user);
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
        res.json({
            success: true,
            plan,
            approvalNotice: "Generated plan items are ideas only and require human approval before scheduling or publishing.",
            provider: result.provider,
            model: result.modelUsed,
        });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
