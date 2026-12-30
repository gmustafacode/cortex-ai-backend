/**
 * Canonical platform catalog: labels, URLs, character/media limits, and validation.
 * Eliminates hardcoded "LinkedIn" fallbacks across queue, history, workers, and APIs.
 */

export const CORE_COMPOSER_PLATFORMS = ["facebook", "instagram", "youtube", "tiktok", "linkedin"];

export const PLATFORM_CATALOG = {
    facebook: {
        id: "facebook",
        label: "Facebook",
        maxTextChars: 63206,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024, // 1 GB API soft cap in Cortex UI
        maxImageBytes: 10 * 1024 * 1024,
        formats: ["text", "image", "video", "reel", "article"],
        requiresMedia: false,
    },
    instagram: {
        id: "instagram",
        label: "Instagram",
        maxTextChars: 2200,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 8 * 1024 * 1024,
        formats: ["image", "video", "reel", "carousel"],
        requiresMedia: true,
    },
    youtube: {
        id: "youtube",
        label: "YouTube",
        maxTitleChars: 100,
        maxTextChars: 5000, // description
        maxTags: 500, // total char budget enforced softly; max 30 tags
        maxTagCount: 30,
        maxMediaBytes: 2 * 1024 * 1024 * 1024, // 2 GB direct/chunked limit in app
        maxThumbnailBytes: 2 * 1024 * 1024,
        formats: ["video", "short"],
        requiresMedia: true,
        requiresVideo: true,
    },
    tiktok: {
        id: "tiktok",
        label: "TikTok",
        maxTitleChars: 90,
        maxTextChars: 2200,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 20 * 1024 * 1024,
        formats: ["video", "image"],
        requiresMedia: true,
    },
    linkedin: {
        id: "linkedin",
        label: "LinkedIn",
        maxTextChars: 3000,
        maxTitleChars: 200,
        maxHashtags: 15,
        maxMediaBytes: 200 * 1024 * 1024,
        maxImageBytes: 10 * 1024 * 1024,
        maxDocumentBytes: 100 * 1024 * 1024,
        formats: ["text", "image", "video", "document", "article"],
        requiresMedia: false,
    },
    x: {
        id: "x",
        label: "X",
        maxTextChars: 280,
        maxHashtags: 10,
        maxImageBytes: 5 * 1024 * 1024,
        formats: ["text", "image"],
        requiresMedia: false,
    },
    threads: {
        id: "threads",
        label: "Threads",
        maxTextChars: 500,
        maxHashtags: 10,
        formats: ["text", "image", "video"],
        requiresMedia: false,
    },
};

export const YOUTUBE_CATEGORIES = [
    { id: "1", label: "Film & Animation" },
    { id: "2", label: "Autos & Vehicles" },
    { id: "10", label: "Music" },
    { id: "15", label: "Pets & Animals" },
    { id: "17", label: "Sports" },
    { id: "19", label: "Travel & Events" },
    { id: "20", label: "Gaming" },
    { id: "22", label: "People & Blogs" },
    { id: "23", label: "Comedy" },
    { id: "24", label: "Entertainment" },
    { id: "25", label: "News & Politics" },
    { id: "26", label: "Howto & Style" },
    { id: "27", label: "Education" },
    { id: "28", label: "Science & Technology" },
    { id: "29", label: "Nonprofits & Activism" },
];

export const TIKTOK_PRIVACY_LEVELS = [
    "PUBLIC_TO_EVERYONE",
    "MUTUAL_FOLLOW_FRIENDS",
    "FOLLOWER_OF_CREATOR",
    "SELF_ONLY",
];

export function normalizePlatformId(platform) {
    const clean = String(platform || "").trim().toLowerCase();
    if (clean === "twitter") return "x";
    if (clean === "yt") return "youtube";
    if (clean === "ig") return "instagram";
    if (clean === "fb") return "facebook";
    if (clean === "li") return "linkedin";
    return clean;
}

export function getPlatformLabel(platform) {
    const id = normalizePlatformId(platform);
    if (!id || id === "general") return "Unspecified Platform";
    if (PLATFORM_CATALOG[id]) return PLATFORM_CATALOG[id].label;
    return id.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

export function getFacebookApiVersion() {
    return (process.env.FACEBOOK_API_VERSION || "v22.0").trim();
}

export function buildPlatformPostUrl(platform, externalPostId, { isShort = false, postType = "" } = {}) {
    if (!externalPostId) return null;
    const id = String(externalPostId).trim();
    if (!id) return null;
    const plt = normalizePlatformId(platform);
    const shortFlag = isShort || String(postType).toUpperCase() === "SHORT" || String(postType).toUpperCase() === "SHORTS";

    switch (plt) {
        case "youtube":
            return shortFlag
                ? `https://www.youtube.com/shorts/${encodeURIComponent(id)}`
                : `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`;
        case "facebook":
            return `https://www.facebook.com/${encodeURIComponent(id)}`;
        case "linkedin":
            return `https://www.linkedin.com/feed/update/${id}`;
        case "x":
            return `https://x.com/i/web/status/${encodeURIComponent(id)}`;
        case "instagram":
        case "tiktok":
        case "threads":
            // Direct numeric media/publish IDs require username/permalink lookup; return null rather than a broken link.
            return /^https?:\/\//i.test(id) ? id : null;
        default:
            return /^https?:\/\//i.test(id) ? id : null;
    }
}

export function mapTikTokPrivacy(value) {
    const raw = String(value || "").trim();
    if (TIKTOK_PRIVACY_LEVELS.includes(raw.toUpperCase())) return raw.toUpperCase();
    const lower = raw.toLowerCase();
    if (lower === "public") return "PUBLIC_TO_EVERYONE";
    if (lower === "friends" || lower === "mutual") return "MUTUAL_FOLLOW_FRIENDS";
    if (lower === "followers" || lower === "unlisted") return "FOLLOWER_OF_CREATOR";
    return "SELF_ONLY";
}

export function validatePlatformPostPayload(platform, payload = {}) {
    const id = normalizePlatformId(platform);
    const spec = PLATFORM_CATALOG[id];
    const errors = [];

    if (!spec) {
        return { valid: true, errors };
    }

    const postType = String(payload.postType || "text").toLowerCase();
    const text = String(payload.contentText || payload.content || payload.description || "");
    const title = String(payload.title || "");
    const mediaUrls = Array.isArray(payload.mediaUrls) && payload.mediaUrls.length > 0
        ? payload.mediaUrls.filter(Boolean)
        : (payload.mediaUrl ? [payload.mediaUrl] : []);

    if (spec.maxTextChars && text.length > spec.maxTextChars) {
        errors.push(`${spec.label} text exceeds ${spec.maxTextChars.toLocaleString()} characters (${text.length.toLocaleString()}).`);
    }
    if (spec.maxTitleChars && title.length > spec.maxTitleChars) {
        errors.push(`${spec.label} title exceeds ${spec.maxTitleChars} characters (${title.length}).`);
    }
    if (id === "youtube") {
        if (!["video", "short", "shorts"].includes(postType)) {
            errors.push("YouTube requires format Video or Short.");
        }
        if (mediaUrls.length === 0 && !payload.hasUploadedVideo) {
            errors.push("YouTube requires a video file or video URL.");
        }
        if (!title.trim() && !text.trim()) {
            errors.push("YouTube requires a video title.");
        }
    }
    if (id === "instagram") {
        if (mediaUrls.length === 0) {
            errors.push("Instagram requires at least one image or video.");
        }
        if (postType === "carousel" && (mediaUrls.length < 2 || mediaUrls.length > 10)) {
            errors.push("Instagram Carousel requires between 2 and 10 media items.");
        }
    }
    if (id === "tiktok") {
        if (mediaUrls.length === 0 && !payload.hasUploadedVideo) {
            errors.push("TikTok requires a video or image.");
        }
    }
    if (id === "linkedin" && postType === "document" && mediaUrls.length === 0) {
        errors.push("LinkedIn Document post requires a PDF/document upload or URL.");
    }
    if (spec.maxTextChars && !spec.requiresMedia && !text.trim() && mediaUrls.length === 0 && !payload.linkUrl) {
        errors.push(`${spec.label} post requires text, media, or a link.`);
    }

    return { valid: errors.length === 0, errors };
}
