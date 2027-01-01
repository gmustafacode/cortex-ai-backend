import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const PINTEREST_AUTH_URL = "https://www.pinterest.com/oauth/";
const PINTEREST_TOKEN_URL = "https://api.pinterest.com/v5/oauth/token";
const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
const PINTEREST_ADS_SCOPES = ["ads:read", "ads:write", "boards:read", "pins:read", "user_accounts:read"];

function getCredentials() {
    return {
        appId: resolveAdProviderCredential("pinterest_ads", "PINTEREST_ADS_APP_ID"),
        appSecret: resolveAdProviderCredential("pinterest_ads", "PINTEREST_ADS_APP_SECRET"),
    };
}

export function toPinterestMicroCurrency(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num * 1_000_000);
}

export function validatePinterestAdPayload({ account, campaign, ad }) {
    if (!account?.externalAccountId) {
        return { valid: false, code: "AD_ACCOUNT_UNAUTHORIZED", message: "Missing Pinterest Ad Account ID." };
    }
    const headline = String(ad?.creative?.headline || "");
    if (headline.length > 100) {
        return { valid: false, code: "HEADLINE_TOO_LONG", message: `Pinterest Pin title (${headline.length}) exceeds 100 chars.` };
    }
    if (campaign?.budgetType === "campaign_total") {
        return { valid: false, code: "INVALID_BUDGET_TYPE", message: "Pinterest Ads v5 supports daily or lifetime budgets." };
    }
    return { valid: true };
}

function buildPinterestHeaders(accessToken) {
    return {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
    };
}

export const pinterestAdsProvider = {
    key: "pinterest_ads",
    label: "Pinterest Ads API v5",
    company: "Pinterest",
    authType: "oauth2",
    apiVersion: "v5",
    envVars: ["PINTEREST_ADS_APP_ID", "PINTEREST_ADS_APP_SECRET", "PINTEREST_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires Pinterest Business App with Trial or Standard `ads:read` & `ads:write` API v5 approval.",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        objectives: ["AWARENESS", "CONSIDERATION", "VIDEO_VIEW", "WEB_CONVERSION", "CATALOG_SALES"],
        formats: ["standard_pin", "video_pin", "carousel_pin", "shopping_pin"],
        conversionTracking: ["pinterest_tag", "conversions_api"],
        audiences: ["customer_list", "visitor", "actalike"],
        analytics: true,
    },

    isConfigured() {
        const { appId, appSecret } = getCredentials();
        return Boolean(appId && appSecret);
    },

    getRedirectUri() {
        return (resolveAdProviderCredential("pinterest_ads", "PINTEREST_ADS_REDIRECT_URI") || getDefaultAdCallbackUrl("pinterest_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { appId } = getCredentials();
        if (!appId) {
            throw new AdProviderError("PINTEREST_ADS_APP_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            client_id: appId,
            redirect_uri: redirectUri || this.getRedirectUri(),
            response_type: "code",
            scope: PINTEREST_ADS_SCOPES.join(","),
            state,
        });
        return `${PINTEREST_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { appId, appSecret } = getCredentials();
        if (!appId || !appSecret) {
            throw new AdProviderError("Pinterest Ads credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const basic = Buffer.from(`${appId}:${appSecret}`).toString("base64");
            const res = await axios.post(
                PINTEREST_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                }).toString(),
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization: `Basic ${basic}`,
                    },
                    timeout: 15000,
                }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || null,
                expiresIn: res.data?.expires_in || 2592000,
                grantedScopes: String(res.data?.scope || PINTEREST_ADS_SCOPES.join(" ")).split(/[,\s]+/).filter(Boolean),
            };
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to exchange Pinterest OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { appId, appSecret } = getCredentials();
        if (!appId || !appSecret || !refreshToken) {
            throw new AdProviderError("Pinterest Ads refresh requires credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const basic = Buffer.from(`${appId}:${appSecret}`).toString("base64");
            const res = await axios.post(
                PINTEREST_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                }).toString(),
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization: `Basic ${basic}`,
                    },
                    timeout: 15000,
                }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || refreshToken,
                expiresIn: res.data?.expires_in || 2592000,
            };
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Pinterest token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const headers = { Authorization: `Bearer ${accessToken}` };
        try {
            const [userRes, accRes] = await Promise.all([
                axios.get(`${PINTEREST_API_BASE}/user_account`, { headers, timeout: 15000 }),
                axios.get(`${PINTEREST_API_BASE}/ad_accounts`, { headers, timeout: 15000 }),
            ]);

            const accounts = (accRes.data?.items || []).map((acc) => ({
                externalAccountId: String(acc.id),
                accountName: acc.name || `Pinterest Ad Account ${acc.id}`,
                currency: acc.currency || "USD",
                timezone: acc.owner?.timezone || "UTC",
                status: "active",
                permissionsGranted: PINTEREST_ADS_SCOPES,
                permissionsMissing: [],
                restrictions: [],
                assets: {},
            }));

            return {
                externalUserId: String(userRes.data?.username || "pinterest_user"),
                externalUserName: userRes.data?.business_name || userRes.data?.username || "Pinterest Business",
                externalEmail: null,
                grantedScopes: PINTEREST_ADS_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: "v5" },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to discover Pinterest Ad Accounts");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const check = validatePinterestAdPayload({ account, campaign, ad });
        if (!check.valid) throw new AdProviderError(check.message, { code: check.code, status: 400 });

        const headers = buildPinterestHeaders(accessToken);
        const adAccountId = String(account.externalAccountId).trim();
        const microBudget = toPinterestMicroCurrency(campaign.budgetAmount);

        try {
            const campBody = {
                ad_account_id: adAccountId,
                name: campaign.name,
                objective_type: campaign.objective || "CONSIDERATION",
                status: "PAUSED",
                ...(campaign.budgetType === "lifetime"
                    ? { lifetime_spend_cap: microBudget }
                    : { daily_spend_cap: microBudget }),
                ...(campaign.startDate ? { start_time: Math.floor(new Date(campaign.startDate).getTime() / 1000) } : {}),
                ...(campaign.endDate ? { end_time: Math.floor(new Date(campaign.endDate).getTime() / 1000) } : {}),
            };

            const campRes = await axios.post(`${PINTEREST_API_BASE}/ad_accounts/${adAccountId}/campaigns`, [campBody], {
                headers,
                timeout: 20000,
            });
            const createdCamp = campRes.data?.items?.[0]?.data || campRes.data?.items?.[0];
            const externalCampaignId = createdCamp?.id ? String(createdCamp.id) : null;
            if (!externalCampaignId) {
                throw new AdProviderError("Pinterest API v5 did not return a campaign ID.", { status: 502 });
            }

            let externalAdGroupId = null;
            let externalAdId = null;

            const agRes = await axios.post(
                `${PINTEREST_API_BASE}/ad_accounts/${adAccountId}/ad_groups`,
                [
                    {
                        campaign_id: externalCampaignId,
                        name: adGroup?.name || `${campaign.name} Ad Group`,
                        billable_event: "CLICKTHROUGH",
                        budget_type: "DAILY",
                        budget_in_micro_currency: microBudget,
                        status: "PAUSED",
                        targeting_spec: {
                            GEO: (adGroup?.targeting?.locations || [{ country: "US" }]).map((l) => l.country || "US"),
                        },
                    },
                ],
                { headers, timeout: 20000 }
            );
            const agData = agRes.data?.items?.[0]?.data || agRes.data?.items?.[0];
            externalAdGroupId = agData?.id ? String(agData.id) : null;

            const pinId = ad?.creative?.externalPostId || ad?.creative?.sparkAdPostId;
            if (externalAdGroupId && pinId) {
                const adRes = await axios
                    .post(
                        `${PINTEREST_API_BASE}/ad_accounts/${adAccountId}/ads`,
                        [
                            {
                                ad_group_id: externalAdGroupId,
                                creative_type: ad?.format === "video_pin" ? "VIDEO" : "REGULAR",
                                name: ad?.name || `${campaign.name} Pin Ad`,
                                pin_id: String(pinId),
                                status: "PAUSED",
                                destination_url: ad?.creative?.destinationUrl || undefined,
                            },
                        ],
                        { headers, timeout: 15000 }
                    )
                    .catch(() => null);
                const adData = adRes?.data?.items?.[0]?.data || adRes?.data?.items?.[0];
                externalAdId = adData?.id ? String(adData.id) : null;
            }

            return {
                externalCampaignId,
                externalAdGroupId,
                externalAdId,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: createdCamp || null,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Pinterest Ads API", err, "Pinterest v5 campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, account, campaign }) {
        return this._updateStatus({ accessToken, account, campaign, status: "PAUSED" });
    },

    async resumeCampaign({ accessToken, account, campaign }) {
        return this._updateStatus({ accessToken, account, campaign, status: "ACTIVE" });
    },

    async _updateStatus({ accessToken, account, campaign, status }) {
        if (!campaign.externalCampaignId) return { status: status.toLowerCase() };
        try {
            const res = await axios.patch(
                `${PINTEREST_API_BASE}/ad_accounts/${account.externalAccountId}/campaigns`,
                [{ id: String(campaign.externalCampaignId), status }],
                { headers: buildPinterestHeaders(accessToken), timeout: 15000 }
            );
            return { success: true, providerRawStatus: status, result: res.data };
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, `Failed to set Pinterest campaign status to ${status}`);
        }
    },

    async fetchInsights({ accessToken, account, startDate, endDate }) {
        const end = (endDate ? new Date(endDate) : new Date()).toISOString().slice(0, 10);
        const start = (startDate ? new Date(startDate) : new Date(Date.now() - 29 * 86400_000)).toISOString().slice(0, 10);
        try {
            const res = await axios.get(`${PINTEREST_API_BASE}/ad_accounts/${account.externalAccountId}/analytics`, {
                params: {
                    start_date: start,
                    end_date: end,
                    columns: "SPEND_IN_DOLLAR,IMPRESSION_1,CLICKTHROUGH_1,TOTAL_CONVERSIONS",
                    granularity: "TOTAL",
                },
                headers: buildPinterestHeaders(accessToken),
                timeout: 20000,
            });
            return (res.data || []).map((row, idx) => ({
                rowIndex: idx,
                date: row.DATE || end,
                spend: Number(row.SPEND_IN_DOLLAR || 0),
                impressions: Number(row.IMPRESSION_1 || 0),
                clicks: Number(row.CLICKTHROUGH_1 || 0),
                conversions: Number(row.TOTAL_CONVERSIONS || 0),
            }));
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to retrieve Pinterest Ads analytics");
        }
    },

    async listAudiences({ accessToken, account }) {
        try {
            const res = await axios.get(`${PINTEREST_API_BASE}/ad_accounts/${account.externalAccountId}/audiences`, {
                headers: buildPinterestHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.items || [];
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to list Pinterest Audiences");
        }
    },

    async createAudience({ accessToken, account, name, audienceType = "CUSTOMER_LIST", description = "" }) {
        try {
            const res = await axios.post(
                `${PINTEREST_API_BASE}/ad_accounts/${account.externalAccountId}/audiences`,
                {
                    name,
                    audience_type: audienceType,
                    description: description || "Created via Cortex AI Ads Suite",
                    rule: { engager_type: 1 },
                },
                { headers: buildPinterestHeaders(accessToken), timeout: 15000 }
            );
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to create Pinterest Audience");
        }
    },

    async listConversionTags({ accessToken, account }) {
        try {
            const res = await axios.get(`${PINTEREST_API_BASE}/ad_accounts/${account.externalAccountId}/conversion_tags`, {
                headers: buildPinterestHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.items || [];
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to list Pinterest Conversion Tags");
        }
    },

    async listPins({ accessToken }) {
        try {
            const res = await axios.get(`${PINTEREST_API_BASE}/pins`, {
                headers: buildPinterestHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.items || [];
        } catch (err) {
            throw classifyAdHttpError("Pinterest Ads API", err, "Failed to list Pinterest Pins");
        }
    },
};
