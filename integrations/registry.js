import { youtubeAdapter } from "./youtube.adapter.js";
import { tiktokAdapter } from "./tiktok.adapter.js";
import { threadsAdapter } from "./threads.adapter.js";
import { EXTENDED_ADAPTER_MAP, EXTENDED_ADAPTER_SPECS } from "./extended.adapters.js";
import { getCorePlatformRegistry, SUPPORTED_CORE_PLATFORM_IDS } from "../config/pricing.config.js";

export { getCorePlatformRegistry, SUPPORTED_CORE_PLATFORM_IDS };

const CAPABILITIES = {
    facebook: {
        platform: "facebook",
        label: "Facebook",
        category: "core",
        authType: "oauth2",
        statusCategory: "live_tested",
        oauth: true,
        refreshToken: false,
        text: true,
        image: true,
        video: true,
        shorts: false,
        carousel: false,
        scheduling: false,
        analytics: true,
        isConfigured: () => Boolean(process.env.FACEBOOK_APP_ID && process.env.FACEBOOK_APP_SECRET),
    },
    instagram: {
        platform: "instagram",
        label: "Instagram",
        category: "core",
        authType: "oauth2",
        statusCategory: "live_tested",
        oauth: true,
        refreshToken: true,
        text: false,
        image: true,
        video: true,
        shorts: true,
        carousel: true,
        scheduling: false,
        analytics: true,
        isConfigured: () => Boolean(process.env.INSTAGRAM_APP_ID && process.env.INSTAGRAM_APP_SECRET),
    },
    linkedin: {
        platform: "linkedin",
        label: "LinkedIn",
        category: "core",
        authType: "oauth2",
        statusCategory: "live_tested",
        oauth: true,
        refreshToken: true,
        text: true,
        image: true,
        video: true,
        shorts: false,
        carousel: false,
        scheduling: false,
        analytics: true,
        isConfigured: () => Boolean(process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET),
    },
    x: {
        platform: "x",
        label: "X / Twitter",
        category: "core",
        authType: "oauth2",
        statusCategory: "awaiting_credentials",
        oauth: true,
        refreshToken: true,
        text: true,
        image: true,
        video: false,
        shorts: false,
        carousel: false,
        scheduling: false,
        analytics: true,
        isConfigured: () => Boolean(process.env.X_CLIENT_ID && process.env.X_CLIENT_SECRET),
    },
    youtube: {
        ...youtubeAdapter.capabilities,
        platform: "youtube",
        label: "YouTube",
        category: "core",
        authType: "oauth2",
        statusCategory: "live_tested",
        isConfigured: () => youtubeAdapter.isConfigured(),
    },
    tiktok: {
        ...tiktokAdapter.capabilities,
        platform: "tiktok",
        label: "TikTok",
        category: "core",
        authType: "oauth2",
        statusCategory: "live_tested",
        isConfigured: () => tiktokAdapter.isConfigured(),
    },
    threads: {
        ...threadsAdapter.capabilities,
        platform: "threads",
        label: "Threads",
        category: "core",
        authType: "oauth2",
        statusCategory: "awaiting_credentials",
        isConfigured: () => threadsAdapter.isConfigured(),
    },
};

for (const ext of EXTENDED_ADAPTER_SPECS) {
    CAPABILITIES[ext.platform] = {
        ...ext.capabilities,
        platform: ext.platform,
        label: ext.label,
        category: ext.category,
        authType: ext.authType,
        envVars: ext.envVars,
        credentialFields: ext.credentialFields,
        approvalNote: ext.approvalNote,
        statusCategory: ext.getStatusCategory(),
        isConfigured: () => ext.isConfigured(),
    };
}

export const ADAPTERS = {
    ...EXTENDED_ADAPTER_MAP,
    youtube: youtubeAdapter,
    tiktok: tiktokAdapter,
    threads: threadsAdapter,
};

export const getAdapter = (platform) => ADAPTERS[String(platform || "").toLowerCase()] || null;

export const getAllPlatformCapabilities = () =>
    Object.values(CAPABILITIES).map((c) => ({
        platform: c.platform,
        label: c.label,
        category: c.category || "social",
        authType: c.authType || "oauth2",
        configured: c.isConfigured(),
        statusCategory: c.statusCategory || (c.isConfigured() ? "ready" : "awaiting_credentials"),
        envVars: c.envVars || [],
        credentialFields: c.credentialFields || [],
        approvalNote: c.approvalNote || null,
        capabilities: {
            oauth: c.oauth,
            refreshToken: c.refreshToken,
            text: c.text,
            image: c.image,
            video: c.video,
            shorts: c.shorts,
            carousel: c.carousel,
            scheduling: c.scheduling,
            analytics: c.analytics,
        },
    }));
