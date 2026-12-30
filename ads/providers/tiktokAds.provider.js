import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const TIKTOK_ADS_AUTH_URL = "https://business-api.tiktok.com/portal/auth";
const TIKTOK_ADS_BASE = "https://business-api.tiktok.com/open_api/v1.3";

function getCredentials() {
    return {
        appId: (process.env.TIKTOK_ADS_APP_ID || "").trim(),
        secret: (process.env.TIKTOK_ADS_SECRET || "").trim(),
    };
}

export const tiktokAdsProvider = {
    key: "tiktok_ads",
    label: "TikTok Ads (Marketing API & Business Center)",
    company: "TikTok",
    authType: "oauth2",
    apiVersion: "v1.3",
    envVars: ["TIKTOK_ADS_APP_ID", "TIKTOK_ADS_SECRET", "TIKTOK_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires an approved TikTok For Business Marketing API app (distinct from organic TikTok Login Kit) and Advertiser permission scopes for Business Center, Campaign Management, Creative, and Pixel/Events API.",
    capabilities: {
        oauth2: true,
        refreshToken: false,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        objectives: ["REACH", "TRAFFIC", "VIDEO_VIEWS", "LEAD_GENERATION", "APP_PROMOTION", "WEB_CONVERSIONS", "PRODUCT_SALES"],
        formats: ["in_feed_video", "spark_ads", "image_ads", "carousel_catalog"],
        conversionTracking: ["tiktok_pixel", "events_api"],
        audiences: ["custom", "lookalike"],
        analytics: true,
    },

    isConfigured() {
        const { appId, secret } = getCredentials();
        return Boolean(appId && secret);
    },

    getRedirectUri() {
        return (process.env.TIKTOK_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("tiktok_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { appId } = getCredentials();
        if (!appId) {
            throw new AdProviderError("TIKTOK_ADS_APP_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            app_id: appId,
            state,
            redirect_uri: redirectUri || this.getRedirectUri(),
        });
        return `${TIKTOK_ADS_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code }) {
        const { appId, secret } = getCredentials();
        if (!appId || !secret) {
            throw new AdProviderError("TikTok Marketing API credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                `${TIKTOK_ADS_BASE}/oauth2/access_token/`,
                { app_id: appId, secret, auth_code: code },
                { timeout: 15000 }
            );
            const data = res.data?.data;
            if (!data?.access_token) {
                throw new AdProviderError(res.data?.message || "TikTok Marketing API did not return an access token.", {
                    code: "PROVIDER_API_ERROR",
                    status: 400,
                });
            }
            return {
                accessToken: data.access_token,
                refreshToken: null,
                expiresIn: null, // TikTok Business API tokens are long-lived until revoked
                grantedScopes: Array.isArray(data.scope) ? data.scope.map(String) : ["ad_account.read", "campaign.manage", "reporting.read"],
                advertiserIds: data.advertiser_ids || [],
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to exchange TikTok Ads auth_code");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const { appId, secret } = getCredentials();
        try {
            const [advRes, bcRes] = await Promise.all([
                axios.get(`${TIKTOK_ADS_BASE}/oauth2/advertiser/get/`, {
                    params: { app_id: appId, secret },
                    headers: { "Access-Token": accessToken },
                    timeout: 15000,
                }),
                axios
                    .get(`${TIKTOK_ADS_BASE}/bc/get/`, {
                        headers: { "Access-Token": accessToken },
                        timeout: 15000,
                    })
                    .catch(() => ({ data: { data: { list: [] } } })),
            ]);

            const advList = advRes.data?.data?.list || [];
            const bcs = (bcRes.data?.data?.list || []).map((b) => ({
                id: String(b.bc_info?.bc_id || b.bc_id),
                name: b.bc_info?.name || "TikTok Business Center",
            }));

            const accounts = [];
            for (const adv of advList) {
                const advId = String(adv.advertiser_id);
                const pixelRes = await axios
                    .get(`${TIKTOK_ADS_BASE}/pixel/list/`, {
                        params: { advertiser_id: advId, page_size: 20 },
                        headers: { "Access-Token": accessToken },
                        timeout: 10000,
                    })
                    .catch(() => ({ data: { data: { pixels: [] } } }));

                const pixels = (pixelRes.data?.data?.pixels || []).map((px) => ({
                    id: String(px.pixel_id),
                    name: px.pixel_name || px.pixel_id,
                    type: "tiktok_pixel",
                }));

                accounts.push({
                    externalAccountId: advId,
                    accountName: adv.advertiser_name || `TikTok Advertiser ${advId}`,
                    currency: adv.currency || "USD",
                    timezone: adv.timezone || "UTC",
                    status: "active",
                    permissionsGranted: ["ad_account.read", "campaign.manage", "creative.manage", "reporting.read"],
                    permissionsMissing: [],
                    restrictions: [],
                    assets: {
                        businessCenterIds: bcs,
                        pixels,
                        eventsApiConfigured: pixels.length > 0,
                    },
                });
            }

            return {
                externalUserId: String(advList[0]?.advertiser_id || "tiktok_business_user"),
                externalUserName: advList[0]?.advertiser_name || "TikTok Ads Manager",
                externalEmail: null,
                grantedScopes: ["ad_account.read", "campaign.manage", "reporting.read"],
                missingScopes: [],
                providerMetadata: { businessCenters: bcs },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to list TikTok advertiser accounts");
        }
    },
};
