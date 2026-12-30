import { getAllPlatformCapabilities } from "./registry.js";

/**
 * Searchable Platform Access & Approval Directory.
 * Distinguishes parent company shared APIs from independent platform APIs and
 * defines official non-secret fields per platform.
 */
const CORE_DIRECTORY_PLATFORMS = [
    // ── META (Shared Graph / Marketing API Ecosystem) ──────────────────────────
    {
        key: "facebook",
        label: "Facebook (Pages & Meta Ads)",
        company: "Meta",
        apiGroup: "meta_marketing_api",
        kind: "advertising_and_social",
        sharedApiNote:
            "Uses Meta Graph API & Meta Marketing API. Tester invitations only grant app test-role access; public commercial advertising requires Business Verification and Meta App Review for ads_management / ads_read.",
        availableRoles: ["Tester", "Developer", "Ad Account Advertiser", "Ad Account Analyst"],
        recommendedPermissions: [
            "ads_management",
            "ads_read",
            "business_management",
            "pages_manage_posts",
            "pages_read_engagement",
            "leads_retrieval",
        ],
        requiredFields: ["businessManagerId", "adAccountId"],
        optionalFields: ["developerAppId", "businessPortfolioId", "pageId"],
        supportsApiTesterInvite: true,
    },
    {
        key: "instagram",
        label: "Instagram (Professional & Meta Ads)",
        company: "Meta",
        apiGroup: "meta_marketing_api",
        kind: "advertising_and_social",
        sharedApiNote:
            "Instagram paid placements run through Meta Marketing API under your Meta Business Portfolio & Ad Account; organic Instagram Business Login scopes do not grant Ads access.",
        availableRoles: ["Tester", "Developer", "Ad Account Advertiser"],
        recommendedPermissions: [
            "ads_management",
            "ads_read",
            "business_management",
            "instagram_basic",
            "instagram_content_publish",
        ],
        requiredFields: ["businessManagerId", "adAccountId"],
        optionalFields: ["developerAppId", "businessPortfolioId", "pageId"],
        supportsApiTesterInvite: true,
    },
    {
        key: "messenger",
        label: "Messenger (Click-to-Messenger Ads)",
        company: "Meta",
        apiGroup: "meta_marketing_api",
        kind: "advertising",
        sharedApiNote:
            "Messenger ads and placements operate through the shared Meta Marketing API and connected Facebook Page — not an independent Ads API.",
        availableRoles: ["Tester", "Ad Account Advertiser"],
        recommendedPermissions: ["ads_management", "ads_read", "pages_messaging", "pages_show_list"],
        requiredFields: ["businessManagerId", "adAccountId", "pageId"],
        optionalFields: ["developerAppId", "businessPortfolioId"],
        supportsApiTesterInvite: true,
    },
    {
        key: "whatsapp_business",
        label: "WhatsApp Business (Click-to-WhatsApp Ads)",
        company: "Meta",
        apiGroup: "meta_marketing_api",
        kind: "advertising",
        sharedApiNote:
            "Click-to-WhatsApp advertising runs through Meta Marketing API (`ads_management`) linked to your Meta Business Portfolio & WhatsApp Business Account; Cloud Messaging is managed separately.",
        availableRoles: ["Tester", "Ad Account Advertiser", "Business Portfolio Member"],
        recommendedPermissions: ["ads_management", "ads_read", "whatsapp_business_management", "business_management"],
        requiredFields: ["businessManagerId", "adAccountId"],
        optionalFields: ["businessPortfolioId", "pageId", "developerAppId"],
        supportsApiTesterInvite: true,
    },
    {
        key: "threads",
        label: "Threads (Publishing & Eligible Ad Placements)",
        company: "Meta",
        apiGroup: "meta_marketing_api",
        kind: "advertising_and_social",
        sharedApiNote:
            "Threads organic publishing uses Threads Graph API; paid Threads placements are only exposed where eligible through the Meta Marketing API.",
        availableRoles: ["Tester", "Developer", "Ad Account Advertiser"],
        recommendedPermissions: ["threads_basic", "threads_content_publish", "ads_management"],
        requiredFields: ["businessManagerId"],
        optionalFields: ["adAccountId", "developerAppId", "businessPortfolioId"],
        supportsApiTesterInvite: true,
    },

    // ── GOOGLE (Shared Google Ads API Ecosystem) ───────────────────────────────
    {
        key: "google_ads",
        label: "Google Ads (Search, Display, PMax, Shopping)",
        company: "Google",
        apiGroup: "google_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Uses the official Google Ads API with an approved Developer Token (`adwords` OAuth scope). Test account access (`Test Account` / MCC) is separate from Basic or Standard API Production Access.",
        availableRoles: ["Test Account User", "Google Ads Manager Client", "Standard Operator"],
        recommendedPermissions: ["https://www.googleapis.com/auth/adwords"],
        requiredFields: ["googleAdsCustomerId"],
        optionalFields: ["developerAccountId", "developerAppId", "businessManagerId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "youtube_ads",
        label: "YouTube Advertising (via Google Ads API)",
        company: "Google",
        apiGroup: "google_ads_api",
        kind: "advertising",
        sharedApiNote:
            "YouTube paid advertising (Demand Gen / Video campaigns) runs through Google Ads API — NOT YouTube Data API v3. Legacy Video campaign creation may have Google Ads API restrictions.",
        availableRoles: ["Test Account User", "Google Ads Campaign Operator"],
        recommendedPermissions: ["https://www.googleapis.com/auth/adwords", "https://www.googleapis.com/auth/youtube.readonly"],
        requiredFields: ["googleAdsCustomerId", "youtubeChannelId"],
        optionalFields: ["developerAccountId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "google_conversions",
        label: "Google Conversion Tracking & Enhanced Conversions",
        company: "Google",
        apiGroup: "google_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Conversion actions, offline click conversions, and customer match run under the shared Google Ads API and Customer ID.",
        availableRoles: ["Conversion Tracking Operator", "Google Ads Analyst"],
        recommendedPermissions: ["https://www.googleapis.com/auth/adwords"],
        requiredFields: ["googleAdsCustomerId"],
        optionalFields: ["developerAccountId"],
        supportsApiTesterInvite: false,
    },

    // ── OTHER ADVERTISING PLATFORMS ────────────────────────────────────────────
    {
        key: "tiktok_ads",
        label: "TikTok Ads (TikTok Marketing API)",
        company: "TikTok",
        apiGroup: "tiktok_marketing_api",
        kind: "advertising",
        sharedApiNote:
            "Requires a verified TikTok For Business app and Business Center Advertiser ID authorization. Sandbox testing access is separate from live Advertiser Production access.",
        availableRoles: ["Sandbox Advertiser", "Campaign Operator", "Analyst"],
        recommendedPermissions: ["ad_account.read", "campaign.manage", "creative.manage", "reporting.read", "pixel.manage"],
        requiredFields: ["tiktokBusinessCenterId", "adAccountId"],
        optionalFields: ["developerAppId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "linkedin_ads",
        label: "LinkedIn Ads (LinkedIn Advertising API)",
        company: "LinkedIn",
        apiGroup: "linkedin_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Requires LinkedIn Marketing Developer Platform / Advertising API tier approval (separate from organic `w_member_social` Sign In / Share APIs).",
        availableRoles: ["Sandbox Tester", "Campaign Manager", "Account Manager", "Viewer"],
        recommendedPermissions: ["r_ads", "rw_ads", "r_ads_reporting", "rw_organization_admin"],
        requiredFields: ["linkedinAdvertiserAccountId"],
        optionalFields: ["developerAppId", "pageId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "x_ads",
        label: "X Ads (X Ads API)",
        company: "X",
        apiGroup: "x_ads_api",
        kind: "advertising",
        sharedApiNote:
            "X Ads API requires approved developer Ads API tier and whitelisted X Ads Account ID (separate from organic Tweet OAuth).",
        availableRoles: ["Tester", "Ad Manager", "Analyst"],
        recommendedPermissions: ["tweet.read", "tweet.write", "ads.read", "ads.write"],
        requiredFields: ["xAdsAccountId"],
        optionalFields: ["developerAppId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "pinterest_ads",
        label: "Pinterest Ads (Pinterest API v5)",
        company: "Pinterest",
        apiGroup: "pinterest_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Requires Pinterest Business Account and Trial/Standard Ads API access for `ads:read` & `ads:write`.",
        availableRoles: ["Trial App Tester", "Campaign Operator", "Analyst"],
        recommendedPermissions: ["ads:read", "ads:write", "boards:read", "pins:read", "pins:write"],
        requiredFields: ["adAccountId"],
        optionalFields: ["developerAppId", "businessManagerId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "snapchat_ads",
        label: "Snapchat Ads (Snapchat Marketing API)",
        company: "Snapchat",
        apiGroup: "snapchat_marketing_api",
        kind: "advertising",
        sharedApiNote:
            "Uses Snapchat Business Organization & Marketing API (`snapchat-marketing-api` scope).",
        availableRoles: ["Organization Tester", "Ad Account Admin", "Member"],
        recommendedPermissions: ["snapchat-marketing-api"],
        requiredFields: ["businessManagerId", "adAccountId"],
        optionalFields: ["developerAppId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "microsoft_ads",
        label: "Microsoft Advertising (Bing / Audience Ads)",
        company: "Microsoft",
        apiGroup: "microsoft_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Requires Microsoft Advertising Developer Token and Customer/Account ID authorization via Microsoft Identity (`msads.manage`).",
        availableRoles: ["Sandbox Tester", "Advertiser Campaign Manager"],
        recommendedPermissions: ["https://ads.microsoft.com/msads.manage"],
        requiredFields: ["adAccountId", "developerAccountId"],
        optionalFields: ["developerAppId", "businessManagerId"],
        supportsApiTesterInvite: false,
    },
    {
        key: "reddit_ads",
        label: "Reddit Ads (Reddit Ads API v2/v3)",
        company: "Reddit",
        apiGroup: "reddit_ads_api",
        kind: "advertising",
        sharedApiNote:
            "Requires Reddit Ads API developer enrollment & Business Account authorization (separate from organic `submit` API).",
        availableRoles: ["Tester", "Ad Account Manager", "Analyst"],
        recommendedPermissions: ["adsread", "adsconversions", "read"],
        requiredFields: ["adAccountId"],
        optionalFields: ["developerAppId", "businessManagerId"],
        supportsApiTesterInvite: false,
    },
];

export const PLATFORM_FIELD_DEFINITIONS = Object.freeze({
    developerAccountId: { label: "Developer Account ID", placeholder: "e.g. dev-account-12345" },
    developerAppId: { label: "Developer Application ID", placeholder: "e.g. 3981389078834483" },
    businessManagerId: { label: "Business Manager / Org ID", placeholder: "e.g. 102938475610" },
    businessPortfolioId: { label: "Business Portfolio ID", placeholder: "e.g. portfolio-987654" },
    adAccountId: { label: "Ad Account ID", placeholder: "e.g. act_1234567890" },
    pageId: { label: "Page / Organization ID", placeholder: "e.g. 112233445566" },
    youtubeChannelId: { label: "YouTube Channel ID", placeholder: "e.g. UCxxxxxxxxxxxxxxxxxxxxxx" },
    googleAdsCustomerId: { label: "Google Ads Customer ID", placeholder: "e.g. 123-456-7890" },
    tiktokBusinessCenterId: { label: "TikTok Business Center ID", placeholder: "e.g. 7123456789012345" },
    linkedinAdvertiserAccountId: { label: "LinkedIn Advertiser Account ID", placeholder: "e.g. 509123456" },
    xAdsAccountId: { label: "X Ads Account ID", placeholder: "e.g. 18ce55a1b2c" },
});

const SECRET_FIELD_REGEX = /(password|passcode|otp|pin|recovery|secret|private.?key|access.?token|refresh.?token|auth.?token|api.?secret)/i;

/**
 * Prevents secret leakage by rejecting any sensitive credential keys in request payloads.
 */
export function findForbiddenSecretField(obj, prefix = "") {
    if (!obj || typeof obj !== "object") return null;
    if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length; i++) {
            const found = findForbiddenSecretField(obj[i], `${prefix}[${i}]`);
            if (found) return found;
        }
        return null;
    }
    for (const [k, v] of Object.entries(obj)) {
        if (SECRET_FIELD_REGEX.test(k) && v !== undefined && v !== null && String(v).trim() !== "") {
            return prefix ? `${prefix}.${k}` : k;
        }
        if (v && typeof v === "object") {
            const nested = findForbiddenSecretField(v, prefix ? `${prefix}.${k}` : k);
            if (nested) return nested;
        }
    }
    return null;
}

export function getPlatformAccessDirectory(query = "") {
    const coreKeys = new Set(CORE_DIRECTORY_PLATFORMS.map((p) => p.key));
    const registryExtras = getAllPlatformCapabilities()
        .filter((p) => !coreKeys.has(p.platform))
        .map((p) => ({
            key: p.platform,
            label: `${p.label} (Social / Publishing)`,
            company: p.label,
            apiGroup: `${p.platform}_api`,
            kind: "social",
            sharedApiNote: p.approvalNote || `Official ${p.label} publishing/community integration.`,
            availableRoles: ["Tester", "Workspace Publisher"],
            recommendedPermissions: p.envVars || [],
            requiredFields: [],
            optionalFields: ["developerAppId", "pageId"],
            supportsApiTesterInvite: false,
        }));

    const all = [...CORE_DIRECTORY_PLATFORMS, ...registryExtras];
    const q = String(query || "").trim().toLowerCase();
    if (!q) return all;
    return all.filter(
        (p) =>
            p.key.toLowerCase().includes(q) ||
            p.label.toLowerCase().includes(q) ||
            p.company.toLowerCase().includes(q) ||
            p.apiGroup.toLowerCase().includes(q)
    );
}

export function findPlatformDirectoryEntry(platformKey) {
    const norm = String(platformKey || "").toLowerCase().trim();
    return getPlatformAccessDirectory().find((p) => p.key === norm) || null;
}
