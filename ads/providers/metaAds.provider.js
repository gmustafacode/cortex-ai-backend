import axios from "axios";
import { AdProviderError, classifyAdHttpError, getDefaultAdCallbackUrl } from "./baseAdProvider.js";

const GRAPH_VERSION = process.env.META_ADS_API_VERSION || process.env.FACEBOOK_API_VERSION || "v22.0";
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;
const AUTH_BASE = `https://www.facebook.com/${GRAPH_VERSION}/dialog/oauth`;

const META_ADS_SCOPES = [
    "ads_management",
    "ads_read",
    "business_management",
    "pages_show_list",
    "pages_read_engagement",
    "leads_retrieval",
];

function getAppCredentials() {
    const clientId = (process.env.META_ADS_APP_ID || process.env.FACEBOOK_APP_ID || "").trim();
    const clientSecret = (process.env.META_ADS_APP_SECRET || process.env.FACEBOOK_APP_SECRET || "").trim();
    return { clientId, clientSecret };
}

export const metaAdsProvider = {
    key: "meta_ads",
    label: "Meta Marketing API (Facebook, Instagram, Messenger, WhatsApp)",
    company: "Meta",
    authType: "oauth2",
    apiVersion: GRAPH_VERSION,
    envVars: ["META_ADS_APP_ID (or FACEBOOK_APP_ID)", "META_ADS_APP_SECRET (or FACEBOOK_APP_SECRET)", "META_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires Meta App Review for ads_management & ads_read plus Business Verification for commercial multi-customer access. Messenger & Click-to-WhatsApp ads run via Meta Marketing API placements; Threads ad placement support depends on Meta Marketing API eligibility.",
    capabilities: {
        oauth2: true,
        refreshToken: false, // Meta uses long-lived 60-day token exchange instead of standard refresh_token
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adSetManagement: true,
        placements: ["facebook", "instagram", "messenger", "whatsapp_click_to_chat", "threads_where_eligible"],
        objectives: ["OUTCOME_AWARENESS", "OUTCOME_TRAFFIC", "OUTCOME_ENGAGEMENT", "OUTCOME_LEADS", "OUTCOME_APP_PROMOTION", "OUTCOME_SALES"],
        formats: ["single_image", "video", "carousel", "collection", "reels", "stories", "lead_ad", "click_to_message", "catalog"],
        conversionTracking: ["meta_pixel", "conversions_api"],
        audiences: ["saved", "custom", "lookalike"],
        analytics: true,
    },

    isConfigured() {
        const { clientId, clientSecret } = getAppCredentials();
        return Boolean(clientId && clientSecret);
    },

    getRedirectUri() {
        return (process.env.META_ADS_REDIRECT_URI || getDefaultAdCallbackUrl("meta_ads")).trim();
    },

    getAuthUrl({ state, redirectUri }) {
        const { clientId } = getAppCredentials();
        if (!clientId) {
            throw new AdProviderError("META_ADS_APP_ID / FACEBOOK_APP_ID is not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        const effectiveRedirect = redirectUri || this.getRedirectUri();
        const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: effectiveRedirect,
            response_type: "code",
            state,
            scope: META_ADS_SCOPES.join(","),
        });
        return `${AUTH_BASE}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const { clientId, clientSecret } = getAppCredentials();
        if (!clientId || !clientSecret) {
            throw new AdProviderError("Meta Ads credentials are not configured.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const tokenRes = await axios.get(`${GRAPH_BASE}/oauth/access_token`, {
                params: {
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri || this.getRedirectUri(),
                    code,
                },
                timeout: 15000,
            });

            let accessToken = tokenRes.data?.access_token;
            let expiresIn = tokenRes.data?.expires_in || null;

            // Exchange for 60-day long-lived token where supported
            try {
                const llRes = await axios.get(`${GRAPH_BASE}/oauth/access_token`, {
                    params: {
                        grant_type: "fb_exchange_token",
                        client_id: clientId,
                        client_secret: clientSecret,
                        fb_exchange_token: accessToken,
                    },
                    timeout: 15000,
                });
                if (llRes.data?.access_token) {
                    accessToken = llRes.data.access_token;
                    expiresIn = llRes.data.expires_in || expiresIn;
                }
            } catch {
                // Retain initial short/standard token if exchange is unavailable
            }

            return {
                accessToken,
                refreshToken: null,
                expiresIn,
                grantedScopes: META_ADS_SCOPES,
            };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to exchange OAuth code");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        try {
            const [meRes, permsRes, adAccRes, bizRes, pagesRes] = await Promise.all([
                axios.get(`${GRAPH_BASE}/me`, { params: { fields: "id,name,email", access_token: accessToken }, timeout: 15000 }),
                axios.get(`${GRAPH_BASE}/me/permissions`, { params: { access_token: accessToken }, timeout: 15000 }).catch(() => ({ data: { data: [] } })),
                axios.get(`${GRAPH_BASE}/me/adaccounts`, {
                    params: {
                        fields: "id,account_id,name,account_status,currency,timezone_name,business{id,name},disable_reason",
                        limit: 100,
                        access_token: accessToken,
                    },
                    timeout: 15000,
                }),
                axios.get(`${GRAPH_BASE}/me/businesses`, { params: { fields: "id,name", limit: 50, access_token: accessToken }, timeout: 15000 }).catch(() => ({ data: { data: [] } })),
                axios.get(`${GRAPH_BASE}/me/accounts`, {
                    params: {
                        fields: "id,name,category,instagram_business_account{id,username,name}",
                        limit: 50,
                        access_token: accessToken,
                    },
                    timeout: 15000,
                }).catch(() => ({ data: { data: [] } })),
            ]);

            const grantedPerms = (permsRes.data?.data || []).filter((p) => p.status === "granted").map((p) => p.permission);
            const missingPerms = META_ADS_SCOPES.filter((s) => grantedPerms.length > 0 && !grantedPerms.includes(s));

            const pages = (pagesRes.data?.data || []).map((p) => ({
                id: String(p.id),
                name: p.name,
                category: p.category || "",
            }));
            const instagramAccounts = (pagesRes.data?.data || [])
                .filter((p) => p.instagram_business_account?.id)
                .map((p) => ({
                    id: String(p.instagram_business_account.id),
                    username: p.instagram_business_account.username || "",
                    name: p.instagram_business_account.name || p.name,
                }));
            const businessPortfolios = (bizRes.data?.data || []).map((b) => ({ id: String(b.id), name: b.name }));

            const rawAccounts = adAccRes.data?.data || [];
            const accounts = [];
            for (const acc of rawAccounts) {
                const pixelsRes = await axios
                    .get(`${GRAPH_BASE}/${acc.id}/adspixels`, { params: { fields: "id,name", access_token: accessToken }, timeout: 10000 })
                    .catch(() => ({ data: { data: [] } }));

                const statusNum = Number(acc.account_status);
                accounts.push({
                    externalAccountId: String(acc.id),
                    accountName: acc.name || `Meta Ad Account ${acc.account_id || acc.id}`,
                    currency: acc.currency || "USD",
                    timezone: acc.timezone_name || "UTC",
                    status: statusNum === 1 ? "active" : statusNum === 2 ? "disabled" : "restricted",
                    providerRawStatus: String(acc.account_status),
                    permissionsGranted: grantedPerms.length ? grantedPerms : META_ADS_SCOPES,
                    permissionsMissing: missingPerms,
                    restrictions: statusNum !== 1 ? [`Meta account_status=${acc.account_status} (disable_reason=${acc.disable_reason ?? 0})`] : [],
                    assets: {
                        businessPortfolios,
                        facebookPages: pages,
                        instagramAccounts,
                        whatsappBusinessAccounts: [],
                        messengerEnabled: pages.length > 0,
                        threadsPlacementEligible: grantedPerms.includes("ads_management"),
                        pixels: (pixelsRes.data?.data || []).map((px) => ({ id: String(px.id), name: px.name, type: "meta_pixel" })),
                    },
                });
            }

            return {
                externalUserId: String(meRes.data?.id || "meta_user"),
                externalUserName: meRes.data?.name || "Meta Ads User",
                externalEmail: meRes.data?.email || null,
                grantedScopes: grantedPerms.length ? grantedPerms : META_ADS_SCOPES,
                missingScopes: missingPerms,
                providerMetadata: { businessPortfolios, graphVersion: GRAPH_VERSION },
                accounts,
            };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to discover Meta Ad accounts");
        }
    },
};
