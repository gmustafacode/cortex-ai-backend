import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const X_AUTH_URL = "https://twitter.com/i/oauth2/authorize";
const X_TOKEN_URL = "https://api.twitter.com/2/oauth2/token";
const X_ADS_BASE = "https://ads-api.x.com/12";
const X_ADS_SCOPES = ["tweet.read", "users.read", "ads.read", "ads.write", "offline.access"];

function getCredentials() {
    return {
        clientId: (process.env.X_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.X_ADS_CLIENT_SECRET || "").trim(),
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
        return (process.env.X_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("x_ads")).trim();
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
};
