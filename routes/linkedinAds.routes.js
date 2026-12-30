import express from "express";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { resolveAccountAccessContext } from "../ads/services/adLaunch.service.js";
import { linkedinAdsProvider } from "../ads/providers/linkedinAds.provider.js";
import AdvertisingAuditLog from "../models/advertisingAuditLog.model.js";

const router = express.Router();
router.use(authMiddleware);

async function resolveLinkedInAccount(req) {
    const ownerId = resolveWorkspaceOwnerId(req.user);
    const advertisingAccountId = req.query.accountId || req.body?.accountId || null;
    return resolveAccountAccessContext({
        advertisingAccountId,
        workspaceOwnerId: ownerId,
        providerKey: "linkedin_ads",
    });
}

router.get("/capabilities", authorizePermissions(PERMISSIONS.ads.read), (_req, res) => {
    res.json({
        success: true,
        configured: linkedinAdsProvider.isConfigured(),
        apiVersion: linkedinAdsProvider.apiVersion,
        capabilities: linkedinAdsProvider.capabilities,
        policyNote:
            "LinkedIn Advertising API (`r_ads`, `rw_ads`, `r_ads_reporting`) requires Marketing Developer Platform vetting separate from organic LinkedIn Share APIs. Professional targeting uses job titles, companies, seniority, and Matched Audiences rather than age/gender segments.",
    });
});

router.get("/insights", authorizePermissions(PERMISSIONS.ads.analytics), async (req, res) => {
    try {
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const startDate = req.query.startDate ? String(req.query.startDate) : undefined;
        const endDate = req.query.endDate ? String(req.query.endDate) : undefined;
        const pivot = String(req.query.pivot || "CAMPAIGN").toUpperCase();
        const rows = await linkedinAdsProvider.fetchInsights({ accessToken, account, startDate, endDate, pivot });
        res.json({
            success: true,
            account: {
                id: account._id,
                name: account.accountName,
                currency: account.currency,
                timezone: account.timezone,
            },
            rows,
        });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/campaign-groups", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const groups = await linkedinAdsProvider.listCampaignGroups({ accessToken, account });
        res.json({ success: true, campaignGroups: groups });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/campaign-groups", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Campaign Group name is required." });

        const created = await linkedinAdsProvider.createCampaignGroup({
            accessToken,
            account,
            name,
            totalBudgetAmount: req.body?.totalBudgetAmount || null,
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "linkedin_ads.campaign_group.created",
            entityType: "campaign_group",
            entityId: String(created?.id || name),
            provider: "linkedin_ads",
        });

        res.status(201).json({ success: true, campaignGroup: created });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/audiences", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const audiences = await linkedinAdsProvider.fetchMatchedAudiences({ accessToken, account });
        res.json({ success: true, audiences });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/conversions", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const conversions = await linkedinAdsProvider.listConversionRules({ accessToken, account });
        res.json({ success: true, conversions });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.post("/conversions", authorizePermissions(PERMISSIONS.ads.manage), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const name = String(req.body?.name || "").trim();
        if (!name) return res.status(400).json({ success: false, message: "Conversion rule name is required." });

        const created = await linkedinAdsProvider.createConversionRule({
            accessToken,
            account,
            name,
            type: req.body?.type || "LEAD",
        });

        await AdvertisingAuditLog.create({
            workspaceOwnerId: ownerId,
            actorUserId: String(req.user._id),
            actorEmail: req.user.email,
            action: "linkedin_ads.conversion_rule.created",
            entityType: "conversion_source",
            entityId: String(created?.id || name),
            provider: "linkedin_ads",
        });

        res.status(201).json({ success: true, conversion: created });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

router.get("/lead-forms", authorizePermissions(PERMISSIONS.ads.read), async (req, res) => {
    try {
        const { account, accessToken } = await resolveLinkedInAccount(req);
        const forms = await linkedinAdsProvider.listLeadGenForms({ accessToken, account });
        res.json({ success: true, forms });
    } catch (err) {
        res.status(err.status || 500).json({ success: false, code: err.code, message: err.message });
    }
});

export default router;
