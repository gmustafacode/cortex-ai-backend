import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const SNAP_AUTH_URL = "https://accounts.snapchat.com/login/oauth2/authorize";
const SNAP_TOKEN_URL = "https://accounts.snapchat.com/login/oauth2/access_token";
const SNAP_ADS_BASE = "https://adsapi.snapchat.com/v1";
const SNAP_SCOPES = ["snapchat-marketing-api"];

function getCredentials() {
    return {
        clientId: (process.env.SNAPCHAT_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.SNAPCHAT_ADS_CLIENT_SECRET || "").trim(),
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
        return (process.env.SNAPCHAT_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("snapchat_ads")).trim();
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
};
