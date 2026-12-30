import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_ADS_API_VERSION = process.env.GOOGLE_ADS_API_VERSION || "v18";
const GOOGLE_ADS_BASE = `https://googleads.googleapis.com/${GOOGLE_ADS_API_VERSION}`;

const GOOGLE_ADS_SCOPES = [
    "https://www.googleapis.com/auth/adwords",
    "https://www.googleapis.com/auth/youtube.readonly",
    "https://www.googleapis.com/auth/userinfo.email",
    "https://www.googleapis.com/auth/userinfo.profile",
];

function getCredentials() {
    return {
        clientId: (process.env.GOOGLE_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim(),
        developerToken: (process.env.GOOGLE_ADS_DEVELOPER_TOKEN || "").trim(),
    };
}

export const googleAdsProvider = {
    key: "google_ads",
    label: "Google Ads & YouTube Advertising",
    company: "Google",
    authType: "oauth2",
    apiVersion: GOOGLE_ADS_API_VERSION,
    envVars: ["GOOGLE_ADS_CLIENT_ID", "GOOGLE_ADS_CLIENT_SECRET", "GOOGLE_ADS_DEVELOPER_TOKEN", "GOOGLE_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires an approved Google Ads Developer Token (Basic or Standard Access for production accounts; Explorer/Test Token works ONLY against Test Manager Accounts) plus OAuth consent verification for `adwords`. YouTube paid advertising runs through Google Ads (Demand Gen / Video reporting); legacy Video campaigns have API modification restrictions.",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        campaignTypes: ["SEARCH", "DISPLAY", "PERFORMANCE_MAX", "SHOPPING", "DEMAND_GEN", "APP", "VIDEO_REPORTING_AND_ELIGIBLE_FLOWS"],
        youtubeWorkflowNote:
            "YouTube campaigns use Google Ads API (Demand Gen for programmatic video campaign creation; legacy VIDEO campaign types are read/report-only in official Google Ads API).",
        formats: ["responsive_search_ad", "responsive_display_ad", "demand_gen_video", "shopping_product", "app_ad"],
        conversionTracking: ["google_ads_conversion_action", "enhanced_conversions", "merchant_center_feed"],
        audiences: ["customer_match", "remarketing", "custom_segments"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret, developerToken } = getCredentials();
        return Boolean(clientId && clientSecret && developerToken);
    },

    getRedirectUri() {
        return (process.env.GOOGLE_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("google_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId, developerToken } = getCredentials();
        if (!clientId || !developerToken) {
            throw new AdProviderError(
                "Google Ads API requires GOOGLE_ADS_CLIENT_ID, GOOGLE_ADS_CLIENT_SECRET, and GOOGLE_ADS_DEVELOPER_TOKEN.",
                { code: "AD_PROVIDER_NOT_CONFIGURED", status: 503 }
            );
        }
        const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirectUri || this.getRedirectUri(),
            response_type: "code",
            access_type: "offline",
            prompt: "consent",
            state,
            scope: GOOGLE_ADS_SCOPES.join(" "),
        });
        return `${GOOGLE_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("Google Ads OAuth client credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                GOOGLE_TOKEN_URL,
                new URLSearchParams({
                    code,
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                    grant_type: "authorization_code",
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || null,
                expiresIn: res.data?.expires_in || 3600,
                grantedScopes: String(res.data?.scope || GOOGLE_ADS_SCOPES.join(" ")).split(" "),
            };
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Failed to exchange Google Ads OAuth code");
        }
    },

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("Cannot refresh Google Ads token without client credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const res = await axios.post(
                GOOGLE_TOKEN_URL,
                new URLSearchParams({
                    refresh_token: refreshToken,
                    client_id: clientId,
                    client_secret: clientSecret,
                    grant_type: "refresh_token",
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                expiresIn: res.data?.expires_in || 3600,
            };
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const { developerToken } = getCredentials();
        if (!developerToken) {
            throw new AdProviderError("GOOGLE_ADS_DEVELOPER_TOKEN is missing.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const [userInfoRes, custRes, ytRes] = await Promise.all([
                axios.get("https://www.googleapis.com/oauth2/v2/userinfo", {
                    headers: { Authorization: `Bearer ${accessToken}` },
                    timeout: 15000,
                }),
                axios.get(`${GOOGLE_ADS_BASE}/customers:listAccessibleCustomers`, {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "developer-token": developerToken,
                    },
                    timeout: 15000,
                }),
                axios
                    .get("https://www.googleapis.com/youtube/v3/channels", {
                        params: { part: "snippet", mine: true },
                        headers: { Authorization: `Bearer ${accessToken}` },
                        timeout: 10000,
                    })
                    .catch(() => ({ data: { items: [] } })),
            ]);

            const youtubeChannels = (ytRes.data?.items || []).map((c) => ({
                id: String(c.id),
                title: c.snippet?.title || `YouTube Channel ${c.id}`,
            }));

            const resourceNames = custRes.data?.resourceNames || [];
            const accounts = [];
            for (const rn of resourceNames) {
                const customerId = String(rn).replace("customers/", "");
                let descriptiveName = `Google Ads ${customerId}`;
                let currency = "USD";
                let timezone = "UTC";
                let isManager = false;
                let isTest = false;
                let conversionActions = [];

                try {
                    const gaql = await axios.post(
                        `${GOOGLE_ADS_BASE}/customers/${customerId}/googleAds:searchStream`,
                        {
                            query: "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account FROM customer LIMIT 1",
                        },
                        {
                            headers: {
                                Authorization: `Bearer ${accessToken}`,
                                "developer-token": developerToken,
                            },
                            timeout: 15000,
                        }
                    );
                    const cRow = gaql.data?.[0]?.results?.[0]?.customer;
                    if (cRow) {
                        descriptiveName = cRow.descriptiveName || descriptiveName;
                        currency = cRow.currencyCode || currency;
                        timezone = cRow.timeZone || timezone;
                        isManager = Boolean(cRow.manager);
                        isTest = Boolean(cRow.testAccount);
                    }
                    if (!isManager) {
                        const convRes = await axios
                            .post(
                                `${GOOGLE_ADS_BASE}/customers/${customerId}/googleAds:searchStream`,
                                { query: "SELECT conversion_action.id, conversion_action.name, conversion_action.category FROM conversion_action LIMIT 25" },
                                {
                                    headers: { Authorization: `Bearer ${accessToken}`, "developer-token": developerToken },
                                    timeout: 10000,
                                }
                            )
                            .catch(() => ({ data: [] }));
                        const convRows = convRes.data?.[0]?.results || [];
                        conversionActions = convRows.map((row) => ({
                            id: String(row.conversionAction?.id),
                            name: row.conversionAction?.name || "Conversion",
                            category: row.conversionAction?.category || "DEFAULT",
                        }));
                    }
                } catch {
                    // Fallback if manager/login-customer-id header needed for child client lookup
                }

                accounts.push({
                    externalAccountId: customerId,
                    accountName: descriptiveName,
                    currency,
                    timezone,
                    status: "active",
                    isSandboxOrTest: isTest,
                    permissionsGranted: GOOGLE_ADS_SCOPES,
                    permissionsMissing: [],
                    restrictions: isManager ? ["Google Ads Manager (MCC) account — select a child client customer ID to launch campaigns."] : [],
                    assets: {
                        managerCustomerId: isManager ? customerId : null,
                        youtubeChannels,
                        conversionActions,
                    },
                });
            }

            return {
                externalUserId: String(userInfoRes.data?.id || userInfoRes.data?.email || "google_ads_user"),
                externalUserName: userInfoRes.data?.name || userInfoRes.data?.email || "Google Ads User",
                externalEmail: userInfoRes.data?.email || null,
                grantedScopes: GOOGLE_ADS_SCOPES,
                missingScopes: [],
                providerMetadata: { accessibleCount: resourceNames.length, apiVersion: GOOGLE_ADS_API_VERSION },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Failed to discover accessible Google Ads customers");
        }
    },
};
