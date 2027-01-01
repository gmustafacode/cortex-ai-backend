import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import AiAdRecommendation from "../models/aiAdRecommendation.model.js";
import AdvertisingExperiment from "../models/advertisingExperiment.model.js";
import AdvertisingCompetitorIntel from "../models/advertisingCompetitorIntel.model.js";
import AdvertisingAutomationRule from "../models/advertisingAutomationRule.model.js";
import AdvertisingRuleExecution from "../models/advertisingRuleExecution.model.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";
import {
    runAiMarketingAnalysis,
    computeExperimentSignificance,
    fetchMetaAdLibrarySnapshot,
    executeWorkspaceKillSwitch,
    evaluateSafetyGatedAutomationRules,
    getSeparateAdSpendLedger,
} from "../ads/services/adsIntelligence.service.js";

const router = express.Router();
router.use(authMiddleware);

// ─── Stage 20 (Phase 11): Data-Backed AI Marketing Analyst ─────────────────
router.get("/ai-analyst/recommendations", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const recommendations = await AiAdRecommendation.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(100).lean();
        res.json({ success: true, recommendations });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/ai-analyst/analyze", authorizePermissions(PERMISSIONS.ai.generate), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const result = await runAiMarketingAnalysis({ workspaceOwnerId: ownerId });
        res.status(201).json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/ai-analyst/:id/decide", authorizePermissions(PERMISSIONS.ads.spendApprove), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const decision = String(req.body?.decision || "").toLowerCase();
        if (!["approved", "rejected", "dismissed"].includes(decision)) {
            return res.status(400).json({ success: false, message: "Decision must be approved, rejected, or dismissed." });
        }
        const rec = await AiAdRecommendation.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!rec) return res.status(404).json({ success: false, message: "Recommendation not found." });

        if (decision === "approved" && rec.requiresSpendConfirmation && req.body?.spendConfirmed !== true) {
            return res.status(400).json({
                success: false,
                code: "SPEND_CONFIRMATION_REQUIRED",
                message: "Recommendations altering ad budget require explicit spendConfirmed=true approval.",
            });
        }

        rec.status = decision;
        rec.decidedByUserId = String(req.user._id);
        rec.decidedAt = new Date();
        rec.decisionNote = String(req.body?.note || "").trim();
        await rec.save();

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: `ai_recommendation.${decision}`,
            entityType: "campaign",
            entityId: String(rec.campaignId || rec._id),
            provider: rec.provider,
            financialImpact: Boolean(rec.requiresSpendConfirmation),
        });

        res.json({ success: true, recommendation: rec });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Stage 21 (Phase 12): A/B Experiments ────────────────────────────────────
router.get("/experiments", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const experiments = await AdvertisingExperiment.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
        res.json({ success: true, experiments });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/experiments", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const body = req.body || {};
        if (!body.name || !String(body.name).trim()) {
            return res.status(400).json({ success: false, message: "Experiment name is required." });
        }
        const control = body.control || { label: "Control A", impressions: 0, clicks: 0, conversions: 0, spend: 0 };
        const variant = body.variant || { label: "Variant B", impressions: 0, clicks: 0, conversions: 0, spend: 0 };
        const primaryMetric = body.primaryMetric === "conversion_rate" ? "conversion_rate" : "ctr";
        const statisticalResult = computeExperimentSignificance({ control, variant, primaryMetric });

        const experiment = await AdvertisingExperiment.create({
            workspaceOwnerId: ownerId,
            provider: String(body.provider || "meta_ads").toLowerCase(),
            name: String(body.name).trim(),
            hypothesis: String(body.hypothesis || ""),
            variableTested: body.variableTested || "creative",
            primaryMetric,
            control,
            variant,
            status: body.status || "running",
            statisticalResult,
            startedAt: new Date(),
        });
        res.status(201).json({ success: true, experiment });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.patch("/experiments/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const exp = await AdvertisingExperiment.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!exp) return res.status(404).json({ success: false, message: "Experiment not found." });

        if (req.body?.control) exp.control = { ...exp.control.toObject(), ...req.body.control };
        if (req.body?.variant) exp.variant = { ...exp.variant.toObject(), ...req.body.variant };
        if (req.body?.status) exp.status = req.body.status;
        exp.statisticalResult = computeExperimentSignificance({
            control: exp.control,
            variant: exp.variant,
            primaryMetric: exp.primaryMetric,
        });
        await exp.save();
        res.json({ success: true, experiment: exp });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Stage 22 (Phase 13): Competitor Ad Transparency Intelligence ────────────
router.get("/competitors-intel", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const items = await AdvertisingCompetitorIntel.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean();
        res.json({
            success: true,
            items,
            officialLibraries: {
                metaAdLibrary: "https://www.facebook.com/ads/library/",
                googleAdsTransparency: "https://adstransparency.google.com/",
                linkedinAdLibrary: "https://www.linkedin.com/ad-library/",
                tiktokCommercialLibrary: "https://library.tiktok.com/ads",
            },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/competitors-intel/meta-library-search", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const searchTerms = String(req.body?.searchTerms || "").trim();
        if (!searchTerms) return res.status(400).json({ success: false, message: "searchTerms is required." });
        const ads = await fetchMetaAdLibrarySnapshot({
            workspaceOwnerId: ownerId,
            searchTerms,
            country: String(req.body?.country || "US").toUpperCase(),
            adActiveStatus: String(req.body?.adActiveStatus || "ACTIVE"),
        });
        res.json({ success: true, ads });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code || "AD_LIBRARY_FAILED", message: err.message });
    }
});

router.post("/competitors-intel", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const body = req.body || {};
        if (!body.advertiserName) return res.status(400).json({ success: false, message: "advertiserName is required." });
        const item = await AdvertisingCompetitorIntel.create({
            workspaceOwnerId: ownerId,
            advertiserName: String(body.advertiserName).trim(),
            pageOrDomain: String(body.pageOrDomain || ""),
            platform: body.platform || "manual_verified",
            country: String(body.country || "US").toUpperCase(),
            adSnapshotUrl: String(body.adSnapshotUrl || ""),
            externalArchiveId: body.externalArchiveId || null,
            observedCopy: String(body.observedCopy || ""),
            observedCta: String(body.observedCta || ""),
            aiPositioningSummary: String(body.aiPositioningSummary || ""),
        });
        res.status(201).json({ success: true, item });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

// ─── Stage 23 (Phase 14): Safety-Gated Automation & Workspace Kill Switch ──
router.get("/automation/rules", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [rules, executions] = await Promise.all([
            AdvertisingAutomationRule.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).lean(),
            AdvertisingRuleExecution.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(50).lean(),
        ]);
        res.json({ success: true, rules, executions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/automation/rules", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const body = req.body || {};
        if (!body.name || !body.metric || body.threshold === undefined) {
            return res.status(400).json({ success: false, message: "Rule name, metric, and threshold are required." });
        }
        // Mandatory human approval for budget-increasing rules
        const requireHumanApproval = body.action === "queue_budget_increase" ? true : body.requireHumanApproval !== false;
        const rule = await AdvertisingAutomationRule.create({
            workspaceOwnerId: ownerId,
            name: String(body.name).trim(),
            provider: String(body.provider || "all").toLowerCase(),
            campaignId: body.campaignId || null,
            metric: body.metric,
            operator: body.operator || "gt",
            threshold: Number(body.threshold),
            action: body.action || "alert_only",
            requireHumanApproval,
            cooldownHours: Math.max(1, Number(body.cooldownHours) || 12),
            isEnabled: body.isEnabled !== false,
        });
        res.status(201).json({ success: true, rule });
    } catch (err) {
        res.status(400).json({ success: false, message: err.message });
    }
});

router.post("/automation/evaluate", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const executions = await evaluateSafetyGatedAutomationRules({ workspaceOwnerId: ownerId, dryRun: Boolean(req.body?.dryRun) });
        res.json({ success: true, triggeredCount: executions.length, executions });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.post("/kill-switch", authorizePermissions(PERMISSIONS.ads.publish), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const result = await executeWorkspaceKillSwitch({
            workspaceOwnerId: ownerId,
            actorUser: req.user,
            reason: String(req.body?.reason || "Manual emergency stop triggered in workspace"),
        });
        res.json({ success: true, ...result });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Stage 25 (Phase 16): Separate Ad Spend vs SaaS Billing Ledger ───────────
router.get("/spend-ledger", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const ledger = await getSeparateAdSpendLedger({ workspaceOwnerId: ownerId });
        res.json({ success: true, ...ledger });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
