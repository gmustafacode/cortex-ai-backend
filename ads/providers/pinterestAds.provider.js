import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const PINTEREST_AUTH_URL = "https://www.pinterest.com/oauth/";
const PINTEREST_TOKEN_URL = "https://api.pinterest.com/v5/oauth/token";
const PINTEREST_API_BASE = "https://api.pinterest.com/v5";
const PINTEREST_ADS_SCOPES = ["ads:read", "ads:write", "boards:read", "pins:read", "user_accounts:read"];

function getCredentials() {
    return {
        appId: (process.env.PINTEREST_ADS_APP_ID || "").trim(),
        appSecret: (process.env.PINTEREST_ADS_APP_SECRET || "").trim(),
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
        return (process.env.PINTEREST_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("pinterest_ads")).trim();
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
};
