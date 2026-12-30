import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const MS_AUTH_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
const MS_TOKEN_URL = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const MS_SCOPES = ["https://ads.microsoft.com/msads.manage", "offline_access", "openid", "profile", "email"];

function getCredentials() {
    return {
        clientId: (process.env.MICROSOFT_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.MICROSOFT_ADS_CLIENT_SECRET || "").trim(),
        developerToken: (process.env.MICROSOFT_ADS_DEVELOPER_TOKEN || "").trim(),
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
        return (process.env.MICROSOFT_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("microsoft_ads")).trim();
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

    async discoverAccountsAndAssets({ accessToken }) {
        const { developerToken } = getCredentials();
        try {
            const res = await axios.post(
                "https://clientcenter.api.bingads.microsoft.com/CustomerManagement/v13/AccountsInfo/Find",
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
                assets: {},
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
};
