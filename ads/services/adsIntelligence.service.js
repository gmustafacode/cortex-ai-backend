import axios from "axios";
import AdvertisingCampaign from "../../models/advertisingCampaign.model.js";
import AdvertisingAccount from "../../models/advertisingAccount.model.js";
import AdvertisingConnection from "../../models/advertisingConnection.model.js";
import AdvertisingConversionSource from "../../models/advertisingConversionSource.model.js";
import AdvertisingMetricSnapshot from "../../models/advertisingMetricSnapshot.model.js";
import AdvertisingAuditLog from "../../models/advertisingAuditLog.model.js";
import AdvertisingAutomationRule from "../../models/advertisingAutomationRule.model.js";
import AdvertisingRuleExecution from "../../models/advertisingRuleExecution.model.js";
import AiAdRecommendation from "../../models/aiAdRecommendation.model.js";
import Subscription from "../../models/subscription.model.js";
import Invoice from "../../models/invoice.model.js";
import Payment from "../../models/payment.model.js";
import { getAdProvider } from "../providers/adProvider.registry.js";
import { resolveEncryptedSecret, resolveAdProviderCredential } from "../providers/baseAdProvider.js";
import { routeAiRequest } from "../../services/aiProvider.service.js";
import { createNotification } from "../../services/notification.service.js";

// Two-proportion z-test approximation for A/B experiment CTR or conversion rate
export function computeExperimentSignificance({ control, variant, primaryMetric = "ctr" }) {
    const cDenom = primaryMetric === "conversion_rate" ? Number(control?.clicks || 0) : Number(control?.impressions || 0);
    const cNum = primaryMetric === "conversion_rate" ? Number(control?.conversions || 0) : Number(control?.clicks || 0);
    const vDenom = primaryMetric === "conversion_rate" ? Number(variant?.clicks || 0) : Number(variant?.impressions || 0);
    const vNum = primaryMetric === "conversion_rate" ? Number(variant?.conversions || 0) : Number(variant?.clicks || 0);

    if (cDenom < 100 || vDenom < 100 || cNum < 0 || vNum < 0) {
        return {
            significanceStatus: "insufficient_sample",
            winnerArm: null,
            zScore: null,
            pValue: null,
            confidencePercent: null,
        };
    }

    const p1 = cNum / cDenom;
    const p2 = vNum / vDenom;
    const pPool = (cNum + vNum) / (cDenom + vDenom);
    const se = Math.sqrt(pPool * (1 - pPool) * (1 / cDenom + 1 / vDenom));
    if (!se || !Number.isFinite(se)) {
        return {
            significanceStatus: "inconclusive",
            winnerArm: null,
            zScore: 0,
            pValue: 1,
            confidencePercent: 0,
        };
    }

    const z = (p2 - p1) / se;
    const absZ = Math.abs(z);
    // Abramowitz & Stegun error function approx for two-sided normal p-value
    const t = 1 / (1 + 0.2316419 * (absZ / Math.SQRT2));
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erfcApprox = poly * Math.exp(-(absZ * absZ) / 2);
    const pValue = Math.min(1, Math.max(0, Number(erfcApprox.toFixed(4))));
    const confidencePercent = Number(((1 - pValue) * 100).toFixed(2));

    if (pValue <= 0.05) {
        return {
            significanceStatus: "significant_winner",
            winnerArm: z > 0 ? "variant" : "control",
            zScore: Number(z.toFixed(3)),
            pValue,
            confidencePercent,
        };
    }

    return {
        significanceStatus: "inconclusive",
        winnerArm: null,
        zScore: Number(z.toFixed(3)),
        pValue,
        confidencePercent,
    };
}

export async function runAiMarketingAnalysis({ workspaceOwnerId }) {
    const [accounts, campaigns, conversionSources, snapshots] = await Promise.all([
        AdvertisingAccount.find({ workspaceOwnerId, status: { $ne: "disconnected" } }).lean(),
        AdvertisingCampaign.find({ workspaceOwnerId }).sort({ updatedAt: -1 }).limit(50).lean(),
        AdvertisingConversionSource.find({ workspaceOwnerId }).lean(),
        AdvertisingMetricSnapshot.find({ workspaceOwnerId }).sort({ syncedAt: -1 }).limit(100).lean(),
    ]);

    const recommendationsToCreate = [];

    // Deterministic grounded structural audit findings
    if (accounts.length === 0) {
        recommendationsToCreate.push({
            category: "structural_readiness",
            provider: "all",
            title: "Connect at least one Advertising Account",
            rationale: "No authorized advertising account is connected to this workspace yet. Connect Meta, Google, TikTok, LinkedIn, X, Pinterest, Snapchat, Microsoft, or Reddit Ads in Ad Accounts.",
            suggestedAction: "review_only",
            proposedBudgetDelta: 0,
            requiresSpendConfirmation: false,
            aiProviderUsed: "grounded_structural_audit",
            groundedEvidence: { connectedAccounts: 0 },
        });
    }

    const campaignsMissingTracking = campaigns.filter((c) => !c.tracking?.pixelId && !c.tracking?.conversionActionId);
    if (campaignsMissingTracking.length > 0 && conversionSources.length === 0) {
        recommendationsToCreate.push({
            category: "tracking_gap",
            provider: campaignsMissingTracking[0].provider,
            campaignId: campaignsMissingTracking[0]._id,
            title: `${campaignsMissingTracking.length} campaign(s) missing Pixel / CAPI conversion tracking`,
            rationale: "Campaigns without a linked Pixel, Conversion Action, Insight Tag, or UET Tag cannot attribute conversions or optimize CPA/ROAS accurately.",
            suggestedAction: "add_conversion_tracking",
            proposedBudgetDelta: 0,
            requiresSpendConfirmation: false,
            aiProviderUsed: "grounded_structural_audit",
            groundedEvidence: { campaignsWithoutTracking: campaignsMissingTracking.map((c) => c.name) },
        });
    }

    // Attempt central LLM router for additional data-grounded insights if real campaigns/snapshots exist
    if (campaigns.length > 0) {
        try {
            const summaryPayload = {
                connectedAccounts: accounts.map((a) => ({ provider: a.provider, currency: a.currency, status: a.status })),
                campaigns: campaigns.slice(0, 15).map((c) => ({
                    id: String(c._id),
                    name: c.name,
                    provider: c.provider,
                    status: c.status,
                    objective: c.objective,
                    budgetAmount: c.budgetAmount,
                    currency: c.currency,
                    hasTracking: Boolean(c.tracking?.pixelId || c.tracking?.conversionActionId),
                    metricsSnapshot: c.metricsSnapshot?.syncedAt ? c.metricsSnapshot : null,
                })),
                syncedMetricRowsCount: snapshots.length,
            };

            const aiRes = await routeAiRequest({
                messages: [
                    { role: "system", content: "You are an objective Performance Marketing Analyst. Cite only numbers present in the data. Never claim guaranteed ROAS or auto-increase spend." },
                    {
                        role: "user",
                        content: `Analyze ONLY these real Cortex AI workspace ad records. Do NOT invent impressions, CTR, ROAS, or conversions where syncedMetricRowsCount is 0.
Return JSON: {"recommendations":[{"category":"creative_refresh|tracking_gap|audience_saturation|budget_reallocation|pause_underperformer|structural_readiness","title":"...","rationale":"...","suggestedAction":"review_only|pause_campaign|adjust_budget|launch_ab_test","proposedBudgetDelta":0}]}
Data: ${JSON.stringify(summaryPayload)}`,
                    },
                ],
                taskType: "ads_analysis",
                agentName: "ads_marketing_analyst",
                json: true,
                maxTokens: 700,
            });

            let parsed = aiRes.parsed || null;
            if (!parsed && aiRes.content) {
                const match = String(aiRes.content).match(/\{[\s\S]*\}/);
                if (match) {
                    try { parsed = JSON.parse(match[0]); } catch { parsed = {}; }
                }
            }
            parsed = parsed || {};

            for (const item of (parsed.recommendations || []).slice(0, 4)) {
                const delta = Number(item.proposedBudgetDelta || 0);
                recommendationsToCreate.push({
                    category: ["creative_refresh", "tracking_gap", "audience_saturation", "budget_reallocation", "pause_underperformer", "structural_readiness"].includes(item.category)
                        ? item.category
                        : "structural_readiness",
                    provider: "all",
                    title: String(item.title || "AI Optimization Finding").slice(0, 180),
                    rationale: String(item.rationale || "Based on current workspace campaign setup.").slice(0, 1200),
                    suggestedAction: item.suggestedAction || "review_only",
                    proposedBudgetDelta: delta,
                    requiresSpendConfirmation: delta > 0,
                    aiProviderUsed: `${aiRes.provider}:${aiRes.modelUsed}`,
                    groundedEvidence: {
                        analyzedCampaigns: campaigns.length,
                        syncedMetricRowsCount: snapshots.length,
                    },
                });
            }
        } catch {
            // Structural audit recommendations still persist cleanly if AI keys unavailable
            recommendationsToCreate.push({
                category: "structural_readiness",
                provider: "all",
                title: snapshots.length > 0 ? "Metric audit ready — review creative & tracking cadence" : "No live delivery metrics synced yet — structural pre-flight completed",
                rationale: snapshots.length > 0
                    ? `Analyzed ${campaigns.length} campaign(s) and ${snapshots.length} synced metric snapshot(s). Configure an active LLM provider to generate narrative copy & bid suggestions.`
                    : `Analyzed ${campaigns.length} local/configured campaign(s). No external provider metrics are synced yet; launch and sync insights before applying budget reallocations.`,
                suggestedAction: "review_only",
                proposedBudgetDelta: 0,
                requiresSpendConfirmation: false,
                aiProviderUsed: "grounded_structural_audit",
                groundedEvidence: { campaignsCount: campaigns.length, syncedMetricRowsCount: snapshots.length },
            });
        }
    }

    const created = [];
    for (const rec of recommendationsToCreate) {
        created.push(await AiAdRecommendation.create({ workspaceOwnerId, ...rec }));
    }
    return {
        recommendations: created,
        groundedContext: {
            accountsCount: accounts.length,
            campaignsCount: campaigns.length,
            snapshotsCount: snapshots.length,
        },
    };
}

export async function fetchMetaAdLibrarySnapshot({ workspaceOwnerId, searchTerms, country = "US", adActiveStatus = "ACTIVE" }) {
    const conn = await AdvertisingConnection.findOne({ workspaceOwnerId, provider: "meta_ads", status: "active" }).lean();
    const userToken = resolveEncryptedSecret(conn?.encryptedAccessToken);
    const appId = resolveAdProviderCredential("meta_ads", "META_ADS_APP_ID") || resolveAdProviderCredential("meta_ads", "FACEBOOK_APP_ID");
    const appSecret = resolveAdProviderCredential("meta_ads", "META_ADS_APP_SECRET") || resolveAdProviderCredential("meta_ads", "FACEBOOK_APP_SECRET");
    const accessToken = userToken || (appId && appSecret ? `${appId}|${appSecret}` : null);

    if (!accessToken) {
        const err = new Error("Meta Ad Library API requires an active Meta Ads OAuth token or META_ADS_APP_ID + META_ADS_APP_SECRET.");
        err.status = 503;
        err.code = "META_AD_LIBRARY_UNCONFIGURED";
        throw err;
    }

    const version = process.env.META_ADS_API_VERSION || "v22.0";
    const res = await axios.get(`https://graph.facebook.com/${version}/ads_archive`, {
        params: {
            search_terms: searchTerms,
            ad_reached_countries: JSON.stringify([country]),
            ad_active_status: adActiveStatus,
            fields: "id,ad_creation_time,ad_creative_bodies,ad_creative_link_titles,page_id,page_name,ad_snapshot_url",
            limit: 15,
            access_token: accessToken,
        },
        timeout: 20000,
    });
    return res.data?.data || [];
}

export async function executeWorkspaceKillSwitch({ workspaceOwnerId, actorUser, reason = "Emergency stop triggered" }) {
    const activeCampaigns = await AdvertisingCampaign.find({ workspaceOwnerId, status: { $in: ["active", "in_review", "scheduled"] } });
    const results = [];

    for (const camp of activeCampaigns) {
        let remotePaused = false;
        let errorMsg = null;
        if (camp.externalCampaignId) {
            try {
                const provider = getAdProvider(camp.provider);
                const conn = await AdvertisingConnection.findOne({ workspaceOwnerId, provider: camp.provider, status: "active" });
                const accessToken = resolveEncryptedSecret(conn?.encryptedAccessToken);
                if (provider && typeof provider.pauseCampaign === "function" && accessToken) {
                    const account = await AdvertisingAccount.findById(camp.advertisingAccountId).lean();
                    await provider.pauseCampaign({ accessToken, account, campaign: camp, workspaceOwnerId });
                    remotePaused = true;
                } else {
                    errorMsg = "Missing live provider connection to pause remotely; paused locally and flagged.";
                }
            } catch (e) {
                errorMsg = e.message;
            }
        }
        camp.status = "paused";
        camp.lastProviderError = errorMsg || `Kill switch: ${reason}`;
        await camp.save();
        results.push({ campaignId: String(camp._id), name: camp.name, provider: camp.provider, remotePaused, errorMsg });
    }

    const pausedRules = await AdvertisingAutomationRule.updateMany(
        { workspaceOwnerId, isEnabled: true },
        { $set: { isEnabled: false } }
    );

    await AdvertisingAuditLog.create({
        workspaceOwnerId,
        actorUserId: String(actorUser?._id || "system"),
        actorEmail: actorUser?.email || null,
        action: "ads.emergency_kill_switch",
        entityType: "account",
        entityId: workspaceOwnerId,
        financialImpact: true,
        details: { reason, pausedCampaigns: results.length, disabledRules: pausedRules.modifiedCount || 0 },
    });

    if (actorUser?._id) {
        await createNotification({
            userId: actorUser._id,
            workspaceOwnerId,
            type: "security_alert",
            title: "Emergency Ads Kill Switch Executed",
            message: `Paused ${results.length} campaign(s) and disabled ${pausedRules.modifiedCount || 0} automation rule(s). Reason: ${reason}`,
            severity: "warning",
            link: "/dashboard/ads/automation",
        });
    }

    return { pausedCampaigns: results, disabledRulesCount: pausedRules.modifiedCount || 0 };
}

export async function evaluateSafetyGatedAutomationRules({ workspaceOwnerId = null, dryRun = false } = {}) {
    const query = { isEnabled: true };
    if (workspaceOwnerId) query.workspaceOwnerId = workspaceOwnerId;

    const rules = await AdvertisingAutomationRule.find(query);
    const executions = [];

    for (const rule of rules) {
        if (rule.lastTriggeredAt) {
            const elapsedHrs = (Date.now() - new Date(rule.lastTriggeredAt).getTime()) / 3_600_000;
            if (elapsedHrs < (rule.cooldownHours || 12)) continue;
        }

        const campFilter = { workspaceOwnerId: rule.workspaceOwnerId, status: { $in: ["active", "paused"] } };
        if (rule.campaignId) campFilter._id = rule.campaignId;
        if (rule.provider && rule.provider !== "all") campFilter.provider = rule.provider;

        const campaigns = await AdvertisingCampaign.find(campFilter);
        for (const camp of campaigns) {
            if (!camp.metricsSnapshot?.syncedAt) continue; // Never evaluate fake metrics!
            const m = camp.metricsSnapshot;
            const spend = Number(m.spend || 0);
            const clicks = Number(m.clicks || 0);
            const imp = Number(m.impressions || 0);
            const conv = Number(m.conversions || 0);
            const rev = Number(m.revenue || 0);

            const metricVal =
                rule.metric === "spend" ? spend
                    : rule.metric === "ctr" ? (imp > 0 ? (clicks / imp) * 100 : 0)
                        : rule.metric === "cpa" ? (conv > 0 ? spend / conv : null)
                            : rule.metric === "roas" ? (spend > 0 ? rev / spend : null)
                                : null;

            if (metricVal === null) continue;
            const matched =
                (rule.operator === "gt" && metricVal > rule.threshold) ||
                (rule.operator === "gte" && metricVal >= rule.threshold) ||
                (rule.operator === "lt" && metricVal < rule.threshold) ||
                (rule.operator === "lte" && metricVal <= rule.threshold);

            if (!matched) continue;

            const hourBucket = new Date().toISOString().slice(0, 13);
            const idempotencyKey = `rule:${rule._id}:camp:${camp._id}:${hourBucket}`;
            const exists = await AdvertisingRuleExecution.findOne({ idempotencyKey }).lean();
            if (exists) continue;

            // Safety Guardrail: NEVER auto-increase spend; always queue for human approval
            const mustApprove = rule.action === "queue_budget_increase" || rule.requireHumanApproval !== false;
            let status = mustApprove ? "awaiting_approval" : "executed";
            let detail = `Matched ${rule.metric}=${metricVal.toFixed(2)} ${rule.operator} ${rule.threshold}`;

            if (!dryRun && !mustApprove && rule.action === "pause_campaign") {
                try {
                    if (camp.externalCampaignId) {
                        const provider = getAdProvider(camp.provider);
                        const conn = await AdvertisingConnection.findOne({ workspaceOwnerId: rule.workspaceOwnerId, provider: camp.provider, status: "active" });
                        const accessToken = resolveEncryptedSecret(conn?.encryptedAccessToken);
                        if (provider?.pauseCampaign && accessToken) {
                            const account = await AdvertisingAccount.findById(camp.advertisingAccountId).lean();
                            await provider.pauseCampaign({ accessToken, account, campaign: camp, workspaceOwnerId: rule.workspaceOwnerId });
                        }
                    }
                    camp.status = "paused";
                    await camp.save();
                } catch (e) {
                    status = "failed";
                    detail = `${detail} -> Pause failed: ${e.message}`;
                }
            }

            if (!dryRun) {
                const execDoc = await AdvertisingRuleExecution.create({
                    workspaceOwnerId: rule.workspaceOwnerId,
                    ruleId: rule._id,
                    campaignId: camp._id,
                    idempotencyKey,
                    observedValue: Number(metricVal.toFixed(2)),
                    actionTaken: rule.action,
                    executionStatus: status,
                    detail,
                });
                rule.lastTriggeredAt = new Date();
                await rule.save();
                executions.push(execDoc);
            }
        }
    }
    return executions;
}

export async function getSeparateAdSpendLedger({ workspaceOwnerId }) {
    const [campaigns, snapshots, subscription, invoices, payments, spendLogs] = await Promise.all([
        AdvertisingCampaign.find({ workspaceOwnerId }).select("name provider currency budgetAmount budgetType status externalCampaignId spendConfirmation metricsSnapshot").lean(),
        AdvertisingMetricSnapshot.find({ workspaceOwnerId }).sort({ syncedAt: -1 }).limit(100).lean(),
        Subscription.findOne({ workspaceOwnerId }).lean(),
        Invoice.find({ workspaceOwnerId }).sort({ createdAt: -1 }).limit(20).lean(),
        Payment.find({ workspaceOwnerId }).sort({ createdAt: -1 }).limit(20).lean(),
        AdvertisingAuditLog.find({ workspaceOwnerId, financialImpact: true }).sort({ createdAt: -1 }).limit(40).lean(),
    ]);

    const confirmedBudgetsByCurrency = {};
    for (const c of campaigns) {
        if (c.spendConfirmation?.confirmed) {
            const cur = c.currency || "USD";
            confirmedBudgetsByCurrency[cur] = (confirmedBudgetsByCurrency[cur] || 0) + Number(c.spendConfirmation.confirmedBudgetAmount || c.budgetAmount || 0);
        }
    }

    const reportedSpendByCurrency = {};
    for (const s of snapshots) {
        const cur = s.currency || "USD";
        reportedSpendByCurrency[cur] = Number(((reportedSpendByCurrency[cur] || 0) + Number(s.spend || 0)).toFixed(2));
    }

    return {
        separationNotice:
            "Cortex AI SaaS subscription fees (PKR, paid to Cortex AI) are strictly separated from customer paid ad spend (billed directly by Meta, Google, TikTok, LinkedIn, X, Pinterest, Snapchat, Microsoft, or Reddit to your own ad account payment method).",
        saasBilling: {
            currency: "PKR",
            plan: subscription?.plan || "free",
            status: subscription?.status || "free",
            billingCycle: subscription?.billingCycle || "monthly",
            recentInvoices: invoices,
            recentPayments: payments,
        },
        adSpendBilling: {
            confirmedBudgetsByCurrency,
            reportedSpendByCurrency,
            totalConfirmedCampaigns: campaigns.filter((c) => c.spendConfirmation?.confirmed).length,
            spendAuditLogs: spendLogs,
        },
    };
}
