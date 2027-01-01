import axios from "axios";
import {
    AdProviderError,
    classifyAdHttpError,
    getDefaultAdCallbackUrl,
    resolveAdProviderCredential,
} from "./baseAdProvider.js";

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

const ZERO_DECIMAL_CURRENCIES = new Set(["JPY", "KRW", "VND", "CLP", "ISK", "TWD", "HUF"]);

export function toMetaMinorUnits(amount, currency = "USD") {
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) return 0;
    const code = String(currency || "USD").toUpperCase();
    return ZERO_DECIMAL_CURRENCIES.has(code) ? Math.round(num) : Math.round(num * 100);
}

export function normalizeActId(externalAccountId) {
    const id = String(externalAccountId || "").trim();
    return id.startsWith("act_") ? id : `act_${id}`;
}

export function mapMetaPlacements(placements = []) {
    const publisherPlatforms = new Set();
    const facebookPositions = [];
    const instagramPositions = [];
    const messengerPositions = [];
    const threadsPositions = [];

    for (const p of placements) {
        if (p === "facebook_feed") {
            publisherPlatforms.add("facebook");
            facebookPositions.push("feed");
        } else if (p === "facebook_stories") {
            publisherPlatforms.add("facebook");
            facebookPositions.push("story");
        } else if (p === "facebook_reels") {
            publisherPlatforms.add("facebook");
            facebookPositions.push("facebook_reels");
        } else if (p === "instagram_feed") {
            publisherPlatforms.add("instagram");
            instagramPositions.push("stream");
        } else if (p === "instagram_stories") {
            publisherPlatforms.add("instagram");
            instagramPositions.push("story");
        } else if (p === "instagram_reels") {
            publisherPlatforms.add("instagram");
            instagramPositions.push("reels");
        } else if (p === "messenger_inbox") {
            publisherPlatforms.add("messenger");
            messengerPositions.push("messenger_home");
        } else if (p === "whatsapp_click_to_chat") {
            publisherPlatforms.add("facebook");
            publisherPlatforms.add("instagram");
        } else if (p === "threads_eligible_only") {
            publisherPlatforms.add("threads");
            threadsPositions.push("threads_stream");
        }
    }

    if (publisherPlatforms.size === 0) return undefined;
    const out = { publisher_platforms: Array.from(publisherPlatforms) };
    if (facebookPositions.length) out.facebook_positions = facebookPositions;
    if (instagramPositions.length) out.instagram_positions = instagramPositions;
    if (messengerPositions.length) out.messenger_positions = messengerPositions;
    if (threadsPositions.length) out.threads_positions = threadsPositions;
    return out;
}

function getAppCredentials() {
    const clientId = resolveAdProviderCredential("meta_ads", "META_ADS_APP_ID") || resolveAdProviderCredential("meta_ads", "FACEBOOK_APP_ID");
    const clientSecret = resolveAdProviderCredential("meta_ads", "META_ADS_APP_SECRET") || resolveAdProviderCredential("meta_ads", "FACEBOOK_APP_SECRET");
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
        refreshToken: false,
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
        capi: true,
        catalogs: true,
        leadRetrieval: true,
        creativePreviews: true,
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
                // Keep initial token if long-lived exchange not applicable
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

    // ─── Meta Marketing API Campaign -> Ad Set -> Creative -> Ad Launch ─────
    async launchCampaign({ accessToken, account, campaign, adGroup, ad }) {
        const actId = normalizeActId(account.externalAccountId);
        const budgetMinor = toMetaMinorUnits(campaign.budgetAmount, campaign.currency);

        try {
            // 1. Create Meta Campaign
            const campBody = {
                name: campaign.name,
                objective: campaign.objective || "OUTCOME_TRAFFIC",
                status: campaign.startDate && new Date(campaign.startDate) > new Date() ? "PAUSED" : "PAUSED",
                buying_type: campaign.buyingType || "AUCTION",
                special_ad_categories:
                    Array.isArray(campaign.specialAdCategories) && campaign.specialAdCategories.length
                        ? campaign.specialAdCategories.filter((c) => c !== "NONE")
                        : [],
            };
            if (campaign.budgetType === "lifetime") {
                campBody.lifetime_budget = budgetMinor;
            } else {
                campBody.daily_budget = budgetMinor;
            }

            const campRes = await axios.post(`${GRAPH_BASE}/${actId}/campaigns`, campBody, {
                params: { access_token: accessToken },
                timeout: 20000,
            });
            const externalCampaignId = campRes.data?.id;
            if (!externalCampaignId) {
                throw new AdProviderError("Meta Marketing API did not return a campaign ID.", { status: 502 });
            }

            // 2. Create Meta Ad Set under Campaign
            const targetingSpec = {
                geo_locations: {
                    countries:
                        adGroup?.targeting?.locations?.map((l) => l.country).filter(Boolean).length
                            ? adGroup.targeting.locations.map((l) => l.country).filter(Boolean)
                            : ["US"],
                },
                age_min: Number(adGroup?.targeting?.ageMin) || 18,
                age_max: Number(adGroup?.targeting?.ageMax) || 65,
            };
            if (adGroup?.targeting?.genders?.[0] === "male") targetingSpec.genders = [1];
            else if (adGroup?.targeting?.genders?.[0] === "female") targetingSpec.genders = [2];
            if (Array.isArray(adGroup?.targeting?.customAudienceIds) && adGroup.targeting.customAudienceIds.length) {
                targetingSpec.custom_audiences = adGroup.targeting.customAudienceIds.map((id) => ({ id }));
            }
            const placementObj = mapMetaPlacements(adGroup?.targeting?.placements || []);
            if (placementObj) Object.assign(targetingSpec, placementObj);

            const adSetBody = {
                name: adGroup?.name || `${campaign.name} Ad Set`,
                campaign_id: externalCampaignId,
                billing_event: "IMPRESSIONS",
                optimization_goal: campaign.optimizationGoal || "LINK_CLICKS",
                bid_strategy: campaign.bidStrategy || "LOWEST_COST_WITHOUT_CAP",
                targeting: targetingSpec,
                status: "PAUSED",
            };
            if (campaign.startDate) adSetBody.start_time = new Date(campaign.startDate).toISOString();
            if (campaign.endDate) adSetBody.end_time = new Date(campaign.endDate).toISOString();
            if (campaign.tracking?.pixelId) {
                adSetBody.promoted_object = {
                    pixel_id: campaign.tracking.pixelId,
                    custom_event_type: "PURCHASE",
                };
            }

            const adSetRes = await axios.post(`${GRAPH_BASE}/${actId}/adsets`, adSetBody, {
                params: { access_token: accessToken },
                timeout: 20000,
            });
            const externalAdGroupId = adSetRes.data?.id || null;

            // 3. Create Ad Creative & Ad if Page identity is selected/available
            let externalCreativeId = null;
            let externalAdId = null;
            const pageId =
                ad?.creative?.identityPageId ||
                account?.selectedAssets?.defaultPageId ||
                account?.assets?.facebookPages?.[0]?.id ||
                null;

            if (pageId && ad && externalAdGroupId) {
                const creativePayload = {
                    name: `${ad.name || campaign.name} Creative`,
                    object_story_spec: {
                        page_id: pageId,
                        ...(ad.creative?.identityInstagramActorId || account?.selectedAssets?.defaultInstagramActorId
                            ? {
                                  instagram_user_id:
                                      ad.creative?.identityInstagramActorId || account.selectedAssets.defaultInstagramActorId,
                              }
                            : {}),
                        link_data: {
                            link: ad.creative?.destinationUrl || "https://www.socialsync.developersphere.dev",
                            message: ad.creative?.primaryText || campaign.name,
                            name: ad.creative?.headline || campaign.name,
                            description: ad.creative?.description || "",
                            ...(ad.creative?.mediaUrls?.[0]?.url ? { picture: ad.creative.mediaUrls[0].url } : {}),
                            call_to_action: { type: ad.creative?.callToAction || "LEARN_MORE" },
                        },
                    },
                };

                const creativeRes = await axios.post(`${GRAPH_BASE}/${actId}/adcreatives`, creativePayload, {
                    params: { access_token: accessToken },
                    timeout: 20000,
                });
                externalCreativeId = creativeRes.data?.id || null;

                if (externalCreativeId) {
                    const adRes = await axios.post(
                        `${GRAPH_BASE}/${actId}/ads`,
                        {
                            name: ad.name || `${campaign.name} Ad`,
                            adset_id: externalAdGroupId,
                            creative: { creative_id: externalCreativeId },
                            status: "PAUSED",
                        },
                        { params: { access_token: accessToken }, timeout: 20000 }
                    );
                    externalAdId = adRes.data?.id || null;
                }
            }

            return {
                externalCampaignId: String(externalCampaignId),
                externalAdGroupId: externalAdGroupId ? String(externalAdGroupId) : null,
                externalCreativeId: externalCreativeId ? String(externalCreativeId) : null,
                externalAdId: externalAdId ? String(externalAdId) : null,
                providerRawStatus: "PAUSED",
                status: "paused",
                raw: {
                    campaign: campRes.data,
                    adsetId: externalAdGroupId,
                    creativeId: externalCreativeId,
                    adId: externalAdId,
                },
            };
        } catch (err) {
            if (err instanceof AdProviderError) throw err;
            throw classifyAdHttpError("Meta Marketing API", err, "Meta campaign launch failed");
        }
    },

    async pauseCampaign({ accessToken, campaign }) {
        if (!campaign.externalCampaignId) return { status: "paused" };
        try {
            const res = await axios.post(
                `${GRAPH_BASE}/${encodeURIComponent(campaign.externalCampaignId)}`,
                { status: "PAUSED" },
                { params: { access_token: accessToken }, timeout: 15000 }
            );
            return { success: Boolean(res.data?.success), providerRawStatus: "PAUSED" };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to pause Meta campaign");
        }
    },

    async resumeCampaign({ accessToken, campaign }) {
        if (!campaign.externalCampaignId) return { status: "active" };
        try {
            const res = await axios.post(
                `${GRAPH_BASE}/${encodeURIComponent(campaign.externalCampaignId)}`,
                { status: "ACTIVE" },
                { params: { access_token: accessToken }, timeout: 15000 }
            );
            return { success: Boolean(res.data?.success), providerRawStatus: "ACTIVE" };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to resume Meta campaign");
        }
    },

    async archiveCampaign({ accessToken, externalCampaignId }) {
        try {
            const res = await axios.post(
                `${GRAPH_BASE}/${encodeURIComponent(externalCampaignId)}`,
                { status: "ARCHIVED" },
                { params: { access_token: accessToken }, timeout: 15000 }
            );
            return { success: Boolean(res.data?.success), providerRawStatus: "ARCHIVED" };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to archive Meta campaign");
        }
    },

    async fetchInsights({ accessToken, externalAccountId, datePreset = "last_30d", breakdowns = [], level = "campaign" }) {
        const actId = normalizeActId(externalAccountId);
        try {
            const params = {
                level,
                date_preset: datePreset,
                fields:
                    "campaign_id,campaign_name,adset_id,adset_name,impressions,reach,frequency,clicks,ctr,cpc,cpm,spend,actions,action_values,cost_per_action_type",
                limit: 100,
                access_token: accessToken,
            };
            if (Array.isArray(breakdowns) && breakdowns.length > 0) {
                params.breakdowns = breakdowns.join(",");
            }
            const res = await axios.get(`${GRAPH_BASE}/${actId}/insights`, { params, timeout: 20000 });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch Meta Ads insights");
        }
    },

    async listCustomAudiences({ accessToken, externalAccountId }) {
        const actId = normalizeActId(externalAccountId);
        try {
            const res = await axios.get(`${GRAPH_BASE}/${actId}/customaudiences`, {
                params: {
                    fields: "id,name,subtype,approximate_count_lower_bound,approximate_count_upper_bound,delivery_status",
                    limit: 50,
                    access_token: accessToken,
                },
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch Meta custom audiences");
        }
    },

    async createCustomAudience({ accessToken, externalAccountId, name, subtype = "CUSTOM", description = "", customerFileSource = "USER_PROVIDED_ONLY" }) {
        const actId = normalizeActId(externalAccountId);
        try {
            const res = await axios.post(
                `${GRAPH_BASE}/${actId}/customaudiences`,
                {
                    name,
                    subtype,
                    description,
                    customer_file_source: customerFileSource,
                },
                { params: { access_token: accessToken }, timeout: 15000 }
            );
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to create Meta custom audience");
        }
    },

    async listCatalogs({ accessToken, businessId }) {
        try {
            const res = await axios.get(`${GRAPH_BASE}/${encodeURIComponent(businessId)}/owned_product_catalogs`, {
                params: { fields: "id,name,product_count,vertical", limit: 50, access_token: accessToken },
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch Meta product catalogs");
        }
    },

    async listLeadForms({ accessToken, pageId }) {
        try {
            const res = await axios.get(`${GRAPH_BASE}/${encodeURIComponent(pageId)}/leadgen_forms`, {
                params: { fields: "id,name,status,leads_count,created_time", limit: 50, access_token: accessToken },
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch Meta leadgen forms");
        }
    },

    async fetchLeads({ accessToken, formId }) {
        try {
            const res = await axios.get(`${GRAPH_BASE}/${encodeURIComponent(formId)}/leads`, {
                params: { fields: "id,created_time,field_data,ad_id,campaign_id", limit: 100, access_token: accessToken },
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch leads from Meta form");
        }
    },

    async sendConversionEvent({ accessToken, pixelId, events = [], testEventCode = null }) {
        try {
            const payload = { data: events };
            if (testEventCode) payload.test_event_code = testEventCode;
            const res = await axios.post(`${GRAPH_BASE}/${encodeURIComponent(pixelId)}/events`, payload, {
                params: { access_token: accessToken },
                timeout: 15000,
            });
            return res.data;
        } catch (err) {
            throw classifyAdHttpError("Meta Conversions API", err, "Failed to deliver Meta CAPI event");
        }
    },

    async generatePreview({ accessToken, externalAdId, adFormat = "DESKTOP_FEED_STANDARD" }) {
        try {
            const res = await axios.get(`${GRAPH_BASE}/${encodeURIComponent(externalAdId)}/previews`, {
                params: { ad_format: adFormat, access_token: accessToken },
                timeout: 15000,
            });
            return res.data?.data || [];
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to fetch Meta ad preview");
        }
    },

    async getDiagnostics({ accessToken, externalAccountId }) {
        const actId = normalizeActId(externalAccountId);
        try {
            const [accRes, permsRes] = await Promise.all([
                axios.get(`${GRAPH_BASE}/${actId}`, {
                    params: {
                        fields: "id,name,account_status,disable_reason,currency,timezone_name,amount_spent,spend_cap,funding_source_details",
                        access_token: accessToken,
                    },
                    timeout: 15000,
                }),
                axios.get(`${GRAPH_BASE}/me/permissions`, { params: { access_token: accessToken }, timeout: 15000 }),
            ]);
            const granted = (permsRes.data?.data || []).filter((p) => p.status === "granted").map((p) => p.permission);
            const missing = META_ADS_SCOPES.filter((s) => !granted.includes(s));
            return {
                account: accRes.data,
                grantedScopes: granted,
                missingScopes: missing,
                graphVersion: GRAPH_VERSION,
            };
        } catch (err) {
            throw classifyAdHttpError("Meta Marketing API", err, "Failed to inspect Meta Ad Account diagnostics");
        }
    },
};
