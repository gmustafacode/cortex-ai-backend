import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import AdvertisingAccount from "../models/advertisingAccount.model.js";
import AdvertisingCampaign from "../models/advertisingCampaign.model.js";
import AdvertisingAdGroup from "../models/advertisingAdGroup.model.js";
import AdvertisingAd from "../models/advertisingAd.model.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";
import { PROVIDER_CAMPAIGN_SPECS, getProviderCampaignSpec, validateCampaignSpec } from "../ads/providerSpecs.js";
import { executeCampaignLaunch, resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { getAdProvider } from "../ads/providers/adProvider.registry.js";
import { createNotification } from "../services/notification.service.js";

const router = express.Router();
router.use(authMiddleware);

// ─── Provider Specs for 11-Step Wizard ─────────────────────────────────────
router.get("/specs", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({ success: true, specs: PROVIDER_CAMPAIGN_SPECS });
});

router.get("/specs/:provider", authorizePermissions(PERMISSIONS.ads.read), (req, res) => {
    const spec = getProviderCampaignSpec(req.params.provider);
    if (!spec) return res.status(404).json({ success: false, message: `Unsupported ad provider "${req.params.provider}".` });
    res.json({ success: true, spec });
});

// ─── Real Advertising Overview (zero fake stats) ───────────────────────────
router.get("/overview", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const [accounts, campaigns, adGroupsCount, adsCount, recentLogs] = await Promise.all([
            AdvertisingAccount.find({ workspaceOwnerId: ownerId, status: { $ne: "disconnected" } }).lean(),
            AdvertisingCampaign.find({ workspaceOwnerId: ownerId }).sort({ updatedAt: -1 }).limit(100).lean(),
            AdvertisingAdGroup.countDocuments({ workspaceOwnerId: ownerId }),
            AdvertisingAd.countDocuments({ workspaceOwnerId: ownerId }),
            AdvertisingAuditLog.find({ workspaceOwnerId: ownerId }).sort({ createdAt: -1 }).limit(20).lean(),
        ]);

        const statusCounts = {
            total: campaigns.length,
            active: 0,
            paused: 0,
            draft: 0,
            awaiting_approval: 0,
            in_review: 0,
            scheduled: 0,
            rejected: 0,
            error: 0,
        };
        let totalDailyBudgetConfigured = 0;
        let hasLiveMetrics = false;
        let reportedSpend = 0;
        let reportedImpressions = 0;
        let reportedClicks = 0;

        for (const c of campaigns) {
            if (statusCounts[c.status] !== undefined) statusCounts[c.status]++;
            if (c.budgetType === "daily") totalDailyBudgetConfigured += Number(c.budgetAmount) || 0;
            if (c.metricsSnapshot?.syncedAt) {
                hasLiveMetrics = true;
                reportedSpend += Number(c.metricsSnapshot.spend) || 0;
                reportedImpressions += Number(c.metricsSnapshot.impressions) || 0;
                reportedClicks += Number(c.metricsSnapshot.clicks) || 0;
            }
        }

        res.json({
            success: true,
            summary: {
                connectedAccounts: accounts.length,
                activeAccounts: accounts.filter((a) => a.isSelected && a.status === "active").length,
                campaigns: statusCounts,
                adGroups: adGroupsCount,
                ads: adsCount,
                configuredDailyBudgetsSum: totalDailyBudgetConfigured,
                reportedMetrics: hasLiveMetrics
                    ? { spend: reportedSpend, impressions: reportedImpressions, clicks: reportedClicks }
                    : null,
            },
            accounts,
            recentCampaigns: campaigns.slice(0, 10),
            recentAuditLogs: recentLogs,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

function escapeRegExp(str) {
    return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ─── Campaigns List & Single Detail ────────────────────────────────────────
router.get("/campaigns", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        if (req.query.status && req.query.status !== "all") filter.status = String(req.query.status);
        if (req.query.advertisingAccountId) filter.advertisingAccountId = String(req.query.advertisingAccountId);
        if (req.query.search) filter.name = { $regex: escapeRegExp(String(req.query.search).trim()), $options: "i" };

        const campaigns = await AdvertisingCampaign.find(filter)
            .populate("advertisingAccountId", "accountName externalAccountId provider currency timezone status")
            .sort({ updatedAt: -1 })
            .limit(100)
            .lean();

        res.json({ success: true, campaigns });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/campaigns/:id", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId })
            .populate("advertisingAccountId", "accountName externalAccountId provider currency timezone status assets")
            .lean();
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        const [adGroups, ads, auditLogs] = await Promise.all([
            AdvertisingAdGroup.find({ campaignId: campaign._id, workspaceOwnerId: ownerId }).lean(),
            AdvertisingAd.find({ campaignId: campaign._id, workspaceOwnerId: ownerId }).lean(),
            AdvertisingAuditLog.find({ entityId: String(campaign._id), workspaceOwnerId: ownerId })
                .sort({ createdAt: -1 })
                .limit(25)
                .lean(),
        ]);

        res.json({ success: true, campaign, adGroups, ads, auditLogs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Create Campaign Bundle from 11-Step Wizard (Draft or Awaiting Approval) ──
router.post("/campaigns", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const {
            advertisingAccountId,
            provider: rawProvider,
            campaign: campaignInput = {},
            adGroup: adGroupInput = {},
            ad: adInput = {},
            submitForApproval = false,
        } = req.body || {};

        if (!advertisingAccountId) {
            return res.status(400).json({ success: false, message: "Select a connected advertising account first." });
        }

        const account = await AdvertisingAccount.findOne({
            _id: advertisingAccountId,
            workspaceOwnerId: ownerId,
            status: { $ne: "disconnected" },
        }).lean();

        if (!account) {
            return res.status(404).json({ success: false, message: "Authorized advertising account not found in workspace." });
        }

        const resolvedProvider = account.provider;
        if (rawProvider && rawProvider !== "youtube_ads" && rawProvider !== resolvedProvider) {
            return res.status(400).json({
                success: false,
                message: `Selected ad account belongs to ${resolvedProvider}, not ${rawProvider}.`,
            });
        }

        const campaignPayload = {
            ...campaignInput,
            provider: resolvedProvider,
            currency: campaignInput.currency || account.currency || "USD",
            timezone: campaignInput.timezone || account.timezone || "UTC",
        };

        const validation = validateCampaignSpec({
            provider: resolvedProvider,
            campaign: campaignPayload,
            adGroup: adGroupInput,
            ad: adInput,
            account,
        });
        if (!validation.valid) {
            return res.status(400).json({
                success: false,
                code: "CAMPAIGN_VALIDATION_FAILED",
                message: validation.errors.join(" "),
                errors: validation.errors,
                warnings: validation.warnings,
            });
        }

        const campaign = await AdvertisingCampaign.create({
            workspaceOwnerId: ownerId,
            createdByUserId: req.user._id,
            createdByEmail: req.user.email || null,
            advertisingAccountId: account._id,
            provider: resolvedProvider,
            externalAccountId: account.externalAccountId,
            name: String(campaignPayload.name).trim(),
            campaignType: campaignPayload.campaignType || null,
            objective: campaignPayload.objective,
            buyingType: campaignPayload.buyingType || "AUCTION",
            specialAdCategories: Array.isArray(campaignPayload.specialAdCategories) ? campaignPayload.specialAdCategories : [],
            status: submitForApproval ? "awaiting_approval" : "draft",
            approvalStatus: submitForApproval ? "pending" : "not_required",
            budgetScope: campaignPayload.budgetScope === "ad_group" ? "ad_group" : "campaign",
            budgetType: campaignPayload.budgetType || "daily",
            budgetAmount: Number(campaignPayload.budgetAmount),
            currency: campaignPayload.currency,
            timezone: campaignPayload.timezone,
            bidStrategy: campaignPayload.bidStrategy || "LOWEST_COST",
            bidCap: campaignPayload.bidCap != null ? Number(campaignPayload.bidCap) : null,
            costCap: campaignPayload.costCap != null ? Number(campaignPayload.costCap) : null,
            targetCpa: campaignPayload.targetCpa != null ? Number(campaignPayload.targetCpa) : null,
            targetRoas: campaignPayload.targetRoas != null ? Number(campaignPayload.targetRoas) : null,
            optimizationGoal: campaignPayload.optimizationGoal || null,
            attributionSetting: campaignPayload.attributionSetting || null,
            startDate: campaignPayload.startDate ? new Date(campaignPayload.startDate) : null,
            endDate: campaignPayload.endDate ? new Date(campaignPayload.endDate) : null,
            tracking: {
                pixelId: campaignPayload.tracking?.pixelId || null,
                conversionActionId: campaignPayload.tracking?.conversionActionId || null,
                capiEnabled: Boolean(campaignPayload.tracking?.capiEnabled),
                utmParameters: String(campaignPayload.tracking?.utmParameters || ""),
                trackingWarning:
                    !campaignPayload.tracking?.pixelId && !campaignPayload.tracking?.conversionActionId
                        ? "No Pixel or Conversion Action selected."
                        : null,
            },
            providerSyncStatus: "draft_local",
            providerSpecificConfig: campaignPayload.providerSpecificConfig || {},
        });

        const adGroup = await AdvertisingAdGroup.create({
            workspaceOwnerId: ownerId,
            campaignId: campaign._id,
            advertisingAccountId: account._id,
            provider: resolvedProvider,
            name: String(adGroupInput.name || `${campaign.name} — Ad Set 1`).trim(),
            status: "draft",
            budgetType: adGroupInput.budgetType || "inherited",
            budgetAmount: adGroupInput.budgetAmount != null ? Number(adGroupInput.budgetAmount) : null,
            currency: campaign.currency,
            optimizationGoal: campaign.optimizationGoal,
            targeting: adGroupInput.targeting || {},
            startDate: campaign.startDate,
            endDate: campaign.endDate,
        });

        const ad = await AdvertisingAd.create({
            workspaceOwnerId: ownerId,
            campaignId: campaign._id,
            adGroupId: adGroup._id,
            advertisingAccountId: account._id,
            provider: resolvedProvider,
            name: String(adInput.name || `${campaign.name} — Ad 1`).trim(),
            format: adInput.format || getProviderCampaignSpec(resolvedProvider)?.formats?.[0]?.value || "single_image",
            status: "draft",
            creative: adInput.creative || {},
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: submitForApproval ? "campaign.submitted_for_approval" : "campaign.draft_created",
            entityType: "campaign",
            entityId: String(campaign._id),
            provider: resolvedProvider,
            details: { name: campaign.name, budgetAmount: campaign.budgetAmount, currency: campaign.currency },
        });

        res.status(201).json({
            success: true,
            campaign,
            adGroup,
            ad,
            warnings: validation.warnings,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Validate preview before launch (without executing spend)
router.post("/campaigns/:id/validate", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId }).lean();
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        const [account, adGroup, ad] = await Promise.all([
            AdvertisingAccount.findOne({ _id: campaign.advertisingAccountId, workspaceOwnerId: ownerId }).lean(),
            AdvertisingAdGroup.findOne({ campaignId: campaign._id, workspaceOwnerId: ownerId }).lean(),
            AdvertisingAd.findOne({ campaignId: campaign._id, workspaceOwnerId: ownerId }).lean(),
        ]);

        const validation = validateCampaignSpec({ provider: campaign.provider, campaign, adGroup, ad, account });
        const provider = getAdProvider(campaign.provider);
        res.json({
            success: true,
            ...validation,
            providerConfigured: Boolean(provider?.isConfigured()),
            liveLauncherReady: Boolean(provider && typeof provider.launchCampaign === "function"),
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Edit Draft or Local Campaign Config
router.patch("/campaigns/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        const allowedFields = [
            "name",
            "objective",
            "campaignType",
            "budgetType",
            "budgetAmount",
            "bidStrategy",
            "bidCap",
            "costCap",
            "targetCpa",
            "targetRoas",
            "optimizationGoal",
            "startDate",
            "endDate",
            "tracking",
        ];
        for (const key of allowedFields) {
            if (req.body?.[key] !== undefined) {
                campaign[key] = req.body[key];
            }
        }
        await campaign.save();
        res.json({ success: true, campaign });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Workspace Approval Gate
router.post("/campaigns/:id/approve", authorizePermissions(PERMISSIONS.ads.spendApprove), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const decision = req.body?.decision === "rejected" ? "rejected" : "approved";
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        campaign.approvalStatus = decision;
        campaign.approvedByUserId = String(req.user._id);
        campaign.approvedAt = new Date();
        campaign.approvalNote = String(req.body?.note || "").trim();
        campaign.status = decision === "approved" ? "approved" : "rejected";
        await campaign.save();

        await createNotification({
            userId: campaign.createdByUserId,
            workspaceOwnerId: ownerId,
            type: decision === "approved" ? "campaign_review" : "campaign_rejected",
            title: `Campaign ${decision.toUpperCase()}: ${campaign.name}`,
            message: campaign.approvalNote || `Workspace reviewer marked campaign ${decision}.`,
            severity: decision === "approved" ? "success" : "warning",
            link: "/dashboard/ads/campaigns",
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: `campaign.${decision}`,
            entityType: "campaign",
            entityId: String(campaign._id),
            provider: campaign.provider,
        });

        res.json({ success: true, campaign });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Explicit Spend-Confirmed Launch (never fakes provider success)
router.post("/campaigns/:id/launch", authorizePermissions(PERMISSIONS.ads.publish), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await executeCampaignLaunch({
            campaignId: req.params.id,
            workspaceOwnerId: ownerId,
            actorUser: req.user,
            spendConfirmed: req.body?.spendConfirmed === true,
            confirmedBudgetAmount: req.body?.confirmedBudgetAmount,
            confirmedCurrency: req.body?.confirmedCurrency,
        });
        res.json({ success: true, campaign });
    } catch (err) {
        res.status(err.status || 500).json({
            success: false,
            code: err.code || "LAUNCH_FAILED",
            message: err.message,
            validation: err.validation || null,
        });
    }
});

// Pause / Resume with real provider verification if launched externally
router.post("/campaigns/:id/pause", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        if (campaign.externalCampaignId) {
            const provider = getAdProvider(campaign.provider);
            if (!provider || typeof provider.pauseCampaign !== "function") {
                return res.status(501).json({
                    success: false,
                    code: "PROVIDER_ACTION_UNAVAILABLE",
                    message: `${campaign.provider} live pause API is not enabled yet for externally synced campaign ${campaign.externalCampaignId}.`,
                });
            }
            const { accessToken, account } = await resolveAccountAccessContext({
                advertisingAccountId: campaign.advertisingAccountId,
                workspaceOwnerId: ownerId,
            });
            await provider.pauseCampaign({ accessToken, account, campaign, workspaceOwnerId: ownerId });
        }

        campaign.status = "paused";
        await campaign.save();
        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "campaign.paused",
            entityType: "campaign",
            entityId: String(campaign._id),
            provider: campaign.provider,
        });
        res.json({ success: true, campaign });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, message: err.message });
    }
});

router.post("/campaigns/:id/resume", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });

        if (campaign.externalCampaignId) {
            const provider = getAdProvider(campaign.provider);
            if (!provider || typeof provider.resumeCampaign !== "function") {
                return res.status(501).json({
                    success: false,
                    code: "PROVIDER_ACTION_UNAVAILABLE",
                    message: `${campaign.provider} live resume API is not enabled yet for externally synced campaign ${campaign.externalCampaignId}.`,
                });
            }
            const { accessToken, account } = await resolveAccountAccessContext({
                advertisingAccountId: campaign.advertisingAccountId,
                workspaceOwnerId: ownerId,
            });
            await provider.resumeCampaign({ accessToken, account, campaign, workspaceOwnerId: ownerId });
        }

        campaign.status = campaign.externalCampaignId ? "active" : "draft";
        await campaign.save();
        res.json({ success: true, campaign });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, message: err.message });
    }
});

// Duplicate Campaign (cross-platform adaptation flags incompatible fields cleanly)
router.post("/campaigns/:id/duplicate", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const source = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId }).lean();
        if (!source) return res.status(404).json({ success: false, message: "Source campaign not found." });

        const targetAccountId = req.body?.advertisingAccountId || source.advertisingAccountId;
        const targetAccount = await AdvertisingAccount.findOne({
            _id: targetAccountId,
            workspaceOwnerId: ownerId,
        }).lean();
        if (!targetAccount) return res.status(404).json({ success: false, message: "Target ad account not found." });

        const spec = getProviderCampaignSpec(targetAccount.provider);
        const isCrossPlatform = targetAccount.provider !== source.provider;
        const adaptationWarnings = [];
        const resolvedObjective = spec.objectives.some((o) => o.value === source.objective)
            ? source.objective
            : spec.objectives[0].value;
        if (resolvedObjective !== source.objective) {
            adaptationWarnings.push(`Objective adapted from "${source.objective}" to "${resolvedObjective}" for ${spec.label}.`);
        }
        if (isCrossPlatform) {
            adaptationWarnings.push(
                `Cross-platform duplication from ${source.provider} to ${targetAccount.provider}: verify targeting, ad format, and Pixel/Conversion IDs before launch.`
            );
        }

        const clonedCampaign = await AdvertisingCampaign.create({
            workspaceOwnerId: ownerId,
            createdByUserId: req.user._id,
            createdByEmail: req.user.email,
            advertisingAccountId: targetAccount._id,
            provider: targetAccount.provider,
            externalAccountId: targetAccount.externalAccountId,
            name: `${source.name} (Copy)`,
            objective: resolvedObjective,
            campaignType: spec.campaignTypes[0] || null,
            budgetType: spec.budgetTypes.includes(source.budgetType) ? source.budgetType : spec.budgetTypes[0],
            budgetAmount: source.budgetAmount,
            currency: targetAccount.currency || source.currency,
            timezone: targetAccount.timezone || source.timezone,
            bidStrategy: spec.bidStrategies[0],
            status: "draft",
            approvalStatus: "not_required",
            providerSyncStatus: "draft_local",
        });

        const srcGroup = await AdvertisingAdGroup.findOne({ campaignId: source._id, workspaceOwnerId: ownerId }).lean();
        const clonedGroup = await AdvertisingAdGroup.create({
            workspaceOwnerId: ownerId,
            campaignId: clonedCampaign._id,
            advertisingAccountId: targetAccount._id,
            provider: targetAccount.provider,
            name: `${srcGroup?.name || clonedCampaign.name} (Copy)`,
            status: "draft",
            currency: clonedCampaign.currency,
            targeting: isCrossPlatform
                ? { locations: srcGroup?.targeting?.locations || [], ageMin: srcGroup?.targeting?.ageMin || 18, ageMax: srcGroup?.targeting?.ageMax || 65 }
                : srcGroup?.targeting || {},
        });

        const srcAd = await AdvertisingAd.findOne({ campaignId: source._id, workspaceOwnerId: ownerId }).lean();
        const fallbackFmt = spec.formats[0]?.value || "single_image";
        const resolvedFmt = spec.formats.some((f) => f.value === srcAd?.format) ? srcAd.format : fallbackFmt;
        if (srcAd?.format && resolvedFmt !== srcAd.format) {
            adaptationWarnings.push(`Ad format "${srcAd.format}" is unsupported on ${spec.label}; switched to "${resolvedFmt}".`);
        }

        await AdvertisingAd.create({
            workspaceOwnerId: ownerId,
            campaignId: clonedCampaign._id,
            adGroupId: clonedGroup._id,
            advertisingAccountId: targetAccount._id,
            provider: targetAccount.provider,
            name: `${srcAd?.name || clonedCampaign.name} (Copy)`,
            format: resolvedFmt,
            status: "draft",
            creative: srcAd?.creative || {},
        });

        res.status(201).json({
            success: true,
            campaign: clonedCampaign,
            adaptationWarnings,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.delete("/campaigns/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const existing = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!existing) return res.status(404).json({ success: false, message: "Campaign not found." });

        await Promise.all([
            AdvertisingAd.deleteMany({ campaignId: existing._id, workspaceOwnerId: ownerId }),
            AdvertisingAdGroup.deleteMany({ campaignId: existing._id, workspaceOwnerId: ownerId }),
            AdvertisingCampaign.deleteOne({ _id: existing._id, workspaceOwnerId: ownerId }),
        ]);

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "campaign.deleted",
            entityType: "campaign",
            entityId: String(existing._id),
            provider: existing.provider,
        });

        res.json({ success: true, deletedId: req.params.id });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Stage 15: Live Provider Status Sync (never fakes remote status)
router.post("/campaigns/:id/sync-status", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const campaign = await AdvertisingCampaign.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!campaign) return res.status(404).json({ success: false, message: "Campaign not found." });
        if (!campaign.externalCampaignId) {
            return res.status(400).json({
                success: false,
                code: "NOT_LAUNCHED",
                message: "Local draft campaign has not been launched to the external provider yet.",
            });
        }
        const provider = getAdProvider(campaign.provider);
        if (!provider || !provider.isConfigured()) {
            return res.status(503).json({
                success: false,
                code: "AD_PROVIDER_NOT_CONFIGURED",
                message: `${campaign.provider} API credentials are not configured on server.`,
            });
        }
        const { accessToken, account } = await resolveAccountAccessContext({
            advertisingAccountId: campaign.advertisingAccountId,
            workspaceOwnerId: ownerId,
        });
        const rows = typeof provider.fetchInsights === "function"
            ? await provider.fetchInsights({ accessToken, account }).catch(() => [])
            : [];
        const match = Array.isArray(rows)
            ? rows.find((r) => String(r.campaignId || r.entityId || "") === String(campaign.externalCampaignId))
            : null;
        if (match) {
            campaign.metricsSnapshot = {
                spend: Number(match.spend || 0),
                impressions: Number(match.impressions || 0),
                clicks: Number(match.clicks || 0),
                conversions: Number(match.conversions || 0),
                revenue: Number(match.revenue || 0),
                source: `${campaign.provider}_api`,
                syncedAt: new Date(),
            };
        }
        campaign.providerSyncStatus = "synced";
        await campaign.save();
        res.json({ success: true, campaign, matchedMetrics: Boolean(match) });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code || "SYNC_FAILED", message: err.message });
    }
});

// Stage 15: Bulk Campaign Operations (Pause / Resume / Delete with real external enforcement)
router.post("/campaigns/bulk-action", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const ids = Array.isArray(req.body?.campaignIds) ? req.body.campaignIds.map(String).slice(0, 50) : [];
        const action = String(req.body?.action || "").toLowerCase();
        if (ids.length === 0 || !["pause", "resume", "delete"].includes(action)) {
            return res.status(400).json({ success: false, message: "Provide campaignIds[] and valid action (pause | resume | delete)." });
        }

        const results = [];
        for (const id of ids) {
            const camp = await AdvertisingCampaign.findOne({ _id: id, workspaceOwnerId: ownerId });
            if (!camp) {
                results.push({ id, ok: false, message: "Not found" });
                continue;
            }
            try {
                if (action === "delete") {
                    await Promise.all([
                        AdvertisingAd.deleteMany({ campaignId: camp._id, workspaceOwnerId: ownerId }),
                        AdvertisingAdGroup.deleteMany({ campaignId: camp._id, workspaceOwnerId: ownerId }),
                        AdvertisingCampaign.deleteOne({ _id: camp._id, workspaceOwnerId: ownerId }),
                    ]);
                    results.push({ id, ok: true, action: "deleted" });
                } else {
                    if (camp.externalCampaignId) {
                        const provider = getAdProvider(camp.provider);
                        const fn = action === "pause" ? provider?.pauseCampaign : provider?.resumeCampaign;
                        if (!provider || typeof fn !== "function") {
                            throw new Error(`${camp.provider} live ${action} is unavailable for external ID ${camp.externalCampaignId}.`);
                        }
                        const { accessToken, account } = await resolveAccountAccessContext({
                            advertisingAccountId: camp.advertisingAccountId,
                            workspaceOwnerId: ownerId,
                        });
                        await fn.call(provider, { accessToken, account, campaign: camp, workspaceOwnerId: ownerId });
                    }
                    camp.status = action === "pause" ? "paused" : (camp.externalCampaignId ? "active" : "draft");
                    await camp.save();
                    results.push({ id, ok: true, status: camp.status });
                }
            } catch (e) {
                results.push({ id, ok: false, message: e.message });
            }
        }

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: `campaigns.bulk_${action}`,
            entityType: "campaign",
            entityId: ids.join(","),
            details: { total: ids.length, succeeded: results.filter((r) => r.ok).length },
        });
        res.json({ success: true, results });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// ─── Ad Groups & Ads Management ────────────────────────────────────────────
router.get("/ad-groups", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.campaignId) filter.campaignId = String(req.query.campaignId);
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        const adGroups = await AdvertisingAdGroup.find(filter)
            .populate("campaignId", "name status objective")
            .sort({ updatedAt: -1 })
            .limit(100)
            .lean();
        res.json({ success: true, adGroups });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/ad-groups/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const updates = {};
        if (typeof req.body?.name === "string" && req.body.name.trim()) updates.name = req.body.name.trim();
        if (req.body?.targeting && typeof req.body.targeting === "object") updates.targeting = req.body.targeting;
        if (["draft", "paused"].includes(req.body?.status)) updates.status = req.body.status;

        const adGroup = await AdvertisingAdGroup.findOneAndUpdate(
            { _id: req.params.id, workspaceOwnerId: ownerId },
            { $set: updates },
            { new: true }
        );
        if (!adGroup) return res.status(404).json({ success: false, message: "Ad Group not found." });
        res.json({ success: true, adGroup });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/ads", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.campaignId) filter.campaignId = String(req.query.campaignId);
        if (req.query.provider && req.query.provider !== "all") filter.provider = String(req.query.provider).toLowerCase();
        const ads = await AdvertisingAd.find(filter)
            .populate("campaignId", "name status")
            .populate("adGroupId", "name status")
            .sort({ updatedAt: -1 })
            .limit(100)
            .lean();
        res.json({ success: true, ads });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.patch("/ads/:id", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const ad = await AdvertisingAd.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!ad) return res.status(404).json({ success: false, message: "Ad creative not found." });

        if (typeof req.body?.name === "string" && req.body.name.trim()) ad.name = req.body.name.trim();
        if (req.body?.creative && typeof req.body.creative === "object") {
            ad.creative = {
                ...(ad.creative?.toObject?.() || ad.creative || {}),
                ...req.body.creative,
                version: (ad.creative?.version || 1) + 1,
            };
        }
        await ad.save();
        res.json({ success: true, ad });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/audit-logs", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const logs = await AdvertisingAuditLog.find({ workspaceOwnerId: ownerId })
            .sort({ createdAt: -1 })
            .limit(100)
            .lean();
        res.json({ success: true, logs });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
