import { youtubeAdapter } from "./youtube.adapter.js";
import { tiktokAdapter } from "./tiktok.adapter.js";
import { threadsAdapter } from "./threads.adapter.js";

const CAPABILITIES = {
    facebook: {
        platform: "facebook",
        label: "Facebook",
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
    youtube: { ...youtubeAdapter.capabilities, platform: "youtube", label: "YouTube", isConfigured: () => youtubeAdapter.isConfigured() },
    tiktok: { ...tiktokAdapter.capabilities, platform: "tiktok", label: "TikTok", isConfigured: () => tiktokAdapter.isConfigured() },
    threads: { ...threadsAdapter.capabilities, platform: "threads", label: "Threads", isConfigured: () => threadsAdapter.isConfigured() },
};

export const ADAPTERS = {
    youtube: youtubeAdapter,
    tiktok: tiktokAdapter,
    threads: threadsAdapter,
};

export const getAdapter = (platform) => ADAPTERS[String(platform || "").toLowerCase()] || null;

export const getAllPlatformCapabilities = () =>
    Object.values(CAPABILITIES).map((c) => ({
        platform: c.platform,
        label: c.label,
        configured: c.isConfigured(),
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
