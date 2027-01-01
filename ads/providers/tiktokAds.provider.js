import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

const TIKTOK_ADS_AUTH_URL = "https://business-api.tiktok.com/portal/auth";
const TIKTOK_ADS_BASE = "https://business-api.tiktok.com/open_api/v1.3";

function getCredentials() {
    return {
        appId: resolveAdProviderCredential("tiktok_ads", "TIKTOK_ADS_APP_ID"),
        secret: resolveAdProviderCredential("tiktok_ads", "TIKTOK_ADS_SECRET"),
    };
}

function buildTikTokHeaders(accessToken) {
    return {
        "Access-Token": accessToken,
        "Content-Type": "application/json",
    };
}

export function mapTikTokBudgetMode(budgetType) {
    const norm = String(budgetType || "daily").toLowerCase().trim();
    if (norm === "lifetime" || norm === "total" || norm === "campaign_total") {
        return "BUDGET_MODE_TOTAL";
    }
    if (norm === "infinite" || norm === "no_limit") {
        return "BUDGET_MODE_INFINITE";
    }
    return "BUDGET_MODE_DAY";
}

export function normalizeTikTokBudget(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Number(num.toFixed(2));
}

export function validateTikTokCreativePayload({ campaign, ad }) {
    const format = ad?.format || "in_feed_video";
    if (format === "spark_ads") {
        const authCode = String(ad?.creative?.tiktokAuthCode || ad?.creative?.externalPostId || "").trim();
        if (!authCode) {
            return {
                valid: false,
                code: "TIKTOK_SPARK_AUTH_REQUIRED",
                message:
                    "TikTok Spark Ads require a creator authorization code (item_id / tiktokAuthCode) generated from the TikTok app.",
            };
        }
    }
    return {
        valid: true,
        format,
        objective: campaign?.objective || "TRAFFIC",
    };
}

const OBJECTIVE_OPTIMIZATION_DEFAULTS = {
    REACH: { goal: "REACH", billing: "CPM" },
    TRAFFIC: { goal: "CLICK", billing: "CPC" },
    VIDEO_VIEWS: { goal: "VIDEO_VIEW", billing: "CPC" },
    LEAD_GENERATION: { goal: "LEAD_GENERATION", billing: "OCPM" },
    APP_PROMOTION: { goal: "INSTALL", billing: "OCPM" },
    WEB_CONVERSIONS: { goal: "CONVERT", billing: "OCPM" },
    PRODUCT_SALES: { goal: "CONVERT", billing: "OCPM" },
};

function assertTikTokData(res, fallbackMessage) {
    if (res?.data && typeof res.data.code === "number" && res.data.code !== 0) {
        throw new AdProviderError(res.data.message || fallbackMessage, {
            code: "PROVIDER_API_ERROR",
            status: 400,
            details: { tiktokCode: res.data.code, requestId: res.data.request_id },
        });
    }
    return res?.data?.data;
}

export const tiktokAdsProvider = {
    key: "tiktok_ads",
    label: "TikTok Ads (Marketing API & Business Center)",
    company: "TikTok",
    authType: "oauth2",
    apiVersion: "v1.3",
    envVars: ["TIKTOK_ADS_APP_ID", "TIKTOK_ADS_SECRET", "TIKTOK_ADS_REDIRECT_URI"],
    approvalRequirements:
        "Requires an approved TikTok For Business Marketing API app (distinct from organic TikTok Login Kit) and Advertiser permission scopes for Business Center, Campaign Management, Creative, DMP Audiences, and Pixel/Events API.",
    capabilities: {
        oauth2: true,
        refreshToken: false,
        campaignCreation: true,
        campaignEdit: true,
        campaignPauseResume: true,
        adGroupManagement: true,
        sparkAds: true,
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
                expiresIn: null,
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
                    code: px.pixel_code || null,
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

    // ─── TikTok Marketing API v1.3 Campaign Launch (Campaign -> Ad Group -> Creative / Spark Ad) ──
    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const advertiserId = String(account?.externalAccountId || "").trim();
        if (!advertiserId) {
            throw new AdProviderError("Missing TikTok Advertiser ID.", { code: "AD_ACCOUNT_UNAUTHORIZED", status: 400 });
        }

        const creativeCheck = validateTikTokCreativePayload({ campaign, ad });
        if (!creativeCheck.valid) {
            throw new AdProviderError(creativeCheck.message, { code: creativeCheck.code, status: 400 });
        }

        const headers = buildTikTokHeaders(accessToken);
        const budgetMode = mapTikTokBudgetMode(campaign.budgetType);
        const budgetAmount = normalizeTikTokBudget(campaign.budgetAmount);

        try {
            // 1. Create Campaign (initial DISABLE status for spend safety)
            const specialIndustries = Array.isArray(campaign.specialAdCategories)
                ? campaign.specialAdCategories.filter((c) => c && c !== "NONE")
                : [];

            const campPayload = {
                advertiser_id: advertiserId,
                campaign_name: campaign.name,
                objective_type: campaign.objective || "TRAFFIC",
                budget_mode: budgetMode,
                budget: budgetAmount,
                operation_status: "DISABLE",
            };
            if (specialIndustries.length > 0) {
                campPayload.special_industries = specialIndustries;
            }

            const campRes = await axios.post(`${TIKTOK_ADS_BASE}/campaign/create/`, campPayload, { headers, timeout: 20000 });
            const campData = assertTikTokData(campRes, "TikTok campaign creation failed");
            const externalCampaignId = campData?.campaign_id ? String(campData.campaign_id) : null;
            if (!externalCampaignId) {
                throw new AdProviderError("TikTok Marketing API did not return campaign_id.", { status: 502 });
            }

            // 2. Create Ad Group
            let externalAdGroupId = null;
            let externalAdId = null;

            if (adGroup) {
                const defaults = OBJECTIVE_OPTIMIZATION_DEFAULTS[campaign.objective] || { goal: "CLICK", billing: "CPC" };
                const agPayload = {
                    advertiser_id: advertiserId,
                    campaign_id: externalCampaignId,
                    adgroup_name: adGroup.name || `${campaign.name} Ad Group`,
                    promotion_type: campaign.objective === "LEAD_GENERATION" ? "LEAD_GENERATION" : "WEBSITE",
                    placement_type: "PLACEMENT_TYPE_NORMAL",
                    placements: ["PLACEMENT_TIKTOK"],
                    optimization_goal: adGroup.optimizationGoal || defaults.goal,
                    billing_event: defaults.billing,
                    bid_type: campaign.bidStrategy === "BID_TYPE_CUSTOM" ? "BID_TYPE_CUSTOM" : "BID_TYPE_NO_BID",
                    budget_mode: mapTikTokBudgetMode(campaign.budgetType),
                    budget: budgetAmount,
                    schedule_type: campaign.endDate ? "SCHEDULE_START_END" : "SCHEDULE_FROM_NOW",
                    schedule_start_time: new Date(campaign.startDate || Date.now()).toISOString().replace("T", " ").slice(0, 19),
                    operation_status: "DISABLE",
                };

                if (campaign.tracking?.pixelId) {
                    agPayload.pixel_id = String(campaign.tracking.pixelId);
                    agPayload.optimization_event = "COMPLETE_PAYMENT";
                }
                if (Array.isArray(adGroup.targeting?.locations) && adGroup.targeting.locations.length > 0) {
                    agPayload.location_ids = adGroup.targeting.locations.map(String);
                }

                const agRes = await axios.post(`${TIKTOK_ADS_BASE}/adgroup/create/`, agPayload, { headers, timeout: 20000 });
                const agData = assertTikTokData(agRes, "TikTok ad group creation failed");
                externalAdGroupId = agData?.adgroup_id ? String(agData.adgroup_id) : null;

                // 3. Create Ad (Spark Ads or In-Feed Video/Image Creative)
                if (externalAdGroupId && ad) {
                    const isSpark = ad.format === "spark_ads";
                    const creativeItem = {
                        ad_name: ad.name || `${campaign.name} Ad`,
                        ad_text: String(ad.creative?.primaryText || campaign.name).slice(0, 100),
                        call_to_action: ad.creative?.cta || "LEARN_MORE",
                        landing_page_url: ad.creative?.destinationUrl || undefined,
                        ad_format: isSpark ? "SINGLE_VIDEO" : ad.format === "carousel_catalog" ? "CAROUSEL_ADS" : "SINGLE_VIDEO",
                        operation_status: "DISABLE",
                    };

                    if (isSpark) {
                        creativeItem.tiktok_item_id = String(ad.creative?.tiktokAuthCode || ad.creative?.externalPostId);
                        creativeItem.identity_type = "AUTH_CODE";
                    } else if (ad.creative?.mediaUrls?.[0]?.providerMediaId) {
                        creativeItem.video_id = String(ad.creative.mediaUrls[0].providerMediaId);
                    }

                    const adRes = await axios
                        .post(
                            `${TIKTOK_ADS_BASE}/ad/create/`,
                            {
                                advertiser_id: advertiserId,
                                adgroup_id: externalAdGroupId,
                                creatives: [creativeItem],
                            },
                            { headers, timeout: 20000 }
                        )
                        .catch(() => null);
                    const adIds = adRes?.data?.data?.ad_ids;
                    externalAdId = Array.isArray(adIds) && adIds[0] ? String(adIds[0]) : null;
                }
            }

            return {
                externalCampaignId,
                externalAdGroupId,
                externalAdId,
                providerRawStatus: "DISABLE",
                status: "paused",
                raw: campData,
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "TikTok campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, operationStatus: "DISABLE" });
    },

    async resumeCampaign({ accessToken, account, campaign }) {
        return this._updateCampaignStatus({ accessToken, account, campaign, operationStatus: "ENABLE" });
    },

    async _updateCampaignStatus({ accessToken, account, campaign, operationStatus }) {
        if (!campaign.externalCampaignId) return { status: operationStatus === "ENABLE" ? "active" : "paused" };
        try {
            const res = await axios.post(
                `${TIKTOK_ADS_BASE}/campaign/status/update/`,
                {
                    advertiser_id: String(account.externalAccountId),
                    campaign_ids: [String(campaign.externalCampaignId)],
                    operation_status: operationStatus,
                },
                { headers: buildTikTokHeaders(accessToken), timeout: 15000 }
            );
            const data = assertTikTokData(res, `Failed to update TikTok campaign status to ${operationStatus}`);
            return { success: true, result: data, providerRawStatus: operationStatus };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, `Failed to update TikTok campaign status to ${operationStatus}`);
        }
    },

    async fetchInsights({ accessToken, account, startDate, endDate, dataLevel = "AUCTION_CAMPAIGN" }) {
        const advertiserId = String(account.externalAccountId);
        const now = new Date();
        const end = endDate || now.toISOString().slice(0, 10);
        const start = startDate || new Date(now.getTime() - 29 * 86400_000).toISOString().slice(0, 10);

        const dimField = dataLevel === "AUCTION_AD" ? "ad_id" : dataLevel === "AUCTION_ADGROUP" ? "adgroup_id" : "campaign_id";
        const nameMetric = dataLevel === "AUCTION_AD" ? "ad_name" : dataLevel === "AUCTION_ADGROUP" ? "adgroup_name" : "campaign_name";

        try {
            const res = await axios.get(`${TIKTOK_ADS_BASE}/report/integrated/get/`, {
                params: {
                    advertiser_id: advertiserId,
                    report_type: "BASIC",
                    data_level: dataLevel,
                    dimensions: JSON.stringify([dimField]),
                    metrics: JSON.stringify([
                        nameMetric,
                        "spend",
                        "impressions",
                        "clicks",
                        "ctr",
                        "cpc",
                        "conversion",
                        "cost_per_conversion",
                        "video_play_actions",
                        "video_watched_2s",
                        "video_watched_6s",
                    ]),
                    start_date: start,
                    end_date: end,
                    page_size: 100,
                },
                headers: buildTikTokHeaders(accessToken),
                timeout: 20000,
            });
            const data = assertTikTokData(res, "Failed to fetch TikTok reporting insights");
            return (data?.list || []).map((row) => ({
                id: row.dimensions?.[dimField] || null,
                name: row.metrics?.[nameMetric] || row.dimensions?.[dimField] || "Campaign",
                spend: Number(row.metrics?.spend || 0),
                impressions: Number(row.metrics?.impressions || 0),
                clicks: Number(row.metrics?.clicks || 0),
                ctr: Number(row.metrics?.ctr || 0),
                cpc: Number(row.metrics?.cpc || 0),
                conversions: Number(row.metrics?.conversion || 0),
                costPerConversion: Number(row.metrics?.cost_per_conversion || 0),
                videoPlays: Number(row.metrics?.video_play_actions || 0),
                video2sViews: Number(row.metrics?.video_watched_2s || 0),
                video6sViews: Number(row.metrics?.video_watched_6s || 0),
            }));
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to fetch TikTok insights");
        }
    },

    async listCustomAudiences({ accessToken, account }) {
        try {
            const res = await axios.get(`${TIKTOK_ADS_BASE}/dmp/custom_audience/list/`, {
                params: { advertiser_id: String(account.externalAccountId), page_size: 50 },
                headers: buildTikTokHeaders(accessToken),
                timeout: 15000,
            });
            const data = assertTikTokData(res, "Failed to list TikTok DMP audiences");
            return data?.list || [];
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to list TikTok custom audiences");
        }
    },

    async createCustomAudience({ accessToken, account, name, audienceType = "CUSTOMER_FILE", calculateType = "MULTIPLE_TYPES" }) {
        try {
            const res = await axios.post(
                `${TIKTOK_ADS_BASE}/dmp/custom_audience/create/`,
                {
                    advertiser_id: String(account.externalAccountId),
                    custom_audience_name: name,
                    audience_sub_type: "NORMAL",
                    file_paths: [],
                    calculate_type: calculateType,
                    audience_type: audienceType,
                },
                { headers: buildTikTokHeaders(accessToken), timeout: 15000 }
            );
            return assertTikTokData(res, "Failed to create TikTok DMP custom audience");
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to create TikTok custom audience");
        }
    },

    async listPixels({ accessToken, account }) {
        try {
            const res = await axios.get(`${TIKTOK_ADS_BASE}/pixel/list/`, {
                params: { advertiser_id: String(account.externalAccountId), page_size: 50 },
                headers: buildTikTokHeaders(accessToken),
                timeout: 15000,
            });
            const data = assertTikTokData(res, "Failed to list TikTok Pixels");
            return data?.pixels || [];
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to fetch TikTok pixels");
        }
    },

    async sendConversionEvent({ accessToken, pixelCode, eventName, eventId, timestamp, context, properties, testEventCode }) {
        try {
            const payload = {
                pixel_code: String(pixelCode),
                event: String(eventName || "CompletePayment"),
                event_id: eventId ? String(eventId) : undefined,
                timestamp: timestamp || new Date().toISOString(),
                context: context || {},
                properties: properties || {},
            };
            if (testEventCode) {
                payload.test_event_code = String(testEventCode);
            }
            const res = await axios.post(`${TIKTOK_ADS_BASE}/pixel/track/`, payload, {
                headers: buildTikTokHeaders(accessToken),
                timeout: 15000,
            });
            return assertTikTokData(res, "Failed to send TikTok Events API event");
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Events API", err, "TikTok Events API track call failed");
        }
    },

    async listCatalogs({ accessToken, bcId }) {
        try {
            const res = await axios.get(`${TIKTOK_ADS_BASE}/catalog/get/`, {
                params: { bc_id: String(bcId), page_size: 50 },
                headers: buildTikTokHeaders(accessToken),
                timeout: 15000,
            });
            const data = assertTikTokData(res, "Failed to list TikTok Business Center catalogs");
            return data?.list || [];
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to fetch TikTok catalogs");
        }
    },

    async fetchAdReviewStatus({ accessToken, account, adIds = [] }) {
        try {
            const params = {
                advertiser_id: String(account.externalAccountId),
                page_size: 50,
            };
            if (Array.isArray(adIds) && adIds.length > 0) {
                params.filtering = JSON.stringify({ ad_ids: adIds.map(String) });
            }
            const res = await axios.get(`${TIKTOK_ADS_BASE}/ad/get/`, {
                params,
                headers: buildTikTokHeaders(accessToken),
                timeout: 15000,
            });
            const data = assertTikTokData(res, "Failed to fetch TikTok ad moderation statuses");
            return (data?.list || []).map((ad) => ({
                adId: ad.ad_id,
                adName: ad.ad_name,
                operationStatus: ad.operation_status,
                secondaryStatus: ad.secondary_status,
                isSparkAd: Boolean(ad.tiktok_item_id),
            }));
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("TikTok Marketing API", err, "Failed to retrieve TikTok ad review statuses");
        }
    },
};
