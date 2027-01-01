import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const REDDIT_AUTH_URL = "https://www.reddit.com/api/v1/authorize";
const REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token";
const REDDIT_ADS_BASE = "https://ads-api.reddit.com/api/v3";
const REDDIT_ADS_SCOPES = ["adsread", "adsconversions", "read", "identity"];

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("reddit_ads", "REDDIT_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("reddit_ads", "REDDIT_ADS_CLIENT_SECRET"),
    };
}

export function toRedditMicros(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num * 1_000_000);
}

export function validateRedditAdPayload({ account, ad }) {
    if (!account?.externalAccountId) {
        return { valid: false, code: "AD_ACCOUNT_UNAUTHORIZED", message: "Missing Reddit Ad Account ID." };
    }
    const headline = String(ad?.creative?.headline || "");
    if (headline.length > 300) {
        return { valid: false, code: "HEADLINE_TOO_LONG", message: `Reddit Ad headline (${headline.length}) exceeds 300 char limit.` };
    }
    return { valid: true };
}

function buildRedditHeaders(accessToken) {
    return {
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "CortexAI-Ads/1.0",
        "Content-Type": "application/json",
    };
}

export const redditAdsProvider = {
    key: "reddit_ads",
    label: "Reddit Ads API",
    company: "Reddit",
    authType: "oauth2",
    apiVersion: "v3",
    envVars: ["REDDIT_ADS_CLIENT_ID", "REDDIT_ADS_CLIENT_SECRET", "REDDIT_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires Reddit Ads API Developer Enrollment & Business Account authorization (separate from standard organic submit OAuth).",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        objectives: ["IMPRESSIONS", "CLICKS", "CONVERSIONS", "VIDEO_VIEWS"],
        formats: ["promoted_link", "image_post", "video_post", "carousel"],
        conversionTracking: ["reddit_pixel", "conversions_api"],
        audiences: ["custom", "retargeting"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret } = getCredentials();
        return Boolean(clientId && clientSecret);
    },

    getRedirectUri() {
        return (resolveAdProviderCredential("reddit_ads", "REDDIT_ADS_REDIRECT_URI") || getDefaultAdCallbackUrl("reddit_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId } = getCredentials();
        if (!clientId) {
            throw new AdProviderError("REDDIT_ADS_CLIENT_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            client_id: clientId,
            response_type: "code",
            state,
            redirect_uri: redirectUri || this.getRedirectUri(),
            duration: "permanent",
            scope: REDDIT_ADS_SCOPES.join(" "),
        });
        return `${REDDIT_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("Reddit Ads credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
            const res = await axios.post(
                REDDIT_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                }).toString(),
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization: `Basic ${basic}`,
                        "User-Agent": "CortexAI-Ads/1.0",
                    },
                    timeout: 15000,
                }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || null,
                expiresIn: res.data?.expires_in || 3600,
                grantedScopes: String(res.data?.scope || REDDIT_ADS_SCOPES.join(" ")).split(" "),
            };
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to exchange Reddit OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("Reddit Ads token refresh requires credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
            const res = await axios.post(
                REDDIT_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                }).toString(),
                {
                    headers: {
                        "Content-Type": "application/x-www-form-urlencoded",
                        Authorization: `Basic ${basic}`,
                        "User-Agent": "CortexAI-Ads/1.0",
                    },
                    timeout: 15000,
                }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || refreshToken,
                expiresIn: res.data?.expires_in || 3600,
            };
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Reddit Ads token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const headers = { Authorization: `Bearer ${accessToken}`, "User-Agent": "CortexAI-Ads/1.0" };
        try {
            const [meRes, bizRes] = await Promise.all([
                axios.get("https://oauth.reddit.com/api/v1/me", { headers, timeout: 15000 }),
                axios.get(`${REDDIT_ADS_BASE}/me/businesses`, { headers, timeout: 15000 }).catch(() => ({ data: { data: [] } })),
            ]);

            const accounts = [];
            for (const biz of bizRes.data?.data || []) {
                const accRes = await axios
                    .get(`${REDDIT_ADS_BASE}/businesses/${biz.id}/ad_accounts`, { headers, timeout: 15000 })
                    .catch(() => ({ data: { data: [] } }));
                for (const acc of accRes.data?.data || []) {
                    accounts.push({
                        externalAccountId: String(acc.id),
                        accountName: acc.name || `Reddit Ad Account ${acc.id}`,
                        currency: acc.currency || "USD",
                        timezone: acc.time_zone_id || "UTC",
                        status: "active",
                        permissionsGranted: REDDIT_ADS_SCOPES,
                        permissionsMissing: [],
                        restrictions: [],
                        assets: {},
                    });
                }
            }

            return {
                externalUserId: String(meRes.data?.id || "reddit_ads_user"),
                externalUserName: meRes.data?.name || "Reddit Advertiser",
                externalEmail: null,
                grantedScopes: REDDIT_ADS_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: "v3" },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to discover Reddit Ad accounts");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup }) {
        const check = validateRedditAdPayload({ account, ad: null });
        if (!check.valid) throw new AdProviderError(check.message, { code: check.code, status: 400 });

        const headers = buildRedditHeaders(accessToken);
        const adAccountId = String(account.externalAccountId).trim();

        try {
            const campRes = await axios.post(
                `${REDDIT_ADS_BASE}/ad_accounts/${adAccountId}/campaigns`,
                {
                    data: {
                        name: campaign.name,
                        objective: campaign.objective || "CLICKS",
                        configured_status: "PAUSED",
                        ...(campaign.startDate ? { start_time: new Date(campaign.startDate).toISOString() } : {}),
                        ...(campaign.endDate ? { end_time: new Date(campaign.endDate).toISOString() } : {}),
                    },
                },
                { headers, timeout: 20000 }
            );
            const externalCampaignId = campRes.data?.data?.id ? String(campRes.data.data.id) : null;
            if (!externalCampaignId) {
                throw new AdProviderError("Reddit Ads v3 did not return campaign ID.", { status: 502 });
            }

            const agRes = await axios.post(
                `${REDDIT_ADS_BASE}/ad_accounts/${adAccountId}/ad_groups`,
                {
                    data: {
                        campaign_id: externalCampaignId,
                        name: adGroup?.name || `${campaign.name} Ad Group`,
                        configured_status: "PAUSED",
                        goal_type: campaign.budgetType === "lifetime" ? "LIFETIME_SPEND" : "DAILY_SPEND",
                        goal_value: toRedditMicros(campaign.budgetAmount),
                        bid_type: campaign.bidStrategy === "MANUAL_BID" ? "CPC" : "CPC",
                        bid_value: toRedditMicros(campaign.bidCap || 0.5),
                        targeting: {
                            communities: adGroup?.targeting?.interests || [],
                            geolocations: (adGroup?.targeting?.locations || [{ country: "US" }]).map((l) => l.country || "US"),
                        },
                    },
                },
                { headers, timeout: 20000 }
            );
            const externalAdGroupId = agRes.data?.data?.id ? String(agRes.data.data.id) : null;

            return {
                externalCampaignId,
                externalAdGroupId,
                externalAdId: null,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: campRes.data?.data || null,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Reddit Ads API", err, "Reddit Ads campaign launch failed");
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
                `${REDDIT_ADS_BASE}/ad_accounts/${account.externalAccountId}/campaigns/${campaign.externalCampaignId}`,
                { data: { configured_status: status } },
                { headers: buildRedditHeaders(accessToken), timeout: 15000 }
            );
            return { success: true, providerRawStatus: status, result: res.data?.data };
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, `Failed to set Reddit campaign status to ${status}`);
        }
    },

    async fetchInsights({ accessToken, account, startDate, endDate }) {
        const end = (endDate ? new Date(endDate) : new Date()).toISOString().replace(/\.\d{3}Z$/, "Z");
        const start = (startDate ? new Date(startDate) : new Date(Date.now() - 14 * 86400_000)).toISOString().replace(/\.\d{3}Z$/, "Z");
        try {
            const res = await axios.post(
                `${REDDIT_ADS_BASE}/ad_accounts/${account.externalAccountId}/reports`,
                {
                    data: {
                        starts_at: start,
                        ends_at: end,
                        group_by: ["CAMPAIGN_ID"],
                        fields: ["IMPRESSIONS", "CLICKS", "SPEND", "CONVERSIONS"],
                    },
                },
                { headers: buildRedditHeaders(accessToken), timeout: 20000 }
            );
            return (res.data?.data?.metrics || []).map((row) => ({
                campaignId: row.campaign_id || null,
                impressions: Number(row.impressions || 0),
                clicks: Number(row.clicks || 0),
                spend: Number(((Number(row.spend || 0)) / 1_000_000).toFixed(2)),
                conversions: Number(row.conversions || 0),
            }));
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to retrieve Reddit Ads report");
        }
    },

    async listCustomAudiences({ accessToken, account }) {
        try {
            const res = await axios.get(`${REDDIT_ADS_BASE}/ad_accounts/${account.externalAccountId}/custom_audiences`, {
                headers: buildRedditHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to list Reddit Custom Audiences");
        }
    },

    async listPixels({ accessToken, account }) {
        try {
            const res = await axios.get(`${REDDIT_ADS_BASE}/ad_accounts/${account.externalAccountId}/pixels`, {
                headers: buildRedditHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to list Reddit Pixels");
        }
    },

    async sendConversionsEvent({ accessToken, pixelId, testMode = false, eventType = "PageVisit", eventId }) {
        try {
            const res = await axios.post(
                `https://ads-api.reddit.com/api/v2.0/conversions/events/${pixelId}`,
                {
                    test_mode: Boolean(testMode),
                    events: [
                        {
                            event_at: new Date().toISOString(),
                            event_type: { tracking_type: eventType },
                            event_metadata: { conversion_id: String(eventId || Date.now()) },
                        },
                    ],
                },
                { headers: buildRedditHeaders(accessToken), timeout: 15000 }
            );
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to send Reddit Conversions API event");
        }
    },

    async searchSubreddits({ accessToken, query }) {
        try {
            const res = await axios.get(`https://oauth.reddit.com/api/subreddit_autocomplete_v2`, {
                params: { query: String(query || ""), limit: 15 },
                headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": "CortexAI-Ads/1.0" },
                timeout: 15000,
            });
            return (res.data?.data?.children || []).map((c) => ({
                id: c.data?.id,
                name: c.data?.display_name_prefixed || `r/${c.data?.display_name}`,
                subscribers: c.data?.subscribers || 0,
            }));
        } catch (err) {
            throw classifyAdHttpError("Reddit Ads API", err, "Failed to search targetable Reddit communities");
        }
    },
};
