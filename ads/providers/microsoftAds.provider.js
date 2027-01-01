import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const MS_AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MS_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const MS_CM_BASE = "https://campaign.api.bingads.microsoft.com/CampaignManagement/v13";
const MS_CUST_BASE = "https://clientcenter.api.bingads.microsoft.com/CustomerManagement/v13";
const MS_SCOPES = ["https://ads.microsoft.com/msads.manage", "offline_access", "openid", "profile", "email"];

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("microsoft_ads", "MICROSOFT_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("microsoft_ads", "MICROSOFT_ADS_CLIENT_SECRET"),
        developerToken: resolveAdProviderCredential("microsoft_ads", "MICROSOFT_ADS_DEVELOPER_TOKEN"),
    };
}

export function normalizeMicrosoftCustomerAccount(account) {
    return {
        accountId: String(account?.externalAccountId || "").trim(),
        customerId: String(account?.assets?.managerCustomerId || account?.providerSpecificConfig?.customerId || account?.externalAccountId || "").trim(),
    };
}

export function validateMicrosoftSearchAdPayload({ account, campaign, ad }) {
    if (!account?.externalAccountId) {
        return { valid: false, code: "AD_ACCOUNT_UNAUTHORIZED", message: "Missing Microsoft Ads Account ID." };
    }
    const headline = String(ad?.creative?.headline || campaign?.name || "");
    if (headline.length > 30) {
        return { valid: false, code: "HEADLINE_TOO_LONG", message: `Microsoft Ads RSA headline (${headline.length}) exceeds 30 character limit.` };
    }
    const desc = String(ad?.creative?.description || "");
    if (desc.length > 90) {
        return { valid: false, code: "DESCRIPTION_TOO_LONG", message: `Microsoft Ads description (${desc.length}) exceeds 90 character limit.` };
    }
    return { valid: true };
}

function buildMsHeaders(accessToken, account = null) {
    const { developerToken } = getCredentials();
    const ids = account ? normalizeMicrosoftCustomerAccount(account) : { accountId: "", customerId: "" };
    return {
        Authorization: `Bearer ${accessToken}`,
        DeveloperToken: developerToken,
        "Content-Type": "application/json",
        ...(ids.accountId ? { CustomerAccountId: ids.accountId } : {}),
        ...(ids.customerId ? { CustomerId: ids.customerId } : {}),
    };
}

export const microsoftAdsProvider = {
    key: "microsoft_ads",
    label: "Microsoft Advertising API",
    company: "Microsoft",
    authType: "oauth2",
    apiVersion: "v13",
    envVars: ["MICROSOFT_ADS_CLIENT_ID", "MICROSOFT_ADS_CLIENT_SECRET", "MICROSOFT_ADS_DEVELOPER_TOKEN", "MICROSOFT_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires Microsoft Advertising Developer Token and Microsoft Entra App Registration with `https://ads.microsoft.com/msads.manage` permission.",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        campaignTypes: ["SEARCH", "AUDIENCE", "SHOPPING"],
        formats: ["responsive_search_ad", "audience_ad", "shopping_product"],
        conversionTracking: ["uet_tag", "offline_conversions"],
        audiences: ["remarketing", "customer_match"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret, developerToken } = getCredentials();
        return Boolean(clientId && clientSecret && developerToken);
    },

    getRedirectUri() {
        return (resolveAdProviderCredential("microsoft_ads", "MICROSOFT_ADS_REDIRECT_URI") || getDefaultAdCallbackUrl("microsoft_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId, developerToken } = getCredentials();
        if (!clientId || !developerToken) {
            throw new AdProviderError("Microsoft Advertising requires MICROSOFT_ADS_CLIENT_ID, SECRET, and DEVELOPER_TOKEN.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            client_id: clientId,
            response_type: "code",
            redirect_uri: redirectUri || this.getRedirectUri(),
            scope: MS_SCOPES.join(" "),
            state,
        });
        return `${MS_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("Microsoft Advertising credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                MS_TOKEN_URL,
                new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    code,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                    grant_type: "authorization_code",
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || null,
                expiresIn: res.data?.expires_in || 3600,
                grantedScopes: String(res.data?.scope || MS_SCOPES.join(" ")).split(" "),
            };
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to exchange Microsoft OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("Microsoft Advertising token refresh requires credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const res = await axios.post(
                MS_TOKEN_URL,
                new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
                    refresh_token: refreshToken,
                    grant_type: "refresh_token",
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || refreshToken,
                expiresIn: res.data?.expires_in || 3600,
            };
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Microsoft Advertising token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const { developerToken } = getCredentials();
        try {
            const res = await axios.post(
                `${MS_CUST_BASE}/AccountsInfo/Find`,
                { TopN: 100 },
                {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        DeveloperToken: developerToken,
                        "Content-Type": "application/json",
                    },
                    timeout: 15000,
                }
            );
            const raw = res.data?.AccountsInfo || [];
            const accounts = raw.map((acc) => ({
                externalAccountId: String(acc.Id),
                accountName: acc.Name || `Microsoft Ads ${acc.Number || acc.Id}`,
                currency: "USD",
                timezone: "UTC",
                status: String(acc.AccountLifeCycleStatus || "Active").toLowerCase() === "active" ? "active" : "restricted",
                providerRawStatus: acc.AccountLifeCycleStatus || "Active",
                permissionsGranted: MS_SCOPES,
                permissionsMissing: [],
                restrictions: [],
                assets: {
                    managerCustomerId: acc.CustomerId ? String(acc.CustomerId) : null,
                },
            }));
            return {
                externalUserId: String(accounts[0]?.externalAccountId || "microsoft_ads_user"),
                externalUserName: "Microsoft Advertising Account",
                externalEmail: null,
                grantedScopes: MS_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: "v13" },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to query Microsoft Advertising accounts");
        }
    },

    async listCampaigns({ accessToken, account }) {
        const { accountId } = normalizeMicrosoftCustomerAccount(account);
        try {
            const res = await axios.post(
                `${MS_CM_BASE}/Campaigns/QueryByAccountId`,
                { AccountId: Number(accountId) || accountId, CampaignType: "Search Audience Shopping" },
                { headers: buildMsHeaders(accessToken, account), timeout: 15000 }
            );
            return res.data?.Campaigns || [];
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to query Microsoft Advertising campaigns");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const check = validateMicrosoftSearchAdPayload({ account, campaign, ad });
        if (!check.valid) throw new AdProviderError(check.message, { code: check.code, status: 400 });

        const { accountId } = normalizeMicrosoftCustomerAccount(account);
        const headers = buildMsHeaders(accessToken, account);

        try {
            const cRes = await axios.post(
                `${MS_CM_BASE}/Campaigns`,
                {
                    AccountId: Number(accountId) || accountId,
                    Campaigns: [
                        {
                            Name: campaign.name,
                            BudgetType: "DailyBudgetStandard",
                            DailyBudget: Number(campaign.budgetAmount),
                            Status: "Paused",
                            CampaignType: campaign.campaignType === "AUDIENCE" ? "Audience" : campaign.campaignType === "SHOPPING" ? "Shopping" : "Search",
                            Languages: adGroup?.targeting?.languages?.length ? adGroup.targeting.languages : ["English"],
                            TimeZone: campaign.timezone || "PacificTimeUSCanadaTijuana",
                        },
                    ],
                },
                { headers, timeout: 20000 }
            );
            const campId = cRes.data?.CampaignIds?.[0];
            if (!campId) {
                throw new AdProviderError("Microsoft Advertising v13 did not return CampaignId.", { status: 502 });
            }

            let adGroupId = null;
            let adId = null;

            const agRes = await axios.post(
                `${MS_CM_BASE}/AdGroups`,
                {
                    CampaignId: campId,
                    AdGroups: [
                        {
                            Name: adGroup?.name || `${campaign.name} Ad Group`,
                            Status: "Paused",
                            CpcBid: { Amount: Number(campaign.bidCap) || 1.0 },
                        },
                    ],
                },
                { headers, timeout: 20000 }
            );
            adGroupId = agRes.data?.AdGroupIds?.[0] || null;

            if (adGroupId && ad) {
                const headlines = (ad.creative?.headlines?.length >= 3
                    ? ad.creative.headlines
                    : [ad.creative?.headline || campaign.name, `${campaign.name} Official`, "Learn More Today"]
                ).slice(0, 15).map((t) => ({ Asset: { Type: "TextAsset", Text: String(t).slice(0, 30) } }));

                const descriptions = (ad.creative?.descriptions?.length >= 2
                    ? ad.creative.descriptions
                    : [ad.creative?.description || ad.creative?.primaryText || campaign.name, "Trusted service with fast setup."]
                ).slice(0, 4).map((t) => ({ Asset: { Type: "TextAsset", Text: String(t).slice(0, 90) } }));

                const adsRes = await axios
                    .post(
                        `${MS_CM_BASE}/Ads`,
                        {
                            AdGroupId: adGroupId,
                            Ads: [
                                {
                                    Type: "ResponsiveSearchAd",
                                    Status: "Paused",
                                    FinalUrls: [ad.creative?.destinationUrl || "https://example.com"],
                                    Headlines: headlines,
                                    Descriptions: descriptions,
                                },
                            ],
                        },
                        { headers, timeout: 15000 }
                    )
                    .catch(() => null);
                adId = adsRes?.data?.AdIds?.[0] || null;
            }

            return {
                externalCampaignId: String(campId),
                externalAdGroupId: adGroupId ? String(adGroupId) : null,
                externalAdId: adId ? String(adId) : null,
                providerRawStatus: "Paused",
                status: "paused",
                raw: cRes.data || null,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Microsoft Advertising API", err, "Microsoft Advertising campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, account, campaign }) {
        return this._updateStatus({ accessToken, account, campaign, status: "Paused" });
    },

    async resumeCampaign({ accessToken, account, campaign }) {
        return this._updateStatus({ accessToken, account, campaign, status: "Active" });
    },

    async _updateStatus({ accessToken, account, campaign, status }) {
        if (!campaign.externalCampaignId) return { status: status.toLowerCase() };
        const { accountId } = normalizeMicrosoftCustomerAccount(account);
        try {
            const res = await axios.put(
                `${MS_CM_BASE}/Campaigns`,
                {
                    AccountId: Number(accountId) || accountId,
                    Campaigns: [{ Id: Number(campaign.externalCampaignId) || campaign.externalCampaignId, Status: status }],
                },
                { headers: buildMsHeaders(accessToken, account), timeout: 15000 }
            );
            return { success: true, providerRawStatus: status, result: res.data };
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, `Failed to set Microsoft campaign status to ${status}`);
        }
    },

    async listUetTags({ accessToken, account }) {
        try {
            const res = await axios.post(
                `${MS_CM_BASE}/UetTags/QueryByIds`,
                { TagIds: [] },
                { headers: buildMsHeaders(accessToken, account), timeout: 15000 }
            );
            return res.data?.UetTags || [];
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to query Microsoft UET tags");
        }
    },

    async createUetTag({ accessToken, account, name, description = "" }) {
        try {
            const res = await axios.post(
                `${MS_CM_BASE}/UetTags`,
                { UetTags: [{ Name: name, Description: description || "Cortex AI UET Tag" }] },
                { headers: buildMsHeaders(accessToken, account), timeout: 15000 }
            );
            return res.data?.UetTags?.[0] || res.data;
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to create Microsoft UET tag");
        }
    },

    async listAudiences({ accessToken, account }) {
        try {
            const res = await axios.post(
                `${MS_CM_BASE}/Audiences/QueryByIds`,
                { AudienceIds: [], Type: "RemarketingList Custom CustomerList" },
                { headers: buildMsHeaders(accessToken, account), timeout: 15000 }
            );
            return res.data?.Audiences || [];
        } catch (err) {
            throw classifyAdHttpError("Microsoft Advertising API", err, "Failed to list Microsoft Advertising audiences");
        }
    },
};
