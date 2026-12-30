import {
    moderateContent,
    runIntelligenceLayer,
    processBatch,
    suggestTopics,
    refineContent,
    validateGeneratedContent,
} from "../services/ai.service.js";
import AILog from "../models/aiLog.model.js";
import { reserveAiCredits, commitAiCredits, releaseAiCredits } from "../services/quota.service.js";
import { resolveWorkspaceOwnerId } from "../lib/rbac.js";

// POST /api/ai/generate
export const generatePostContent = async (req, res) => {
    let reservation = null;
    try {
        const { topic, platform = "linkedin", audience, tone, postType } = req.body;
        if (!topic) return res.status(400).json({ success: false, message: "topic is required" });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const platforms = Array.isArray(platform) ? platform : [platform];
        const operation = platforms.length > 1 ? "multi_platform_package" : "basic_caption";
        reservation = await reserveAiCredits({
            workspaceOwnerId: ownerId,
            userId: req.userId,
            operation,
            platformCount: platforms.length,
        });
        if (!reservation.allowed) {
            return res.status(402).json({
                success: false,
                code: "QUOTA_EXCEEDED",
                window: reservation.window,
                message: `AI credit quota exhausted (${reservation.window}: ${reservation.used}/${reservation.limit}).`,
            });
        }

        const result = await runIntelligenceLayer(req.userId, topic, audience, tone, postType, platform);
        if (!result?.rawContent || !result.rawContent.trim()) {
            await releaseAiCredits(reservation.ledgerId, "AI returned empty content");
            return res.status(502).json({ success: false, message: "AI returned no usable content; credits were not deducted." });
        }

        await commitAiCredits(reservation.ledgerId);
        const qualityCheck = validateGeneratedContent(result.rawContent, platforms[0]);

        res.status(200).json({
            success: true,
            content: result.rawContent,
            text: result.rawContent,
            platformContent: result.platformContent,
            safety: result.safetyStatus,
            qualityCheck,
            creditsCharged: reservation.cost,
            analytics: result.analytics,
            feedback: result.feedbackPrompt
        });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        console.error("[AI Generate Error]:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/ai/suggest-topics
export const suggestAiTopics = async (req, res) => {
    let reservation = null;
    try {
        const { niche = "Technology & AI", count = 5 } = req.body;
        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({ workspaceOwnerId: ownerId, userId: req.userId, operation: "topic_suggestions" });
        if (!reservation.allowed) {
            return res.status(402).json({ success: false, code: "QUOTA_EXCEEDED", window: reservation.window, message: "AI credit quota reached." });
        }
        const topics = await suggestTopics(niche, count);
        if (!Array.isArray(topics) || topics.length === 0) {
            await releaseAiCredits(reservation.ledgerId, "No topics returned");
            return res.status(502).json({ success: false, message: "Could not suggest topics." });
        }
        await commitAiCredits(reservation.ledgerId);
        res.status(200).json({ success: true, topics, creditsCharged: reservation.cost });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        console.error("[AI Suggest Topics Error]:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/ai/refine
export const refinePostContent = async (req, res) => {
    let reservation = null;
    try {
        const { content, action = "hook", instruction = "" } = req.body;
        if (!content) return res.status(400).json({ success: false, message: "content is required" });

        const ownerId = resolveWorkspaceOwnerId(req.user);
        reservation = await reserveAiCredits({ workspaceOwnerId: ownerId, userId: req.userId, operation: "refine_copy" });
        if (!reservation.allowed) {
            return res.status(402).json({ success: false, code: "QUOTA_EXCEEDED", window: reservation.window, message: "AI credit quota reached." });
        }

        const refined = await refineContent(content, action, instruction);
        if (!refined || !refined.trim()) {
            await releaseAiCredits(reservation.ledgerId, "AI refine produced empty output");
            return res.status(502).json({ success: false, message: "No refined content produced." });
        }
        await commitAiCredits(reservation.ledgerId);
        res.status(200).json({ success: true, content: refined, text: refined, creditsCharged: reservation.cost });
    } catch (err) {
        if (reservation?.ledgerId) await releaseAiCredits(reservation.ledgerId, err.message).catch(() => {});
        console.error("[AI Refine Error]:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/ai/moderate
export const moderatePostContent = async (req, res) => {
    try {
        const { content, platforms } = req.body;
        if (!content) return res.status(400).json({ success: false, message: "content is required" });
        const result = await moderateContent(content, platforms);
        const isSafe = result.isSafe ?? result.safe ?? true;
        res.status(200).json({
            success: true,
            safe: isSafe,
            isSafe: isSafe,
            flags: result.flags || [],
            score: result.score ?? 95,
            optimizedText: result.optimizedText || content,
            ...result
        });
    } catch (err) {
        console.error("[AI Moderate Error]:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// POST /api/ai/batch
export const runAiBatch = async (req, res) => {
    try {
        const { batchSize = 10 } = req.body;
        const stats = await processBatch(batchSize);
        res.status(200).json({ success: true, stats });
    } catch (err) {
        console.error("[AI Batch Error]:", err);
        res.status(500).json({ success: false, message: err.message });
    }
};

// GET /api/ai/logs
export const getAiLogs = async (req, res) => {
    try {
        const logs = await AILog.find({ userId: req.userId }).sort({ createdAt: -1 }).limit(50).lean();
        res.status(200).json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
};
