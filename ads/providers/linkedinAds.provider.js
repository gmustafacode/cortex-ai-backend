import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const LINKEDIN_AUTH_URL = "https://www.linkedin.com/oauth/v2/authorization";
const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_VERSION = process.env.LINKEDIN_ADS_API_VERSION || "202611";
const LINKEDIN_ADS_SCOPES = ["openid", "profile", "email", "r_ads", "rw_ads", "r_ads_reporting", "rw_organization_admin"];

function getCredentials() {
    return {
        clientId: (process.env.LINKEDIN_ADS_CLIENT_ID || "").trim(),
        clientSecret: (process.env.LINKEDIN_ADS_CLIENT_SECRET || "").trim(),
    };
}

export const linkedinAdsProvider = {
    key: "linkedin_ads",
    label: "LinkedIn Advertising API",
    company: "LinkedIn",
    authType: "oauth2",
    apiVersion: LINKEDIN_VERSION,
    envVars: ["LINKEDIN_ADS_CLIENT_ID", "LINKEDIN_ADS_CLIENT_SECRET", "LINKEDIN_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires LinkedIn Advertising API / Marketing Developer Platform tier access (`r_ads`, `rw_ads`, `r_ads_reporting`), which is vetted separately from LinkedIn organic Sign-In & Share APIs.",
    capabilities: {
        oauth2: true,
        refreshToken: true,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        campaignGroups: true,
        objectives: ["BRAND_AWARENESS", "WEBSITE_VISITS", "ENGAGEMENT", "VIDEO_VIEWS", "LEAD_GENERATION", "WEBSITE_CONVERSIONS", "JOB_APPLICANTS"],
        formats: ["sponsored_content_image", "sponsored_content_video", "carousel", "message_ad", "lead_gen_form", "document_ad"],
        conversionTracking: ["linkedin_insight_tag", "linkedin_conversions_api"],
        audiences: ["matched_audiences", "professional_targeting"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret } = getCredentials();
        return Boolean(clientId && clientSecret);
    },

    getRedirectUri() {
        return (process.env.LINKEDIN_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("linkedin_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId } = getCredentials();
        if (!clientId) {
            throw new AdProviderError("LINKEDIN_ADS_CLIENT_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const params = new URLSearchParams({
            response_type: "code",
            client_id: clientId,
            redirect_uri: redirectUri || this.getRedirectUri(),
            state,
            scope: LINKEDIN_ADS_SCOPES.join(" "),
        });
        return `${LINKEDIN_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("LinkedIn Ads credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                LINKEDIN_TOKEN_URL,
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
                expiresIn: res.data?.expires_in || 5184000,
                grantedScopes: String(res.data?.scope || LINKEDIN_ADS_SCOPES.join(" ")).split(/[,\s]+/).filter(Boolean),
            };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to exchange LinkedIn Ads OAuth code");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const headers = {
            Authorization: `Bearer ${accessToken}`,
            "LinkedIn-Version": LINKEDIN_VERSION,
            "X-Restli-Protocol-Version": "2.0.0",
        };
        try {
            const [profileRes, accountsRes] = await Promise.all([
                axios.get("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 15000 }),
                axios.get("https://api.linkedin.com/rest/adAccounts?q=search&count=100", { headers, timeout: 15000 }),
            ]);

            const elements = accountsRes.data?.elements || [];
            const accounts = elements.map((acc) => ({
                externalAccountId: String(acc.id),
                accountName: acc.name || `LinkedIn Ad Account ${acc.id}`,
                currency: acc.currency || "USD",
                timezone: "UTC",
                status: String(acc.status || "ACTIVE").toLowerCase() === "active" ? "active" : "restricted",
                providerRawStatus: acc.status || "ACTIVE",
                permissionsGranted: LINKEDIN_ADS_SCOPES,
                permissionsMissing: [],
                restrictions: acc.servingStatuses?.filter((s) => s !== "RUNNABLE") || [],
                assets: {
                    organizationUrns: acc.reference ? [{ id: acc.reference, name: acc.name || acc.reference }] : [],
                },
            }));

            return {
                externalUserId: String(profileRes.data?.sub || "linkedin_ads_user"),
                externalUserName: profileRes.data?.name || "LinkedIn Advertiser",
                externalEmail: profileRes.data?.email || null,
                grantedScopes: LINKEDIN_ADS_SCOPES,
                missingScopes: [],
                providerMetadata: { apiVersion: LINKEDIN_VERSION },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to discover LinkedIn Ad Accounts");
        }
    },
};
