import AdvertisingAccount from "../../models/advertisingAccount.model.js";
import AdvertisingConnection from "../../models/advertisingConnection.model.js";
import AdvertisingCampaign from "../../models/advertisingCampaign.model.js";
import AdvertisingAdGroup from "../../models/advertisingAdGroup.model.js";
import AdvertisingAd from "../../models/advertisingAd.model.js";
import AdvertisingAuditLog from "../../models/advertisingAuditLog.model.js";
import { getAdProvider } from "../providers/adProvider.registry.js";
import { resolveEncryptedSecret } from "../providers/baseAdProvider.js";
import { validateCampaignSpec } from "../providerSpecs.js";
import { checkPlatformPublishAccess } from "../../middleware/platformAccess.js";
import { createNotification } from "../../services/notification.service.js";

export async function resolveAccountAccessContext({ advertisingAccountId, workspaceOwnerId, providerKey = null }) {
    const filter = { workspaceOwnerId };
    if (advertisingAccountId) filter._id = advertisingAccountId;
    if (providerKey) filter.provider = providerKey;

    const account = await AdvertisingAccount.findOne(filter).lean();
    if (!account || account.status === "disconnected" || account.status === "disabled") {
        const err = new Error("Selected advertising account is disconnected or disabled. Reconnect in Ad Accounts.");
        err.status = 400;
        err.code = "AD_ACCOUNT_UNAUTHORIZED";
        throw err;
    }

    const connection = await AdvertisingConnection.findOne({
        _id: account.connectionId,
        workspaceOwnerId,
    });
    const accessToken = resolveEncryptedSecret(connection?.encryptedAccessToken);
    if (!connection || connection.status !== "active" || !accessToken) {
        const err = new Error(`Active OAuth authorization is required for ${account.provider}. Connect or refresh your Ad Account first.`);
        err.status = 401;
        err.code = "AD_CONNECTION_REQUIRED";
        throw err;
    }

    return { account, connection, accessToken };
}

/**
 * Executes an explicit spend-confirmed campaign launch or pause/resume call against a provider.
 * Strictly blocks fake launches when provider credentials/launchers are unavailable or authorization expired.
 */
export async function executeCampaignLaunch({
    campaignId,
    workspaceOwnerId,
    actorUser,
    spendConfirmed,
    confirmedBudgetAmount,
    confirmedCurrency,
}) {
    const campaign = await AdvertisingCampaign.findOne({ _id: campaignId, workspaceOwnerId });
    if (!campaign) {
        const err = new Error("Advertising campaign not found in workspace.");
        err.status = 404;
        throw err;
    }

    // 1. Platform maintenance / Super Admin global control check
    const platformPolicy = await checkPlatformPublishAccess({
        platform: campaign.provider,
        user: actorUser,
        workspaceOwnerId,
        bypassSuperAdmin: false,
    });
    if (!platformPolicy.allowed) {
        const err = new Error(platformPolicy.message);
        err.status = platformPolicy.status || 503;
        err.code = platformPolicy.code;
        throw err;
    }

    // 2. Approval workflow gate (internal workspace approval if pending)
    if (campaign.approvalStatus === "pending") {
        const err = new Error("This campaign is awaiting internal workspace approval and cannot launch yet.");
        err.status = 409;
        err.code = "APPROVAL_REQUIRED";
        throw err;
    }

    // 3. Account & connection authorization verification
    const account = await AdvertisingAccount.findOne({
        _id: campaign.advertisingAccountId,
        workspaceOwnerId,
    }).lean();
    if (!account || account.status === "disconnected" || account.status === "disabled") {
        const err = new Error("Selected advertising account is disconnected or disabled. Reconnect in Ad Accounts.");
        err.status = 400;
        err.code = "AD_ACCOUNT_UNAUTHORIZED";
        throw err;
    }

    const connection = await AdvertisingConnection.findOne({
        _id: account.connectionId,
        workspaceOwnerId,
    });
    const accessToken = resolveEncryptedSecret(connection?.encryptedAccessToken);
    if (!connection || connection.status !== "active" || !accessToken) {
        const err = new Error(`Active OAuth authorization is required for ${campaign.provider}. Connect or refresh your Ad Account first.`);
        err.status = 401;
        err.code = "AD_CONNECTION_REQUIRED";
        throw err;
    }

    // 4. Explicit Spend Confirmation Gate (zero blind monetary execution)
    if (spendConfirmed !== true) {
        const err = new Error("Explicit financial spend confirmation (account, budget, currency, schedule) is required before launching a paid campaign.");
        err.status = 400;
        err.code = "SPEND_CONFIRMATION_REQUIRED";
        throw err;
    }
    if (Number(confirmedBudgetAmount) !== Number(campaign.budgetAmount) || String(confirmedCurrency || "").toUpperCase() !== String(campaign.currency).toUpperCase()) {
        const err = new Error(
            `Confirmed budget (${confirmedBudgetAmount} ${confirmedCurrency}) does not match campaign budget (${campaign.budgetAmount} ${campaign.currency}).`
        );
        err.status = 400;
        err.code = "SPEND_CONFIRMATION_MISMATCH";
        throw err;
    }

    // 5. Validation across Campaign -> AdGroup -> Ad
    const [adGroup, ad] = await Promise.all([
        AdvertisingAdGroup.findOne({ campaignId: campaign._id, workspaceOwnerId }).lean(),
        AdvertisingAd.findOne({ campaignId: campaign._id, workspaceOwnerId }).lean(),
    ]);
    const validation = validateCampaignSpec({ provider: campaign.provider, campaign, adGroup, ad, account });
    if (!validation.valid) {
        const err = new Error(validation.errors.join(" "));
        err.status = 400;
        err.code = "CAMPAIGN_VALIDATION_FAILED";
        err.validation = validation;
        throw err;
    }

    // Record confirmation & audit event
    campaign.spendConfirmation = {
        confirmed: true,
        confirmedByUserId: String(actorUser._id),
        confirmedByEmail: actorUser.email || null,
        confirmedAt: new Date(),
        confirmedBudgetAmount: campaign.budgetAmount,
        confirmedCurrency: campaign.currency,
    };

    const provider = getAdProvider(campaign.provider);
    if (!provider || !provider.isConfigured()) {
        campaign.providerSyncStatus = "not_configured";
        campaign.lastProviderError = `${campaign.provider} API credentials/developer access are not configured on this server.`;
        await campaign.save();

        await AdvertisingAuditLog.create({
            workspaceOwnerId,
            actorUserId: String(actorUser._id),
            actorEmail: actorUser.email,
            action: "campaign.launch_blocked_unconfigured",
            entityType: "campaign",
            entityId: String(campaign._id),
            provider: campaign.provider,
            financialImpact: true,
            confirmedBudgetAmount: campaign.budgetAmount,
            currency: campaign.currency,
            details: { reason: campaign.lastProviderError },
        });

        const err = new Error(campaign.lastProviderError);
        err.status = 503;
        err.code = "AD_PROVIDER_NOT_CONFIGURED";
        throw err;
    }

    // Delegate to real provider campaign launcher when wired in provider-specific stages (Stages 6–14)
    if (typeof provider.launchCampaign !== "function") {
        campaign.providerSyncStatus = "launch_failed";
        campaign.lastProviderError = `${provider.label} live campaign creation module is scheduled in its dedicated provider integration stage or awaits external API approval.`;
        await campaign.save();

        const err = new Error(campaign.lastProviderError);
        err.status = 501;
        err.code = "PROVIDER_LAUNCHER_NOT_ENABLED";
        throw err;
    }

    // Real provider execution
    const providerResult = await provider.launchCampaign({
        accessToken,
        account,
        connection,
        campaign,
        adGroup,
        ad,
    });

    if (!providerResult?.externalCampaignId) {
        campaign.providerSyncStatus = "launch_failed";
        campaign.lastProviderError = "Provider API did not return a confirmed external campaign ID.";
        await campaign.save();
        const err = new Error(campaign.lastProviderError);
        err.status = 502;
        err.code = "PROVIDER_LAUNCH_UNCONFIRMED";
        throw err;
    }

    campaign.externalCampaignId = String(providerResult.externalCampaignId);
    campaign.providerRawStatus = providerResult.providerRawStatus || "PAUSED_OR_IN_REVIEW";
    campaign.lastProviderResponse = providerResult.raw || null;
    campaign.providerSyncStatus = "synced";
    campaign.status = providerResult.status || "in_review";
    campaign.lastProviderError = null;
    campaign.launchedAt = new Date();
    await campaign.save();

    if (adGroup && providerResult.externalAdGroupId) {
        await AdvertisingAdGroup.updateOne(
            { _id: adGroup._id },
            { $set: { externalAdGroupId: String(providerResult.externalAdGroupId), status: "active" } }
        );
    }
    if (ad && providerResult.externalAdId) {
        await AdvertisingAd.updateOne(
            { _id: ad._id },
            {
                $set: {
                    externalAdId: String(providerResult.externalAdId),
                    externalCreativeId: providerResult.externalCreativeId || null,
                    status: "in_review",
                    reviewStatus: "pending",
                },
            }
        );
    }

    await AdvertisingAuditLog.create({
        workspaceOwnerId,
        actorUserId: String(actorUser._id),
        actorEmail: actorUser.email,
        action: "campaign.launched",
        entityType: "campaign",
        entityId: String(campaign._id),
        provider: campaign.provider,
        financialImpact: true,
        confirmedBudgetAmount: campaign.budgetAmount,
        currency: campaign.currency,
        details: { externalCampaignId: campaign.externalCampaignId, providerRawStatus: campaign.providerRawStatus },
    });

    await createNotification({
        userId: actorUser._id,
        workspaceOwnerId,
        type: "campaign_review",
        title: `Campaign Submitted to ${provider.label}`,
        message: `${campaign.name} (ID: ${campaign.externalCampaignId}) submitted with ${campaign.budgetAmount} ${campaign.currency} ${campaign.budgetType} budget.`,
        severity: "success",
        link: "/dashboard/ads/campaigns",
    });

    return campaign;
}
