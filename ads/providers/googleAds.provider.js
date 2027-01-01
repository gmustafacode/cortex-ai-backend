import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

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

export function normalizeGoogleCustomerId(customerId) {
    return String(customerId || "").replace(/-/g, "").trim();
}

export function toGoogleMicros(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return "0";
    return String(Math.round(num * 1_000_000));
}

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("google_ads", "GOOGLE_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("google_ads", "GOOGLE_ADS_CLIENT_SECRET"),
        developerToken: resolveAdProviderCredential("google_ads", "GOOGLE_ADS_DEVELOPER_TOKEN"),
    };
}

function buildGoogleAdsHeaders(accessToken, developerToken, loginCustomerId = null) {
    const headers = {
        Authorization: `Bearer ${accessToken}`,
        "developer-token": developerToken,
        "Content-Type": "application/json",
    };
    const mcc = normalizeGoogleCustomerId(loginCustomerId);
    if (mcc) {
        headers["login-customer-id"] = mcc;
    }
    return headers;
}

const CHANNEL_TYPE_MAP = {
    SEARCH: "SEARCH",
    DISPLAY: "DISPLAY",
    PERFORMANCE_MAX: "PERFORMANCE_MAX",
    SHOPPING: "SHOPPING",
    DEMAND_GEN: "DEMAND_GEN",
    APP: "MULTI_CHANNEL",
};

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
            "YouTube programmatic creation uses Google Ads Demand Gen (`DEMAND_GEN`). Legacy `VIDEO` campaigns can be inspected/reported and paused/resumed via API, but full legacy Video campaign creation/editing requires Demand Gen or the official Google Ads web interface.",
        formats: ["responsive_search_ad", "responsive_display_ad", "demand_gen_video", "demand_gen_carousel", "shopping_product", "app_ad"],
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
                    headers: buildGoogleAdsHeaders(accessToken, developerToken),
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
                const customerId = normalizeGoogleCustomerId(String(rn).replace("customers/", ""));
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
                            headers: buildGoogleAdsHeaders(accessToken, developerToken),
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
                                    headers: buildGoogleAdsHeaders(accessToken, developerToken),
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
                    // Fallback if manager/login-customer-id header is needed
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

    // ─── Google Ads Programmatic Campaign Launch (Search, Display, PMax, Demand Gen / YouTube, Shopping, App) ──
    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const { developerToken } = getCredentials();
        if (!developerToken) {
            throw new AdProviderError("GOOGLE_ADS_DEVELOPER_TOKEN is missing.", {
                code: "AD_PROVIDER_NOT_CONFIGURED",
                status: 503,
            });
        }

        const requestedType = String(campaign.campaignType || "SEARCH").toUpperCase();
        if (requestedType === "VIDEO") {
            throw new AdProviderError(
                "Legacy Google Ads VIDEO campaign creation is restricted in Google Ads API. Select DEMAND_GEN for programmatic YouTube Video/Shorts advertising or manage legacy Video campaigns in the Google Ads web UI.",
                { code: "GOOGLE_LEGACY_VIDEO_READ_ONLY", status: 400 }
            );
        }

        const channelType = CHANNEL_TYPE_MAP[requestedType] || "SEARCH";
        const customerId = normalizeGoogleCustomerId(account.externalAccountId);
        const headers = buildGoogleAdsHeaders(accessToken, developerToken, account.assets?.managerCustomerId);

        try {
            // 1. Create Campaign Budget
            const budgetRes = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/campaignBudgets:mutate`,
                {
                    operations: [
                        {
                            create: {
                                name: `${campaign.name} Budget ${Date.now()}`,
                                amountMicros: toGoogleMicros(campaign.budgetAmount),
                                deliveryMethod: "STANDARD",
                                explicitlyShared: false,
                            },
                        },
                    ],
                },
                { headers, timeout: 20000 }
            );
            const budgetResource = budgetRes.data?.results?.[0]?.resourceName;
            if (!budgetResource) {
                throw new AdProviderError("Google Ads API did not return a CampaignBudget resource.", { status: 502 });
            }

            // 2. Create Google Ads Campaign (safe PAUSED state initially)
            const campCreate = {
                name: campaign.name,
                advertisingChannelType: channelType,
                status: "PAUSED",
                campaignBudget: budgetResource,
                networkSettings:
                    channelType === "SEARCH"
                        ? { targetGoogleSearch: true, targetSearchNetwork: true, targetContentNetwork: false }
                        : undefined,
            };

            if (campaign.bidStrategy === "MANUAL_CPC") {
                campCreate.manualCpc = { enhancedCpcEnabled: true };
            } else if (campaign.bidStrategy === "TARGET_CPA" && campaign.targetCpa) {
                campCreate.maximizeConversions = { targetCpaMicros: toGoogleMicros(campaign.targetCpa) };
            } else if (campaign.bidStrategy === "TARGET_ROAS" && campaign.targetRoas) {
                campCreate.maximizeConversionValue = { targetRoas: Number(campaign.targetRoas) };
            } else {
                campCreate.maximizeConversions = {};
            }

            const campRes = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/campaigns:mutate`,
                { operations: [{ create: campCreate }] },
                { headers, timeout: 20000 }
            );
            const campaignResource = campRes.data?.results?.[0]?.resourceName;
            const externalCampaignId = campaignResource ? campaignResource.split("/").pop() : null;
            if (!externalCampaignId) {
                throw new AdProviderError("Google Ads API did not return a Campaign resource.", { status: 502 });
            }

            // 3. Create Ad Group (for SEARCH / DISPLAY / DEMAND_GEN)
            let externalAdGroupId = null;
            let externalAdId = null;
            if (["SEARCH", "DISPLAY", "DEMAND_GEN"].includes(channelType) && adGroup) {
                const agRes = await axios.post(
                    `${GOOGLE_ADS_BASE}/customers/${customerId}/adGroups:mutate`,
                    {
                        operations: [
                            {
                                create: {
                                    name: adGroup.name || `${campaign.name} Ad Group`,
                                    campaign: campaignResource,
                                    status: "PAUSED",
                                    type:
                                        channelType === "DISPLAY"
                                            ? "DISPLAY_STANDARD"
                                            : channelType === "DEMAND_GEN"
                                                ? "DEMAND_GEN_VIDEO_RESPONSIVE"
                                                : "SEARCH_STANDARD",
                                },
                            },
                        ],
                    },
                    { headers, timeout: 20000 }
                );
                const agResource = agRes.data?.results?.[0]?.resourceName;
                externalAdGroupId = agResource ? agResource.split("/").pop() : null;

                // 4. Add Keywords for SEARCH campaigns
                if (channelType === "SEARCH" && agResource && Array.isArray(adGroup.targeting?.keywords) && adGroup.targeting.keywords.length > 0) {
                    const kwOps = adGroup.targeting.keywords.slice(0, 20).map((kw) => ({
                        create: {
                            adGroup: agResource,
                            status: "ENABLED",
                            keyword: {
                                text: kw.text,
                                matchType: kw.matchType || "BROAD",
                            },
                        },
                    }));
                    await axios.post(`${GOOGLE_ADS_BASE}/customers/${customerId}/adGroupCriteria:mutate`, { operations: kwOps }, { headers, timeout: 15000 }).catch(() => {});
                }

                // 5. Create Responsive Search Ad for SEARCH campaigns
                if (channelType === "SEARCH" && agResource && ad) {
                    const headlineTexts =
                        Array.isArray(ad.creative?.headlines) && ad.creative.headlines.length >= 3
                            ? ad.creative.headlines
                            : [
                                  ad.creative?.headline || campaign.name,
                                  "Official Solution",
                                  "Get Started Today",
                              ];
                    const descTexts =
                        Array.isArray(ad.creative?.descriptions) && ad.creative.descriptions.length >= 2
                            ? ad.creative.descriptions
                            : [
                                  ad.creative?.description || ad.creative?.primaryText || campaign.name,
                                  "Explore features and plans built for your team.",
                              ];

                    const adRes = await axios
                        .post(
                            `${GOOGLE_ADS_BASE}/customers/${customerId}/adGroupAds:mutate`,
                            {
                                operations: [
                                    {
                                        create: {
                                            adGroup: agResource,
                                            status: "PAUSED",
                                            ad: {
                                                finalUrls: [ad.creative?.destinationUrl || "https://www.socialsync.developersphere.dev"],
                                                responsiveSearchAd: {
                                                    headlines: headlineTexts.slice(0, 15).map((text) => ({ text: String(text).slice(0, 30) })),
                                                    descriptions: descTexts.slice(0, 4).map((text) => ({ text: String(text).slice(0, 90) })),
                                                },
                                            },
                                        },
                                    },
                                ],
                            },
                            { headers, timeout: 20000 }
                        )
                        .catch(() => null);
                    const adResName = adRes?.data?.results?.[0]?.resourceName;
                    externalAdId = adResName ? adResName.split("/").pop() : null;
                }
            }

            return {
                externalCampaignId: String(externalCampaignId),
                externalAdGroupId: externalAdGroupId ? String(externalAdGroupId) : null,
                externalAdId: externalAdId ? String(externalAdId) : null,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: { budgetResource, campaignResource, externalCampaignId },
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Google Ads API", err, "Google Ads campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, googleStatus: "PAUSED" });
    },

    async resumeCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, googleStatus: "ENABLED" });
    },

    async _updateCampaignStatus({ accessToken, account, campaign, googleStatus }) {
        if (!campaign.externalCampaignId) return { status: googleStatus.toLowerCase() };
        const { developerToken } = getCredentials();
        const customerId = normalizeGoogleCustomerId(account.externalAccountId);
        const headers = buildGoogleAdsHeaders(accessToken, developerToken, account.assets?.managerCustomerId);
        const resourceName = `customers/${customerId}/campaigns/${campaign.externalCampaignId}`;

        try {
            const res = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/campaigns:mutate`,
                {
                    operations: [
                        {
                            updateMask: "status",
                            update: { resourceName, status: googleStatus },
                        },
                    ],
                },
                { headers, timeout: 15000 }
            );
            return { success: true, result: res.data, providerRawStatus: googleStatus };
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, `Failed to set Google Ads campaign status to ${googleStatus}`);
        }
    },

    async fetchInsights({ accessToken, account, dateRange = "LAST_30_DAYS" }) {
        const { developerToken } = getCredentials();
        const customerId = normalizeGoogleCustomerId(account.externalAccountId);
        const headers = buildGoogleAdsHeaders(accessToken, developerToken, account.assets?.managerCustomerId);
        const allowedWindows = new Set(["TODAY", "YESTERDAY", "LAST_7_DAYS", "LAST_30_DAYS"]);
        const windowClause = allowedWindows.has(dateRange) ? dateRange : "LAST_30_DAYS";

        try {
            const res = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/googleAds:searchStream`,
                {
                    query: `SELECT campaign.id, campaign.name, campaign.advertising_channel_type, campaign.status, metrics.impressions, metrics.clicks, metrics.ctr, metrics.average_cpc, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE segments.date DURING ${windowClause} ORDER BY metrics.cost_micros DESC LIMIT 100`,
                },
                { headers, timeout: 20000 }
            );
            const rows = (res.data || []).flatMap((batch) => batch.results || []);
            return rows.map((row) => ({
                campaignId: row.campaign?.id,
                campaignName: row.campaign?.name,
                channelType: row.campaign?.advertisingChannelType,
                isLegacyVideoReadOnly: row.campaign?.advertisingChannelType === "VIDEO",
                status: row.campaign?.status,
                impressions: Number(row.metrics?.impressions || 0),
                clicks: Number(row.metrics?.clicks || 0),
                ctr: Number(row.metrics?.ctr || 0),
                spend: Number(row.metrics?.costMicros || 0) / 1_000_000,
                conversions: Number(row.metrics?.conversions || 0),
                conversionValue: Number(row.metrics?.conversionsValue || 0),
            }));
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Failed to query Google Ads GAQL campaign insights");
        }
    },

    async listConversionActions({ accessToken, account }) {
        const { developerToken } = getCredentials();
        const customerId = normalizeGoogleCustomerId(account.externalAccountId);
        const headers = buildGoogleAdsHeaders(accessToken, developerToken, account.assets?.managerCustomerId);
        try {
            const res = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/googleAds:searchStream`,
                {
                    query: "SELECT conversion_action.id, conversion_action.name, conversion_action.category, conversion_action.type, conversion_action.status FROM conversion_action LIMIT 100",
                },
                { headers, timeout: 15000 }
            );
            return (res.data || []).flatMap((b) => b.results || []).map((r) => r.conversionAction);
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Failed to list Google conversion actions");
        }
    },

    async createConversionAction({ accessToken, account, name, category = "LEAD", type = "WEBPAGE" }) {
        const { developerToken } = getCredentials();
        const customerId = normalizeGoogleCustomerId(account.externalAccountId);
        const headers = buildGoogleAdsHeaders(accessToken, developerToken, account.assets?.managerCustomerId);
        try {
            const res = await axios.post(
                `${GOOGLE_ADS_BASE}/customers/${customerId}/conversionActions:mutate`,
                {
                    operations: [
                        {
                            create: {
                                name,
                                category,
                                type,
                                status: "ENABLED",
                            },
                        },
                    ],
                },
                { headers, timeout: 15000 }
            );
            return res.data?.results?.[0] || res.data;
        } catch (err) {
            throw classifyAdHttpError("Google Ads API", err, "Failed to create Google Ads conversion action");
        }
    },
};
