import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const LINKEDIN_AUTH_URL = "https://www.linkedin.com/oauth/v2/authorization";
const LINKEDIN_TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const LINKEDIN_VERSION = process.env.LINKEDIN_ADS_API_VERSION || "202611";
const LINKEDIN_ADS_SCOPES = ["openid", "profile", "email", "r_ads", "rw_ads", "r_ads_reporting", "rw_organization_admin"];

function getCredentials() {
    return {
        clientId: resolveAdProviderCredential("linkedin_ads", "LINKEDIN_ADS_CLIENT_ID"),
        clientSecret: resolveAdProviderCredential("linkedin_ads", "LINKEDIN_ADS_CLIENT_SECRET"),
    };
}

function buildLinkedInHeaders(accessToken, extra = {}) {
    return {
        Authorization: `Bearer ${accessToken}`,
        "LinkedIn-Version": LINKEDIN_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
        "Content-Type": "application/json",
        ...extra,
    };
}

export function encodeLinkedInUrn(urn) {
    return encodeURIComponent(String(urn || "").trim());
}

export function toLinkedInMoney(amount, currencyCode = "USD") {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
        return { amount: "0.00", currencyCode: String(currencyCode || "USD").toUpperCase() };
    }
    return {
        amount: num.toFixed(2),
        currencyCode: String(currencyCode || "USD").toUpperCase(),
    };
}

export function validateLinkedInCampaignPayload({ account, campaign }) {
    const accountCurrency = String(account?.currency || "").toUpperCase();
    const campaignCurrency = String(campaign?.currency || accountCurrency || "USD").toUpperCase();
    if (accountCurrency && campaign?.currency && accountCurrency !== campaignCurrency) {
        return {
            valid: false,
            code: "CURRENCY_MISMATCH",
            message: `LinkedIn Ad Account currency (${accountCurrency}) does not match campaign currency (${campaignCurrency}).`,
        };
    }
    return { valid: true, currency: campaignCurrency };
}

function parseRestliId(res) {
    return (
        res?.headers?.["x-restli-id"] ||
        res?.headers?.["x-linkedin-id"] ||
        res?.data?.id ||
        null
    );
}

const LINKEDIN_OBJECTIVE_MAP = {
    BRAND_AWARENESS: "BRAND_AWARENESS",
    WEBSITE_VISITS: "WEBSITE_VISITS",
    ENGAGEMENT: "ENGAGEMENT",
    VIDEO_VIEWS: "VIDEO_VIEWS",
    LEAD_GENERATION: "LEAD_GENERATION",
    WEBSITE_CONVERSIONS: "WEBSITE_CONVERSIONS",
    JOB_APPLICANTS: "JOB_APPLICANTS",
};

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

    async refreshAccessToken({ refreshToken }) {
        const { clientId, clientSecret } = getCredentials();
        if (!clientId || !clientSecret || !refreshToken) {
            throw new AdProviderError("Cannot refresh LinkedIn Ads token without credentials and refresh token.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsReauth: true,
            });
        }
        try {
            const res = await axios.post(
                LINKEDIN_TOKEN_URL,
                new URLSearchParams({
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                    client_id: clientId,
                    client_secret: clientSecret,
                }).toString(),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" }, timeout: 15000 }
            );
            return {
                accessToken: res.data?.access_token,
                refreshToken: res.data?.refresh_token || refreshToken,
                expiresIn: res.data?.expires_in || 5184000,
            };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "LinkedIn Ads token refresh failed");
        }
    },

    async discoverAccountsAndAssets({ accessToken }) {
        const headers = buildLinkedInHeaders(accessToken);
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

    // ─── Campaign Groups & Campaigns (/rest/adAccounts/{accountUrn}/...) ───────
    async listCampaignGroups({ accessToken, account }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.get(
                `https://api.linkedin.com/rest/adAccounts/${encodeLinkedInUrn(accountUrn)}/adCampaignGroups?q=search`,
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.elements || [];
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to list LinkedIn Campaign Groups");
        }
    },

    async createCampaignGroup({ accessToken, account, name, totalBudgetAmount = null }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        const body = {
            account: accountUrn,
            name,
            status: "PAUSED",
            runSchedule: { start: Date.now() },
        };
        if (totalBudgetAmount && Number(totalBudgetAmount) > 0) {
            body.totalBudget = toLinkedInMoney(totalBudgetAmount, account.currency || "USD");
        }
        try {
            const res = await axios.post(
                `https://api.linkedin.com/rest/adAccounts/${encodeLinkedInUrn(accountUrn)}/adCampaignGroups`,
                body,
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            const id = parseRestliId(res);
            return { id, urn: id ? `urn:li:sponsoredCampaignGroup:${id}` : null, name, status: "PAUSED" };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to create LinkedIn Campaign Group");
        }
    },

    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const check = validateLinkedInCampaignPayload({ account, campaign });
        if (!check.valid) {
            throw new AdProviderError(check.message, { code: check.code, status: 400 });
        }

        const accountId = String(account?.externalAccountId || "").trim();
        if (!accountId) {
            throw new AdProviderError("Missing LinkedIn Ad Account ID.", { code: "AD_ACCOUNT_UNAUTHORIZED", status: 400 });
        }

        const accountUrn = `urn:li:sponsoredAccount:${accountId}`;
        const headers = buildLinkedInHeaders(accessToken);

        try {
            // 1. Create Campaign Group (LinkedIn hierarchical parent)
            const cg = await this.createCampaignGroup({
                accessToken,
                account,
                name: adGroup?.name || `${campaign.name} Group`,
                totalBudgetAmount: campaign.budgetType === "campaign_total" ? campaign.budgetAmount : null,
            });
            const campaignGroupUrn = cg.urn;

            // 2. Create Ad Campaign (PAUSED safety initial status)
            const money = toLinkedInMoney(campaign.budgetAmount, check.currency);
            const isTotal = campaign.budgetType === "campaign_total" || campaign.budgetType === "lifetime";
            const campBody = {
                account: accountUrn,
                campaignGroup: campaignGroupUrn,
                name: campaign.name,
                type: campaign.campaignType || "SPONSORED_UPDATES",
                objectiveType: LINKEDIN_OBJECTIVE_MAP[campaign.objective] || "WEBSITE_VISITS",
                costType: campaign.objective === "BRAND_AWARENESS" ? "CPM" : "CPC",
                status: "PAUSED",
                runSchedule: {
                    start: campaign.startDate ? new Date(campaign.startDate).getTime() : Date.now(),
                    ...(campaign.endDate ? { end: new Date(campaign.endDate).getTime() } : {}),
                },
                targetingCriteria: {
                    include: {
                        and: [
                            {
                                or: {
                                    "urn:li:adTargetingFacet:locations": (adGroup?.targeting?.locations || [{ country: "US" }]).map(
                                        (loc) => `urn:li:geo:${typeof loc === "string" ? loc : loc.country || "103644278"}`
                                    ),
                                },
                            },
                        ],
                    },
                },
            };

            if (isTotal) campBody.totalBudget = money;
            else campBody.dailyBudget = money;

            if (campaign.bidCap && Number(campaign.bidCap) > 0) {
                campBody.unitCost = toLinkedInMoney(campaign.bidCap, check.currency);
            }

            const campRes = await axios.post(
                `https://api.linkedin.com/rest/adAccounts/${encodeLinkedInUrn(accountUrn)}/adCampaigns`,
                campBody,
                { headers, timeout: 20000 }
            );
            const externalCampaignId = parseRestliId(campRes);
            if (!externalCampaignId) {
                throw new AdProviderError("LinkedIn Advertising API did not return a Campaign ID header.", { status: 502 });
            }

            // 3. Optionally register Creative when content reference / ad payload is provided
            let externalAdId = null;
            if (ad && ad.creative?.externalPostId) {
                const creativeRes = await axios
                    .post(
                        `https://api.linkedin.com/rest/adAccounts/${encodeLinkedInUrn(accountUrn)}/creatives`,
                        {
                            campaign: `urn:li:sponsoredCampaign:${externalCampaignId}`,
                            intendedStatus: "PAUSED",
                            content: { reference: String(ad.creative.externalPostId) },
                        },
                        { headers, timeout: 15000 }
                    )
                    .catch(() => null);
                externalAdId = parseRestliId(creativeRes);
            }

            return {
                externalCampaignId: String(externalCampaignId),
                externalAdGroupId: cg.id ? String(cg.id) : null,
                externalAdId: externalAdId ? String(externalAdId) : null,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: { campaignGroupUrn, externalCampaignId },
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("LinkedIn Advertising API", err, "LinkedIn campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, status: "PAUSED" });
    },

    async resumeCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, status: "ACTIVE" });
    },

    async _updateCampaignStatus({ accessToken, account, campaign, status }) {
        if (!campaign.externalCampaignId) return { status: status.toLowerCase() };
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.post(
                `https://api.linkedin.com/rest/adAccounts/${encodeLinkedInUrn(accountUrn)}/adCampaigns/${encodeLinkedInUrn(campaign.externalCampaignId)}`,
                { patch: { $set: { status } } },
                { headers: buildLinkedInHeaders(accessToken, { "X-RestLi-Method": "PARTIAL_UPDATE" }), timeout: 15000 }
            );
            return { success: true, result: res.data, providerRawStatus: status };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, `Failed to set LinkedIn campaign status to ${status}`);
        }
    },

    async fetchInsights({ accessToken, account, startDate, endDate, pivot = "CAMPAIGN" }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        const end = endDate ? new Date(endDate) : new Date();
        const start = startDate ? new Date(startDate) : new Date(end.getTime() - 29 * 86400_000);
        const dateRangeParam = `(start:(year:${start.getUTCFullYear()},month:${start.getUTCMonth() + 1},day:${start.getUTCDate()}),end:(year:${end.getUTCFullYear()},month:${end.getUTCMonth() + 1},day:${end.getUTCDate()}))`;

        try {
            const url = `https://api.linkedin.com/rest/adAnalytics?q=analytics&pivot=${encodeURIComponent(pivot)}&dateRange=${dateRangeParam}&timeGranularity=ALL&accounts=List(${encodeLinkedInUrn(accountUrn)})&fields=impressions,clicks,costInLocalCurrency,externalWebsiteConversions,oneClickLeads,pivotValues`;
            const res = await axios.get(url, { headers: buildLinkedInHeaders(accessToken), timeout: 20000 });
            return (res.data?.elements || []).map((row) => ({
                pivotValue: row.pivotValues?.[0] || null,
                impressions: Number(row.impressions || 0),
                clicks: Number(row.clicks || 0),
                spend: Number(row.costInLocalCurrency || 0),
                conversions: Number(row.externalWebsiteConversions || 0),
                leads: Number(row.oneClickLeads || 0),
            }));
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to retrieve LinkedIn Ads analytics");
        }
    },

    async fetchMatchedAudiences({ accessToken, account }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.get(
                `https://api.linkedin.com/rest/adSegments?q=account&account=${encodeLinkedInUrn(accountUrn)}`,
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.elements || [];
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to list LinkedIn Matched Audiences");
        }
    },

    async listConversionRules({ accessToken, account }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.get(
                `https://api.linkedin.com/rest/conversions?q=account&account=${encodeLinkedInUrn(accountUrn)}`,
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.elements || [];
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to list LinkedIn Conversion Rules");
        }
    },

    async createConversionRule({ accessToken, account, name, type = "LEAD", attributionType = "LAST_TOUCH_BY_CAMPAIGN" }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.post(
                `https://api.linkedin.com/rest/conversions`,
                {
                    account: accountUrn,
                    name,
                    type,
                    attributionType,
                    enabled: true,
                    postClickAttributionWindowSize: 30,
                    viewThroughAttributionWindowSize: 7,
                },
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            return { id: parseRestliId(res), name, type, enabled: true };
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to create LinkedIn Conversion Rule");
        }
    },

    async listLeadGenForms({ accessToken, account }) {
        const accountUrn = `urn:li:sponsoredAccount:${account.externalAccountId}`;
        try {
            const res = await axios.get(
                `https://api.linkedin.com/rest/leadForms?q=owner&owner=(sponsoredAccount:${encodeLinkedInUrn(accountUrn)})`,
                { headers: buildLinkedInHeaders(accessToken), timeout: 15000 }
            );
            return res.data?.elements || [];
        } catch (err) {
            throw classifyAdHttpError("LinkedIn Advertising API", err, "Failed to list LinkedIn Lead Gen Forms");
        }
    },
};
