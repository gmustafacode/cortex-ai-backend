import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const X_AUTH_URL = "https://twitter.com/i/oauth2/authorize";
const X_TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
const X_ADS_BASE = "https://ads-api.x.com/12";
const X_ADS_SCOPES = ["tweet.read", "users.read", "ads.read", "ads.write", "offline.access"];

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("x_ads", "X_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("x_ads", "X_ADS_CLIENT_SECRET"),
    };
}

export function toXMicroAmount(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num * 1_000_000);
}

export function validateXCampaignPayload({ account, campaign, ad, fundingInstrumentId = null }) {
    if (!account?.externalAccountId) {
        return { valid: false, code: "AD_ACCOUNT_UNAUTHORIZED", message: "Missing X Ads Account ID." };
    }
    const text = String(ad?.creative?.primaryText || campaign?.name || "");
    if (text.length > 280) {
        return { valid: false, code: "TEXT_TOO_LONG", message: `X Ads promoted post text (${text.length}) exceeds 280 character limit.` };
    }
    if (fundingInstrumentId !== undefined && fundingInstrumentId !== null && !String(fundingInstrumentId).trim()) {
        return { valid: false, code: "FUNDING_INSTRUMENT_REQUIRED", message: "A valid X Ads funding instrument is required." };
    }
    return { valid: true };
}

function buildXHeaders(accessToken) {
    return {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
    };
}

export const xAdsProvider = {
    key: "x_ads",
    label: "X Ads API",
    company: "X",
    authType: "oauth2",
    usesPkce: true,
    apiVersion: "v12",
    envVars: ["X_ADS_CLIENT_ID", "X_ADS_CLIENT_SECRET", "X_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires approved X Ads API developer access & whitelisted X Ads Account (standard X v2 organic tweet OAuth cannot access ads-api.x.com).",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        lineItems: true,
        objectives: ["REACH", "ENGAGEMENTS", "WEBSITE_CLICKS", "VIDEO_VIEWS", "FOLLOWERS", "APP_INSTALLS"],
        formats: ["promoted_post", "image_ad", "video_ad", "carousel"],
        conversionTracking: ["x_pixel", "conversion_api"],
        audiences: ["tailored_audiences"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret } = getCredentials();
        return Boolean(clientId && clientSecret);
    },

    getRedirectUri() {
        return (resolveAdProviderCredential("x_ads", "X_ADS_REDIRECT_URI") || getDefaultAdCallbackUrl("x_ads")).trim();
    },

    getAuthUrl({ state, codeChallenge, redirectUri }) {
        const { clientId } = getCredentials();
        if (!clientId) {
            throw new AdProviderError("X_ADS_CLIENT_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirectUri || this.getRedirectUri(),
            scope: X_ADS_SCOPES.join(" "),
            state,
            code_challenge: codeChallenge || "",
            code_challenge_method: "S256",
        });
        return `${X_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, codeVerifier, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("X Ads OAuth credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
            const res = await axios.post(
                X_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "authorization_code",
                    code,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                    code_verifier: codeVerifier || "",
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
                expiresIn: res.data?.expires_in || 7200,
                grantedScopes: String(res.data?.scope || X_ADS_SCOPES.join(" ")).split(" "),
            };
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to exchange X Ads OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("X Ads refresh requires client credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const basic = Buffer.from(`${clientId}:${clientSecret}`).toString("base64");
            const res = await axios.post(
                X_TOKEN_URL,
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
                expiresIn: res.data?.expires_in || 7200,
            };
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to refresh X Ads access token");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        try {
            const [meRes, adsRes] = await Promise.all([
                axios.get("https://api.x.com/2/users/me", {
                    headers: { Authorization: `Bearer ${accessToken}` },
                    timeout: 15000,
                }),
                axios.get(`${X_ADS_BASE}/accounts`, {
                    headers: { Authorization: `Bearer ${accessToken}` },
                    timeout: 15000,
                }),
            ]);

            const accounts = (adsRes.data?.data || []).map((acc) => ({
                externalAccountId: String(acc.id),
                accountName: acc.name || `X Ads ${acc.id}`,
                currency: acc.currency || "USD",
                timezone: acc.timezone || "UTC",
                status: String(acc.approval_status || "").toUpperCase() === "ACCEPTED" ? "active" : "pending_review",
                providerRawStatus: acc.approval_status || "UNKNOWN",
                permissionsGranted: X_ADS_SCOPES,
                permissionsMissing: [],
                restrictions: acc.deleted ? ["Deleted X Ads account"] : [],
                assets: {},
            }));

            return {
                externalUserId: String(meRes.data?.data?.id || "x_ads_user"),
                externalUserName: meRes.data?.data?.username || meRes.data?.data?.name || "X Ads User",
                externalEmail: null,
                grantedScopes: X_ADS_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: "v12" },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to discover X Ads accounts");
        }
    },

    async listFundingInstruments({ accessToken, account }) {
        const headers = buildXHeaders(accessToken);
        try {
            const res = await axios.get(`${X_ADS_BASE}/accounts/${account.externalAccountId}/funding_instruments`, {
                headers,
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to fetch X Ads funding instruments");
        }
    },

    async listCampaigns({ accessToken, account }) {
        const headers = buildXHeaders(accessToken);
        try {
            const res = await axios.get(`${X_ADS_BASE}/accounts/${account.externalAccountId}/campaigns`, {
                headers,
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to list X Ads campaigns");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const headers = buildXHeaders(accessToken);
        const accountId = String(account?.externalAccountId || "").trim();

        const instruments = await this.listFundingInstruments({ accessToken, account }).catch(() => []);
        const fundingInstrumentId =
            campaign?.providerSpecificConfig?.fundingInstrumentId ||
            instruments.find((f) => f.able_to_fund !== false)?.id ||
            instruments[0]?.id ||
            null;

        if (!fundingInstrumentId) {
            throw new AdProviderError(
                "X Ads account does not have an active funding instrument configured.",
                { code: "FUNDING_INSTRUMENT_REQUIRED", status: 400 }
            );
        }

        const check = validateXCampaignPayload({ account, campaign, ad, fundingInstrumentId });
        if (!check.valid) {
            throw new AdProviderError(check.message, { code: check.code, status: 400 });
        }

        try {
            const startTime = (campaign.startDate ? new Date(campaign.startDate) : new Date()).toISOString();
            const campBody = {
                name: campaign.name,
                funding_instrument_id: fundingInstrumentId,
                entity_status: "PAUSED",
                daily_budget_amount_local_micro: toXMicroAmount(campaign.budgetAmount),
                start_time: startTime,
                ...(campaign.endDate ? { end_time: new Date(campaign.endDate).toISOString() } : {}),
            };
            if (campaign.budgetType === "campaign_total" || campaign.budgetType === "lifetime") {
                campBody.total_budget_amount_local_micro = toXMicroAmount(campaign.budgetAmount);
                delete campBody.daily_budget_amount_local_micro;
            }

            const campRes = await axios.post(`${X_ADS_BASE}/accounts/${accountId}/campaigns`, campBody, {
                headers,
                timeout: 20000,
            });
            const externalCampaignId = campRes.data?.data?.id ? String(campRes.data.data.id) : null;
            if (!externalCampaignId) {
                throw new AdProviderError("X Ads API did not return a campaign ID.", { status: 502 });
            }

            let externalAdGroupId = null;
            let externalAdId = null;

            // Create Line Item
            const objectiveMap = {
                REACH: "REACH",
                ENGAGEMENTS: "ENGAGEMENTS",
                WEBSITE_CLICKS: "WEBSITE_CLICKS",
                VIDEO_VIEWS: "VIDEO_VIEWS",
                FOLLOWERS: "FOLLOWERS",
                APP_INSTALLS: "APP_INSTALLS",
            };
            const liRes = await axios.post(
                `${X_ADS_BASE}/accounts/${accountId}/line_items`,
                {
                    campaign_id: externalCampaignId,
                    name: adGroup?.name || `${campaign.name} Line Item`,
                    product_type: "PROMOTED_TWEETS",
                    placements: ["ALL_ON_TWITTER"],
                    objective: objectiveMap[campaign.objective] || "WEBSITE_CLICKS",
                    bid_strategy: campaign.bidStrategy === "MAX" ? "MAX" : campaign.bidStrategy === "TARGET" ? "TARGET" : "AUTO",
                    entity_status: "PAUSED",
                    ...(campaign.bidCap ? { bid_amount_local_micro: toXMicroAmount(campaign.bidCap) } : {}),
                },
                { headers, timeout: 20000 }
            );
            externalAdGroupId = liRes.data?.data?.id ? String(liRes.data.data.id) : null;

            // Attach promoted post if tweet ID supplied
            const tweetId = ad?.creative?.externalPostId || ad?.creative?.sparkAdPostId || null;
            if (externalAdGroupId && tweetId) {
                const ptRes = await axios
                    .post(
                        `${X_ADS_BASE}/accounts/${accountId}/promoted_tweets`,
                        { line_item_id: externalAdGroupId, tweet_ids: String(tweetId) },
                        { headers, timeout: 15000 }
                    )
                    .catch(() => null);
                const ptList = ptRes?.data?.data;
                if (Array.isArray(ptList) && ptList[0]?.id) externalAdId = String(ptList[0].id);
            }

            return {
                externalCampaignId,
                externalAdGroupId,
                externalAdId,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: campRes.data?.data || null,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("X Ads API", err, "X Ads campaign launch failed");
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
                `${X_ADS_BASE}/accounts/${account.externalAccountId}/campaigns/${campaign.externalCampaignId}`,
                { entity_status: status },
                { headers: buildXHeaders(accessToken), timeout: 15000 }
            );
            return { success: true, providerRawStatus: status, result: res.data?.data };
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, `Failed to set X Ads campaign status to ${status}`);
        }
    },

    async fetchInsights({ accessToken, account, entityType = "CAMPAIGN", startTime, endTime }) {
        const headers = buildXHeaders(accessToken);
        const end = endTime ? new Date(endTime) : new Date();
        const start = startTime ? new Date(startTime) : new Date(end.getTime() - 14 * 86400_000);
        try {
            const campaigns = await this.listCampaigns({ accessToken, account }).catch(() => []);
            const entityIds = campaigns.slice(0, 20).map((c) => c.id);
            if (entityIds.length === 0) return [];

            const res = await axios.get(`${X_ADS_BASE}/stats/accounts/${account.externalAccountId}`, {
                params: {
                    entity: entityType,
                    entity_ids: entityIds.join(","),
                    start_time: start.toISOString().replace(/\.\d{3}Z$/, "Z"),
                    end_time: end.toISOString().replace(/\.\d{3}Z$/, "Z"),
                    granularity: "TOTAL",
                    placement: "ALL_ON_TWITTER",
                    metric_groups: "ENGAGEMENT,BILLING,WEB_CONVERSION",
                },
                headers,
                timeout: 20000,
            });
            return (res.data?.data || []).map((row) => {
                const m = row.id_data?.[0]?.metrics || {};
                const spendMicro = Number(m.billed_charge_local_micro?.[0] || 0);
                return {
                    entityId: row.id,
                    impressions: Number(m.impressions?.[0] || 0),
                    clicks: Number(m.clicks?.[0] || m.url_clicks?.[0] || 0),
                    spend: Number((spendMicro / 1_000_000).toFixed(2)),
                    engagements: Number(m.engagements?.[0] || 0),
                    conversions: Number(m.conversion_purchases?.[0]?.metric || 0),
                };
            });
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to retrieve X Ads insights");
        }
    },

    async fetchTailoredAudiences({ accessToken, account }) {
        try {
            const res = await axios.get(`${X_ADS_BASE}/accounts/${account.externalAccountId}/custom_audiences`, {
                headers: buildXHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to list X Custom Audiences");
        }
    },

    async createTailoredAudience({ accessToken, account, name, listType = "EMAIL" }) {
        try {
            const res = await axios.post(
                `${X_ADS_BASE}/accounts/${account.externalAccountId}/custom_audiences`,
                { name, list_type: listType },
                { headers: buildXHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.data;
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to create X Custom Audience");
        }
    },

    async listConversionTags({ accessToken, account }) {
        try {
            const res = await axios.get(`${X_ADS_BASE}/accounts/${account.externalAccountId}/web_event_tags`, {
                headers: buildXHeaders(accessToken),
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to list X Web Event Tags");
        }
    },

    async sendConversionEvent({ accessToken, pixelId, eventId, conversionTime, eventName = "PageView", value = 0, currency = "USD" }) {
        try {
            const res = await axios.post(
                `${X_ADS_BASE}/measurement/conversions/${pixelId}`,
                {
                    conversions: [
                        {
                            conversion_time: conversionTime || new Date().toISOString(),
                            event_id: eventId,
                            identifiers: [],
                            number_items: 1,
                            price_currency: currency,
                            value: String(value || 0),
                            conversion_id: String(eventId || Date.now()),
                            description: eventName,
                        },
                    ],
                },
                { headers: buildXHeaders(accessToken), timeout: 15000 }
            );
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("X Ads API", err, "Failed to dispatch X Conversion API event");
        }
    },
};
