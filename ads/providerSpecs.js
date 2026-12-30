export const PROVIDER_CAMPAIGN_SPECS = Object.freeze({
    meta_ads: {
        provider: "meta_ads",
        label: "Meta Marketing API (Facebook, Instagram, Messenger, WhatsApp)",
        campaignTypes: ["AUCTION", "RESERVED_REACH_AND_FREQUENCY"],
        objectives: [
            { value: "OUTCOME_AWARENESS", label: "Brand Awareness & Reach" },
            { value: "OUTCOME_TRAFFIC", label: "Website Traffic" },
            { value: "OUTCOME_ENGAGEMENT", label: "Engagement & Messages" },
            { value: "OUTCOME_LEADS", label: "Leads" },
            { value: "OUTCOME_APP_PROMOTION", label: "App Promotion" },
            { value: "OUTCOME_SALES", label: "Sales & Catalog Conversions" },
        ],
        buyingTypes: ["AUCTION", "RESERVED"],
        specialAdCategories: ["NONE", "CREDIT", "EMPLOYMENT", "HOUSING", "ISSUES_ELECTIONS_POLITICS"],
        budgetTypes: ["daily", "lifetime"],
        minDailyBudgetUsd: 1,
        bidStrategies: ["LOWEST_COST_WITHOUT_CAP", "COST_CAP", "BID_CAP", "LOWEST_COST_WITH_MIN_ROAS"],
        optimizationGoals: ["LINK_CLICKS", "LANDING_PAGE_VIEWS", "IMPRESSIONS", "REACH", "OFFSITE_CONVERSIONS", "LEAD_GENERATION", "CONVERSATIONS"],
        placements: [
            "facebook_feed",
            "facebook_stories",
            "facebook_reels",
            "instagram_feed",
            "instagram_stories",
            "instagram_reels",
            "messenger_inbox",
            "whatsapp_click_to_chat",
            "threads_eligible_only",
        ],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: true,
            behaviors: true,
            keywords: false,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "single_image", label: "Single Image Ad", requiresMedia: "image" },
            { value: "video", label: "Video Ad / Reels / Stories", requiresMedia: "video" },
            { value: "carousel", label: "Carousel Ad (2–10 cards)", requiresMedia: "carousel" },
            { value: "collection", label: "Collection Ad", requiresMedia: "image" },
            { value: "lead_ad", label: "Instant Lead Form Ad", requiresMedia: "image" },
            { value: "click_to_message", label: "Click-to-Messenger / WhatsApp Ad", requiresMedia: "image" },
            { value: "catalog", label: "Dynamic Catalog Ad", requiresMedia: "none" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "CONTACT_US", "GET_QUOTE", "BOOK_NOW", "DOWNLOAD", "SEND_WHATSAPP_MESSAGE", "SEND_MESSAGE"],
        textLimits: { primaryTextMax: 2200, headlineMax: 255, descriptionMax: 255 },
        mediaRules: { maxImageBytes: 30 * 1024 * 1024, maxVideoBytes: 4 * 1024 * 1024 * 1024, minWidth: 600 },
        trackingType: "meta_pixel",
    },

    google_ads: {
        provider: "google_ads",
        label: "Google Ads & YouTube Advertising",
        campaignTypes: ["SEARCH", "DISPLAY", "DEMAND_GEN", "PERFORMANCE_MAX", "SHOPPING", "APP"],
        objectives: [
            { value: "SALES", label: "Sales" },
            { value: "LEADS", label: "Leads" },
            { value: "WEBSITE_TRAFFIC", label: "Website Traffic" },
            { value: "AWARENESS_AND_CONSIDERATION", label: "Brand Awareness & YouTube Consideration (Demand Gen)" },
            { value: "APP_PROMOTION", label: "App Promotion" },
            { value: "LOCAL_STORE_VISITS", label: "Store Visits & Local Promotions" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "campaign_total"],
        minDailyBudgetUsd: 1,
        bidStrategies: ["MAXIMIZE_CONVERSIONS", "MAXIMIZE_CONVERSION_VALUE", "TARGET_CPA", "TARGET_ROAS", "MANUAL_CPC", "MAXIMIZE_CLICKS"],
        optimizationGoals: ["CONVERSIONS", "CONVERSION_VALUE", "CLICKS", "IMPRESSIONS"],
        placements: ["google_search", "search_partners", "google_display_network", "youtube_in_stream_demand_gen", "youtube_shorts_demand_gen", "discover", "gmail"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: true,
            behaviors: false,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: false,
        },
        formats: [
            { value: "responsive_search_ad", label: "Responsive Search Ad", requiresMedia: "none" },
            { value: "responsive_display_ad", label: "Responsive Display Ad", requiresMedia: "image" },
            { value: "demand_gen_video", label: "YouTube / Demand Gen Video Ad", requiresMedia: "video" },
            { value: "demand_gen_carousel", label: "Demand Gen Multi-Card Ad", requiresMedia: "carousel" },
            { value: "shopping_product", label: "Shopping Product Feed Ad", requiresMedia: "none" },
            { value: "app_ad", label: "App Campaign Asset Ad", requiresMedia: "none" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "GET_QUOTE", "CONTACT_US", "INSTALL", "VISIT_SITE"],
        textLimits: { primaryTextMax: 90, headlineMax: 30, descriptionMax: 90 },
        mediaRules: { maxImageBytes: 5 * 1024 * 1024, maxVideoBytes: 2 * 1024 * 1024 * 1024, minWidth: 300 },
        youtubeLimitationNote:
            "YouTube programmatic creation uses Google Ads Demand Gen / Video workflows via Google Ads API. Legacy VIDEO campaigns may only support reporting & pause/resume via API.",
        trackingType: "google_conversion_action",
    },

    tiktok_ads: {
        provider: "tiktok_ads",
        label: "TikTok Ads (Marketing API)",
        campaignTypes: ["AUCTION"],
        objectives: [
            { value: "REACH", label: "Reach" },
            { value: "TRAFFIC", label: "Traffic" },
            { value: "VIDEO_VIEWS", label: "Video Views" },
            { value: "LEAD_GENERATION", label: "Lead Generation" },
            { value: "APP_PROMOTION", label: "App Promotion" },
            { value: "WEB_CONVERSIONS", label: "Website Conversions" },
            { value: "PRODUCT_SALES", label: "Product Sales" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE", "HOUSING", "EMPLOYMENT", "CREDIT"],
        budgetTypes: ["daily", "lifetime"],
        minDailyBudgetUsd: 20, // TikTok Ad Group/Campaign minimum budget requirement
        bidStrategies: ["BID_TYPE_NO_BID", "BID_TYPE_CUSTOM"],
        optimizationGoals: ["CLICK", "CONVERT", "REACH", "VIDEO_VIEW", "LEAD_GENERATION"],
        placements: ["tiktok_feed", "tiktok_search", "pangle_where_enabled"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: false,
            behaviors: true,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "in_feed_video", label: "In-Feed Video Ad", requiresMedia: "video" },
            { value: "spark_ads", label: "Spark Ad (Authorized TikTok Post)", requiresMedia: "none" },
            { value: "carousel_catalog", label: "TikTok Carousel / Catalog Ad", requiresMedia: "carousel" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "DOWNLOAD", "CONTACT_US", "BOOK_NOW"],
        textLimits: { primaryTextMax: 100, headlineMax: 100, descriptionMax: 100 },
        mediaRules: { maxImageBytes: 20 * 1024 * 1024, maxVideoBytes: 500 * 1024 * 1024, minWidth: 540 },
        trackingType: "tiktok_pixel",
    },

    linkedin_ads: {
        provider: "linkedin_ads",
        label: "LinkedIn Advertising API",
        campaignTypes: ["SPONSORED_UPDATES", "TEXT_AD", "SPONSORED_INMAILS"],
        objectives: [
            { value: "BRAND_AWARENESS", label: "Brand Awareness" },
            { value: "WEBSITE_VISITS", label: "Website Visits" },
            { value: "ENGAGEMENT", label: "Engagement" },
            { value: "VIDEO_VIEWS", label: "Video Views" },
            { value: "LEAD_GENERATION", label: "Lead Generation" },
            { value: "WEBSITE_CONVERSIONS", label: "Website Conversions" },
            { value: "JOB_APPLICANTS", label: "Job Applicants" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "campaign_total"],
        minDailyBudgetUsd: 10,
        bidStrategies: ["MAXIMIZE_DELIVERY", "MANUAL_BID", "COST_CAP"],
        optimizationGoals: ["CLICKS", "IMPRESSIONS", "LEAD_GEN", "CONVERSIONS"],
        placements: ["linkedin_feed", "linkedin_audience_network", "linkedin_messaging"],
        targetingCapabilities: {
            locations: true,
            ageRange: false,
            gender: false,
            languages: true,
            interests: true,
            demographics: true, // Job titles, companies, seniority, skills
            behaviors: false,
            keywords: false,
            devices: false,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "sponsored_content_image", label: "Single Image Sponsored Content", requiresMedia: "image" },
            { value: "sponsored_content_video", label: "Video Sponsored Content", requiresMedia: "video" },
            { value: "carousel", label: "Carousel Image Ad", requiresMedia: "carousel" },
            { value: "lead_gen_form", label: "Lead Gen Form Ad", requiresMedia: "image" },
            { value: "message_ad", label: "Sponsored Message Ad", requiresMedia: "none" },
            { value: "document_ad", label: "Document Ad", requiresMedia: "image" },
        ],
        ctas: ["LEARN_MORE", "SIGN_UP", "APPLY_NOW", "DOWNLOAD", "REQUEST_DEMO", "REGISTER"],
        textLimits: { primaryTextMax: 600, headlineMax: 200, descriptionMax: 300 },
        mediaRules: { maxImageBytes: 5 * 1024 * 1024, maxVideoBytes: 200 * 1024 * 1024, minWidth: 400 },
        trackingType: "linkedin_insight_tag",
    },

    x_ads: {
        provider: "x_ads",
        label: "X Ads API",
        campaignTypes: ["AUCTION"],
        objectives: [
            { value: "REACH", label: "Reach" },
            { value: "ENGAGEMENTS", label: "Post Engagements" },
            { value: "WEBSITE_CLICKS", label: "Website Traffic" },
            { value: "VIDEO_VIEWS", label: "Video Views" },
            { value: "FOLLOWERS", label: "Followers" },
            { value: "APP_INSTALLS", label: "App Installs" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "campaign_total"],
        minDailyBudgetUsd: 1,
        bidStrategies: ["AUTO", "MAX", "TARGET"],
        optimizationGoals: ["LINK_CLICKS", "IMPRESSIONS", "ENGAGEMENT", "CONVERSIONS"],
        placements: ["x_timeline", "x_search", "x_replies"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: false,
            behaviors: false,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "promoted_post", label: "Promoted Text Post", requiresMedia: "none" },
            { value: "image_ad", label: "Single Image Post Ad", requiresMedia: "image" },
            { value: "video_ad", label: "Video Post Ad", requiresMedia: "video" },
            { value: "carousel", label: "Multi-Card Carousel Ad", requiresMedia: "carousel" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "DOWNLOAD"],
        textLimits: { primaryTextMax: 280, headlineMax: 70, descriptionMax: 200 },
        mediaRules: { maxImageBytes: 5 * 1024 * 1024, maxVideoBytes: 512 * 1024 * 1024, minWidth: 600 },
        trackingType: "x_pixel",
    },

    pinterest_ads: {
        provider: "pinterest_ads",
        label: "Pinterest Ads API v5",
        campaignTypes: ["STANDARD", "SHOPPING"],
        objectives: [
            { value: "AWARENESS", label: "Brand Awareness" },
            { value: "CONSIDERATION", label: "Consideration (Clicks)" },
            { value: "VIDEO_VIEW", label: "Video Views" },
            { value: "WEB_CONVERSION", label: "Conversions" },
            { value: "CATALOG_SALES", label: "Catalog Sales" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "lifetime"],
        minDailyBudgetUsd: 5,
        bidStrategies: ["AUTOMATIC_BID", "MAX_BID", "TARGET_AVG"],
        optimizationGoals: ["OUTBOUND_CLICK", "IMPRESSION", "VIDEO_VIEW", "CONVERSION"],
        placements: ["pinterest_home_feed", "pinterest_search", "related_pins"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: false,
            behaviors: false,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "standard_pin", label: "Standard Promoted Pin", requiresMedia: "image" },
            { value: "video_pin", label: "Video Pin Ad", requiresMedia: "video" },
            { value: "carousel_pin", label: "Carousel Pin Ad", requiresMedia: "carousel" },
            { value: "shopping_pin", label: "Shopping Catalog Pin", requiresMedia: "image" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "EXPLORE"],
        textLimits: { primaryTextMax: 500, headlineMax: 100, descriptionMax: 500 },
        mediaRules: { maxImageBytes: 20 * 1024 * 1024, maxVideoBytes: 2 * 1024 * 1024 * 1024, minWidth: 600 },
        trackingType: "pinterest_tag",
    },

    snapchat_ads: {
        provider: "snapchat_ads",
        label: "Snapchat Marketing API",
        campaignTypes: ["AUCTION"],
        objectives: [
            { value: "AWARENESS", label: "Awareness" },
            { value: "TRAFFIC", label: "Traffic" },
            { value: "VIDEO_VIEWS", label: "Video Views" },
            { value: "LEAD_GENERATION", label: "Lead Generation" },
            { value: "WEB_CONVERSIONS", label: "Website Conversions" },
            { value: "APP_INSTALLS", label: "App Installs" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "lifetime"],
        minDailyBudgetUsd: 5,
        bidStrategies: ["AUTO_BID", "MAX_BID", "TARGET_COST"],
        optimizationGoals: ["SWIPES", "IMPRESSIONS", "PIXEL_PURCHASE", "VIDEO_VIEWS"],
        placements: ["snapchat_between_content", "snapchat_discover", "spotlight"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: true,
            behaviors: true,
            keywords: false,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: true,
        },
        formats: [
            { value: "snap_ad", label: "Single Image / Video Snap Ad", requiresMedia: "video" },
            { value: "story_ad", label: "Story Ad", requiresMedia: "image" },
            { value: "collection_ad", label: "Collection Ad", requiresMedia: "image" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "INSTALL", "WATCH"],
        textLimits: { primaryTextMax: 80, headlineMax: 34, descriptionMax: 80 },
        mediaRules: { maxImageBytes: 5 * 1024 * 1024, maxVideoBytes: 1024 * 1024 * 1024, minWidth: 540 },
        trackingType: "snap_pixel",
    },

    microsoft_ads: {
        provider: "microsoft_ads",
        label: "Microsoft Advertising API",
        campaignTypes: ["SEARCH", "AUDIENCE", "SHOPPING"],
        objectives: [
            { value: "WEBSITE_TRAFFIC", label: "Website Visits" },
            { value: "CONVERSIONS", label: "Conversions" },
            { value: "SHOPPING_SALES", label: "Shopping Catalog Sales" },
            { value: "AUDIENCE_AWARENESS", label: "Audience Network Awareness" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily"],
        minDailyBudgetUsd: 5,
        bidStrategies: ["ENHANCED_CPC", "MAXIMIZE_CONVERSIONS", "TARGET_CPA", "TARGET_ROAS"],
        optimizationGoals: ["CLICKS", "CONVERSIONS"],
        placements: ["bing_search", "microsoft_audience_network"],
        targetingCapabilities: {
            locations: true,
            ageRange: true,
            gender: true,
            languages: true,
            interests: true,
            demographics: true,
            behaviors: false,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: false,
        },
        formats: [
            { value: "responsive_search_ad", label: "Responsive Search Ad", requiresMedia: "none" },
            { value: "audience_ad", label: "Microsoft Audience Image Ad", requiresMedia: "image" },
            { value: "shopping_product", label: "Shopping Product Ad", requiresMedia: "none" },
        ],
        ctas: ["LEARN_MORE", "SHOP_NOW", "SIGN_UP", "GET_QUOTE"],
        textLimits: { primaryTextMax: 90, headlineMax: 30, descriptionMax: 90 },
        mediaRules: { maxImageBytes: 5 * 1024 * 1024, maxVideoBytes: 100 * 1024 * 1024, minWidth: 300 },
        trackingType: "uet_tag",
    },

    reddit_ads: {
        provider: "reddit_ads",
        label: "Reddit Ads API",
        campaignTypes: ["AUCTION"],
        objectives: [
            { value: "IMPRESSIONS", label: "Brand Awareness & Reach" },
            { value: "CLICKS", label: "Traffic" },
            { value: "CONVERSIONS", label: "Conversions" },
            { value: "VIDEO_VIEWS", label: "Video Views" },
        ],
        buyingTypes: ["AUCTION"],
        specialAdCategories: ["NONE"],
        budgetTypes: ["daily", "lifetime"],
        minDailyBudgetUsd: 5,
        bidStrategies: ["MAXIMIZE_VOLUME", "MANUAL_BID"],
        optimizationGoals: ["CLICKS", "IMPRESSIONS", "CONVERSIONS", "VIDEO_VIEWS"],
        placements: ["reddit_feed", "reddit_conversation"],
        targetingCapabilities: {
            locations: true,
            ageRange: false,
            gender: false,
            languages: false,
            interests: true, // Subreddit + interest groups
            demographics: false,
            behaviors: false,
            keywords: true,
            devices: true,
            customAudiences: true,
            lookalikeAudiences: false,
        },
        formats: [
            { value: "promoted_link", label: "Promoted Text / Link Post", requiresMedia: "none" },
            { value: "image_post", label: "Promoted Image Post", requiresMedia: "image" },
            { value: "video_post", label: "Promoted Video Post", requiresMedia: "video" },
            { value: "carousel", label: "Carousel Post Ad", requiresMedia: "carousel" },
        ],
        ctas: ["LEARN_MORE", "SIGN_UP", "SHOP_NOW", "DOWNLOAD", "VIEW_MORE"],
        textLimits: { primaryTextMax: 400, headlineMax: 300, descriptionMax: 300 },
        mediaRules: { maxImageBytes: 20 * 1024 * 1024, maxVideoBytes: 1024 * 1024 * 1024, minWidth: 400 },
        trackingType: "reddit_pixel",
    },
});

export function getProviderCampaignSpec(providerKey) {
    const norm = String(providerKey || "").toLowerCase().trim();
    if (norm === "youtube_ads") {
        return PROVIDER_CAMPAIGN_SPECS.google_ads;
    }
    return PROVIDER_CAMPAIGN_SPECS[norm] || null;
}

export function validateCampaignSpec({ provider, campaign, adGroup, ad, account = null }) {
    const spec = getProviderCampaignSpec(provider);
    if (!spec) {
        return {
            valid: false,
            errors: [`Unsupported advertising provider "${provider}".`],
            warnings: [],
        };
    }

    const errors = [];
    const warnings = [];

    if (!campaign?.name || !String(campaign.name).trim()) {
        errors.push("Campaign name is required.");
    }

    const objectiveValid = spec.objectives.some((o) => o.value === campaign?.objective);
    if (!objectiveValid) {
        errors.push(`Objective "${campaign?.objective || ""}" is not supported by ${spec.label}.`);
    }

    const budgetAmount = Number(campaign?.budgetAmount);
    if (!Number.isFinite(budgetAmount) || budgetAmount <= 0) {
        errors.push("Campaign budget amount must be greater than 0.");
    } else if (budgetAmount < spec.minDailyBudgetUsd && campaign?.budgetType === "daily") {
        warnings.push(
            `${spec.label} typically requires at least ${spec.minDailyBudgetUsd} ${account?.currency || campaign?.currency || "USD"}/day minimum daily spend.`
        );
    }

    if (!spec.budgetTypes.includes(campaign?.budgetType || "daily")) {
        errors.push(`Budget type "${campaign?.budgetType}" is unsupported by ${spec.label}. Supported: ${spec.budgetTypes.join(", ")}.`);
    }

    if (account?.currency && campaign?.currency && String(account.currency).toUpperCase() !== String(campaign.currency).toUpperCase()) {
        errors.push(
            `Currency mismatch: Ad account uses ${account.currency}, campaign specified ${campaign.currency}. CortexAI never silently converts ad currencies.`
        );
    }

    if (campaign?.startDate && campaign?.endDate && new Date(campaign.endDate) <= new Date(campaign.startDate)) {
        errors.push("Campaign end date must be after start date.");
    }

    if (adGroup && !String(adGroup.name || "").trim()) {
        errors.push("Ad Group / Ad Set name is required.");
    }

    if (ad) {
        const formatSpec = spec.formats.find((f) => f.value === ad.format);
        if (!formatSpec) {
            errors.push(`Ad format "${ad.format}" is not supported by ${spec.label}.`);
        } else {
            const mediaList = ad.creative?.mediaUrls || [];
            if (formatSpec.requiresMedia === "image" && !mediaList.some((m) => m.resourceType === "image")) {
                warnings.push(`Format "${formatSpec.label}" expects at least one image asset before launch.`);
            }
            if (formatSpec.requiresMedia === "video" && !mediaList.some((m) => m.resourceType === "video")) {
                warnings.push(`Format "${formatSpec.label}" expects a video asset before launch.`);
            }
            if (formatSpec.requiresMedia === "carousel" && (ad.creative?.carouselCards?.length || 0) < 2) {
                warnings.push(`Carousel ads require at least 2 carousel cards before launch.`);
            }
        }

        const primaryLen = String(ad.creative?.primaryText || "").length;
        if (primaryLen > spec.textLimits.primaryTextMax) {
            errors.push(`Primary text (${primaryLen}) exceeds ${spec.label} limit (${spec.textLimits.primaryTextMax} chars).`);
        }
        const headlineLen = String(ad.creative?.headline || "").length;
        if (headlineLen > spec.textLimits.headlineMax) {
            errors.push(`Headline (${headlineLen}) exceeds ${spec.label} limit (${spec.textLimits.headlineMax} chars).`);
        }
    }

    if (!campaign?.tracking?.pixelId && !campaign?.tracking?.conversionActionId) {
        warnings.push("No Pixel, Conversions API, or Conversion Action attached — off-site conversion metrics will not attribute automatically.");
    }

    if (spec.youtubeLimitationNote) {
        warnings.push(spec.youtubeLimitationNote);
    }

    return {
        valid: errors.length === 0,
        errors,
        warnings,
    };
}
