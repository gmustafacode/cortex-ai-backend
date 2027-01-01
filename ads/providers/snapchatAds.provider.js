import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const SNAP_AUTH_URL = "https://accounts.snapchat.com/login/oauth2/authorize";
const SNAP_TOKEN_URL = "https://accounts.snapchat.com/login/oauth2/access_token";
const SNAP_ADS_BASE = "https://adsapi.snapchat.com/v1";
const SNAP_SCOPES = ["snapchat-marketing-api"];

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("snapchat_ads", "SNAPCHAT_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("snapchat_ads", "SNAPCHAT_ADS_CLIENT_SECRET"),
    };
}

export function toSnapMicroCurrency(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num * 1_000_000);
}

export function validateSnapchatAdPayload({ account, ad }) {
    if (!account?.externalAccountId) {
        return { valid: false, code: "AD_ACCOUNT_UNAUTHORIZED", message: "Missing Snapchat Ad Account ID." };
    }
    const headline = String(ad?.creative?.headline || "");
    if (headline.length > 34) {
        return { valid: false, code: "HEADLINE_TOO_LONG", message: `Snapchat headline (${headline.length}) exceeds 34 char limit.` };
    }
    return { valid: true };
}

function buildSnapHeaders(accessToken) {
    return {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
    };
}

export const snapchatAdsProvider = {
    key: "snapchat_ads",
    label: "Snapchat Marketing API",
    company: "Snapchat",
    authType: "oauth2",
    apiVersion: "v1",
    envVars: ["SNAPCHAT_ADS_CLIENT_ID", "SNAPCHAT_ADS_CLIENT_SECRET", "SNAPCHAT_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires approved Snapchat Marketing API App and Snapchat Business Organization Ad Account authorization.",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adSquads: true,
        objectives: ["AWARENESS", "TRAFFIC", "VIDEO_VIEWS", "LEAD_GENERATION", "WEB_CONVERSIONS", "APP_INSTALLS"],
        formats: ["snap_ad", "story_ad", "collection_ad"],
        conversionTracking: ["snap_pixel", "conversions_api"],
        audiences: ["snap_audience_match", "lookalike"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret } = getCredentials();
        return Boolean(clientId && clientSecret);
    },

    getRedirectUri() {
        return (resolveAdProviderCredential("snapchat_ads", "SNAPCHAT_ADS_REDIRECT_URI") || getDefaultAdCallbackUrl("snapchat_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId } = getCredentials();
        if (!clientId) {
            throw new AdProviderError("SNAPCHAT_ADS_CLIENT_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirectUri || this.getRedirectUri(),
            response_type: "code",
            scope: SNAP_SCOPES.join(" "),
            state,
        });
        return `${SNAP_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("Snapchat Marketing API credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                SNAP_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                    client_id: clientId,
                    client_secret: clientSecret,
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || null,
                expiresIn: res.data?.expires_in || 1800,
                grantedScopes: SNAP_SCOPES,
            };
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to exchange Snapchat OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("Snapchat refresh requires client credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const res = await axios.post(
                SNAP_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                    client_id: clientId,
                    client_secret: clientSecret,
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || refreshToken,
                expiresIn: res.data?.expires_in || 1800,
            };
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Snapchat token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const headers = { Authorization: `Bearer ${accessToken}` };
        try {
            const [meRes, orgRes] = await Promise.all([
                axios.get(`${SNAP_ADS_BASE}/me`, { headers, timeout: 15000 }),
                axios.get(`${SNAP_ADS_BASE}/me/organizations?with_ad_accounts=true`, { headers, timeout: 15000 }),
            ]);

            const accounts = [];
            for (const item of orgRes.data?.organizations || []) {
                const org = item.organization || item;
                for (const acc of org.ad_accounts || []) {
                    accounts.push({
                        externalAccountId: String(acc.id),
                        accountName: acc.name || `Snapchat Ad Account ${acc.id}`,
                        currency: acc.currency || "USD",
                        timezone: acc.timezone || "UTC",
                        status: String(acc.status || "ACTIVE").toLowerCase() === "active" ? "active" : "restricted",
                        providerRawStatus: acc.status || "ACTIVE",
                        permissionsGranted: SNAP_SCOPES,
                        permissionsMissing: [],
                        restrictions: [],
                        assets: {},
                    });
                }
            }

            return {
                externalUserId: String(meRes.data?.me?.id || "snap_user"),
                externalUserName: meRes.data?.me?.display_name || meRes.data?.me?.email || "Snapchat Advertiser",
                externalEmail: meRes.data?.me?.email || null,
                grantedScopes: SNAP_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: "v1" },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to discover Snapchat Ad Accounts");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const check = validateSnapchatAdPayload({ account, ad });
        if (!check.valid) throw new AdProviderError(check.message, { code: check.code, status: 400 });

        const headers = buildSnapHeaders(accessToken);
        const adAccountId = String(account.externalAccountId).trim();
        const microBudget = toSnapMicroCurrency(campaign.budgetAmount);

        try {
            const campRes = await axios.post(
                `${SNAP_ADS_BASE}/adaccounts/${adAccountId}/campaigns`,
                {
                    campaigns: [
                        {
                            name: campaign.name,
                            ad_account_id: adAccountId,
                            status: "PAUSED",
                            start_time: (campaign.startDate ? new Date(campaign.startDate) : new Date()).toISOString(),
                            ...(campaign.endDate ? { end_time: new Date(campaign.endDate).toISOString() } : {}),
                            ...(campaign.budgetType === "lifetime"
                                ? { lifetime_spend_cap_micro: microBudget }
                                : { daily_budget_micro: microBudget }),
                        },
                    ],
                },
                { headers, timeout: 20000 }
            );
            const createdCamp = campRes.data?.campaigns?.[0]?.campaign;
            const externalCampaignId = createdCamp?.id ? String(createdCamp.id) : null;
            if (!externalCampaignId) {
                throw new AdProviderError("Snapchat Marketing API did not return a campaign ID.", { status: 502 });
            }

            const sqRes = await axios.post(
                `${SNAP_ADS_BASE}/campaigns/${externalCampaignId}/adsquads`,
                {
                    adsquads: [
                        {
                            name: adGroup?.name || `${campaign.name} Ad Squad`,
                            campaign_id: externalCampaignId,
                            type: "SNAP_ADS",
                            status: "PAUSED",
                            optimization_goal: campaign.optimizationGoal || "SWIPES",
                            billing_event: "IMPRESSION",
                            daily_budget_micro: microBudget,
                            auto_bid: true,
                            targeting: {
                                geos: (adGroup?.targeting?.locations || [{ country: "us" }]).map((l) => ({
                                    country_code: String(l.country || "us").toLowerCase(),
                                })),
                            },
                        },
                    ],
                },
                { headers, timeout: 20000 }
            );
            const createdSq = sqRes.data?.adsquads?.[0]?.adsquad;
            const externalAdGroupId = createdSq?.id ? String(createdSq.id) : null;

            return {
                externalCampaignId,
                externalAdGroupId,
                externalAdId: null,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: createdCamp || null,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Snapchat Marketing API", err, "Snapchat campaign launch failed");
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
            const res = await axios.put(
                `${SNAP_ADS_BASE}/adaccounts/${account.externalAccountId}/campaigns`,
                { campaigns: [{ id: campaign.externalCampaignId, status }] },
                { headers: buildSnapHeaders(accessToken), timeout: 15000 }
            );
            return { success: true, providerRawStatus: status, result: res.data };
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, `Failed to set Snapchat campaign status to ${status}`);
        }
    },

    async fetchInsights({ accessToken, account, startTime, endTime }) {
        const end = (endTime ? new Date(endTime) : new Date()).toISOString();
        const start = (startTime ? new Date(startTime) : new Date(Date.now() - 14 * 86400_000)).toISOString();
        try {
            const res = await axios.get(`${SNAP_ADS_BASE}/adaccounts/${account.externalAccountId}/stats`, {
                params: {
                    granularity: "TOTAL",
                    start_time: start,
                    end_time: end,
                    fields: "impressions,swipes,spend,conversion_purchases",
                },
                headers: buildSnapHeaders(accessToken),
                timeout: 20000,
            });
            return (res.data?.total_stats || []).map((row, idx) => {
                const s = row.total_stat?.stats || row.stats || {};
                return {
                    rowIndex: idx,
                    impressions: Number(s.impressions || 0),
                    clicks: Number(s.swipes || 0),
                    spend: Number(((Number(s.spend || 0)) / 1_000_000).toFixed(2)),
                    conversions: Number(s.conversion_purchases || 0),
                };
            });
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to retrieve Snapchat Ads stats");
        }
    },

    async listSegments({ accessToken, account }) {
        try {
            const res = await axios.get(`${SNAP_ADS_BASE}/adaccounts/${account.externalAccountId}/segments`, {
                headers: buildSnapHeaders(accessToken),
                timeout: 15000,
            });
            return (res.data?.segments || []).map((s) => s.segment || s);
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to list Snapchat Audience Segments");
        }
    },

    async createSegment({ accessToken, account, name, sourceType = "FIRST_PARTY" }) {
        try {
            const res = await axios.post(
                `${SNAP_ADS_BASE}/adaccounts/${account.externalAccountId}/segments`,
                {
                    segments: [
                        {
                            name,
                            ad_account_id: account.externalAccountId,
                            source_type: sourceType,
                            retention_in_days: 180,
                        },
                    ],
                },
                { headers: buildSnapHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.segments?.[0]?.segment || res.data;
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to create Snapchat Segment");
        }
    },

    async listPixels({ accessToken, account }) {
        try {
            const res = await axios.get(`${SNAP_ADS_BASE}/adaccounts/${account.externalAccountId}/pixels`, {
                headers: buildSnapHeaders(accessToken),
                timeout: 15000,
            });
            return (res.data?.pixels || []).map((p) => p.pixel || p);
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to list Snap Pixels");
        }
    },

    async sendCapiEvent({ accessToken, pixelId, eventType = "PAGE_VIEW", eventConversionType = "WEB", price = 0, currency = "USD" }) {
        try {
            const res = await axios.post(
                `https://tr.snapchat.com/v2/conversion`,
                {
                    pixel_id: pixelId,
                    event_type: eventType,
                    event_conversion_type: eventConversionType,
                    timestamp: Math.floor(Date.now() / 1000),
                    price: String(price || 0),
                    currency,
                },
                { headers: buildSnapHeaders(accessToken), timeout: 15000 }
            );
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("Snapchat Marketing API", err, "Failed to send Snapchat CAPI event");
        }
    },
};
