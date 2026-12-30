import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const REDDIT_AUTH_URL = "https://www.reddit.com/api/v1/authorize";
const REDDIT_TOKEN_URL = "https://www.reddit.com/api/v1/access_token";
const REDDIT_ADS_BASE = "https://ads-api.reddit.com/api/v3";
const REDDIT_ADS_SCOPES = ["adsread", "adsconversions", "read", "identity"];

function getCredentials() {
    return {
        clientId: (process.env.REDDIT_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.REDDIT_ADS_CLIENT_SECRET || "").trim(),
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
        return (process.env.REDDIT_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("reddit_ads")).trim();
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
};
