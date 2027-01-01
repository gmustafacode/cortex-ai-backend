/**
 * Canonical Universal Platform Catalog: labels, URLs, character/media limits,
 * capability matrix, Composer field schemas, and canonical payload builder
 * covering ALL 32+ platforms (7 Direct Core + 25 Extended Adapters).
 */

export const CORE_COMPOSER_PLATFORMS = ["facebook", "instagram", "youtube", "tiktok", "linkedin"];

const EXTENDED_PLATFORM_CATALOG = {
    x: {
        id: "x",
        label: "X (Twitter)",
        category: "core",
        maxTextChars: 280,
        maxHashtags: 8,
        maxMediaBytes: 5 * 1024 * 1024,
        maxImageBytes: 5 * 1024 * 1024,
        formats: ["text", "image"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "image/gif"],
        aspectRatios: { feed: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, mentions: true },
        seoNotes: "Concise 280-char hook with 1-2 targeted hashtags and optional link (note: URLs consume 23 chars on X).",
    },
    threads: {
        id: "threads",
        label: "Threads",
        category: "core",
        maxTextChars: 500,
        maxHashtags: 10,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 8 * 1024 * 1024,
        formats: ["text", "image", "video"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"],
        aspectRatios: { feed: "1:1 / 4:5 / 9:16" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, mentions: true },
        seoNotes: "Conversational 500-char limit with a topic tag and discussion prompt.",
    },
    reddit: {
        id: "reddit",
        label: "Reddit",
        category: "community",
        maxTitleChars: 300,
        maxTextChars: 40000,
        maxHashtags: 0,
        maxMediaBytes: 50 * 1024 * 1024,
        formats: ["text", "article", "image", "video"],
        requiresMedia: false,
        targetIdLabel: "Subreddit (without r/)",
        targetIdPlaceholder: "e.g. SaaS, entrepreneur, webdev",
        targetIdRequired: true,
        acceptedMimes: ["image/jpeg", "image/png", "image/gif", "video/mp4"],
        aspectRatios: { feed: "16:9 / 4:3" },
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true, targetId: true },
        seoNotes: "Title (<= 300 chars) + Subreddit-native discussion text. Hashtags are suppressed on Reddit.",
    },
    pinterest: {
        id: "pinterest",
        label: "Pinterest",
        category: "visual",
        maxTitleChars: 100,
        maxTextChars: 800,
        maxHashtags: 10,
        maxMediaBytes: 32 * 1024 * 1024,
        maxImageBytes: 20 * 1024 * 1024,
        formats: ["image", "video"],
        requiresMedia: true,
        targetIdLabel: "Board ID",
        targetIdPlaceholder: "Pinterest Board ID (required by API v5)",
        targetIdRequired: true,
        acceptedMimes: ["image/jpeg", "image/png", "video/mp4"],
        aspectRatios: { pin: "2:3 (1000x1500)" },
        supports: { title: true, description: true, thumbnail: false, hashtags: true, links: true, targetId: true },
        seoNotes: "Keyword-rich Pin Title (<= 100 chars) + Searchable Pin Description (<= 800 chars) + vertical 2:3 image.",
    },
    bluesky: {
        id: "bluesky",
        label: "Bluesky",
        category: "microblog",
        maxTextChars: 300,
        maxHashtags: 8,
        maxMediaBytes: 50 * 1024 * 1024,
        maxImageBytes: 1024 * 1024,
        formats: ["text", "image", "video"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "video/mp4"],
        aspectRatios: { feed: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, altText: true },
        seoNotes: "Strict 300-grapheme limit with crisp takeaways and clean inline links/tags.",
    },
    mastodon: {
        id: "mastodon",
        label: "Mastodon",
        category: "microblog",
        maxTextChars: 500,
        maxHashtags: 10,
        maxMediaBytes: 40 * 1024 * 1024,
        maxImageBytes: 16 * 1024 * 1024,
        formats: ["text", "image", "video"],
        requiresMedia: false,
        targetIdLabel: "Visibility / Content Warning",
        targetIdPlaceholder: "Optional content warning (leave blank for public)",
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "video/mp4"],
        aspectRatios: { feed: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, altText: true, privacy: true },
        seoNotes: "500-char federated post where CamelCase #Hashtags power discoverability across instances.",
    },
    discord: {
        id: "discord",
        label: "Discord",
        category: "community",
        maxTextChars: 2000,
        maxHashtags: 0,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["text", "image", "article"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/gif", "image/webp"],
        aspectRatios: { embed: "16:9" },
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true },
        seoNotes: "Community announcement markdown (<= 2000 chars) optimized for channel readability.",
    },
    slack: {
        id: "slack",
        label: "Slack",
        category: "community",
        maxTextChars: 4000,
        maxHashtags: 0,
        maxMediaBytes: 50 * 1024 * 1024,
        formats: ["text", "image", "article"],
        requiresMedia: false,
        targetIdLabel: "Channel ID",
        targetIdPlaceholder: "e.g. C012AB34CD",
        targetIdRequired: true,
        acceptedMimes: ["image/jpeg", "image/png", "image/gif"],
        aspectRatios: { embed: "16:9" },
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true, targetId: true },
        seoNotes: "Concise workspace Slack mrkdwn update with optional announcement header and URL.",
    },
    telegram: {
        id: "telegram",
        label: "Telegram",
        category: "messaging",
        maxTextChars: 4096,
        maxHashtags: 10,
        maxMediaBytes: 50 * 1024 * 1024,
        maxImageBytes: 10 * 1024 * 1024,
        formats: ["text", "image", "video", "document"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "video/mp4", "application/pdf"],
        aspectRatios: { photo: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, documents: true },
        seoNotes: "4096-char text limit (1024-char caption when paired with image/video/PDF).",
    },
    twitch: {
        id: "twitch",
        label: "Twitch",
        category: "streaming",
        maxTextChars: 500,
        maxHashtags: 0,
        maxMediaBytes: 0,
        formats: ["text"],
        requiresMedia: false,
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: false, description: false, thumbnail: false, hashtags: false, links: false },
        seoNotes: "Twitch Helix chat announcement (<= 500 chars) broadcast inside connected streamer channel.",
    },
    kick: {
        id: "kick",
        label: "Kick",
        category: "streaming",
        maxTextChars: 500,
        maxHashtags: 0,
        maxMediaBytes: 0,
        formats: ["text"],
        requiresMedia: false,
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: false, description: false, thumbnail: false, hashtags: false, links: false },
        seoNotes: "Kick Official API v1 channel chat message (<= 500 chars).",
    },
    wordpress: {
        id: "wordpress",
        label: "WordPress",
        category: "publishing",
        maxTitleChars: 200,
        maxTextChars: 100000,
        maxHashtags: 0,
        maxTagCount: 15,
        maxMediaBytes: 50 * 1024 * 1024,
        formats: ["article", "text", "image"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp"],
        aspectRatios: { featured: "16:9" },
        supports: { title: true, description: true, thumbnail: true, hashtags: false, tags: true, links: true, markdown: true, privacy: true },
        seoNotes: "Full SEO article: search-optimized H1 Title, structured HTML/Markdown headings, and topic tags.",
    },
    medium: {
        id: "medium",
        label: "Medium",
        category: "publishing",
        maxTitleChars: 150,
        maxTextChars: 100000,
        maxHashtags: 0,
        maxTagCount: 5,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["article", "text"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png"],
        aspectRatios: { cover: "16:9" },
        supports: { title: true, description: true, thumbnail: false, hashtags: false, tags: true, links: true, markdown: true },
        seoNotes: "Long-form Markdown article with compelling headline and up to 5 Medium topic tags.",
    },
    devto: {
        id: "devto",
        label: "Dev.to",
        category: "publishing",
        maxTitleChars: 150,
        maxTextChars: 100000,
        maxHashtags: 0,
        maxTagCount: 4,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["article", "text", "image"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp"],
        aspectRatios: { cover: "1000:420" },
        supports: { title: true, description: true, thumbnail: true, hashtags: false, tags: true, links: true, markdown: true },
        seoNotes: "Technical/developer Markdown post with up to 4 lowercase alphanumeric tags and canonical URL support.",
    },
    hashnode: {
        id: "hashnode",
        label: "Hashnode",
        category: "publishing",
        maxTitleChars: 150,
        maxTextChars: 100000,
        maxHashtags: 0,
        maxTagCount: 5,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["article", "text", "image"],
        requiresMedia: false,
        targetIdLabel: "Publication ID",
        targetIdPlaceholder: "Hashnode Publication ID (auto-filled on connect or override)",
        targetIdRequired: false,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp"],
        aspectRatios: { cover: "16:9" },
        supports: { title: true, description: true, thumbnail: true, hashtags: false, tags: true, links: true, markdown: true, targetId: true },
        seoNotes: "Developer blog article in Markdown with SEO headline, cover image, and publication slug.",
    },
    dribbble: {
        id: "dribbble",
        label: "Dribbble",
        category: "visual",
        maxTitleChars: 100,
        maxTextChars: 4000,
        maxHashtags: 0,
        maxTagCount: 12,
        maxMediaBytes: 10 * 1024 * 1024,
        formats: ["image"],
        requiresMedia: true,
        acceptedMimes: ["image/jpeg", "image/png", "image/gif"],
        aspectRatios: { shot: "4:3 (1600x1200)" },
        supports: { title: true, description: true, thumbnail: false, hashtags: false, tags: true, links: false },
        seoNotes: "Design showcase shot with crisp 4:3 asset, shot title, design notes, and style tags.",
    },
    gmb: {
        id: "gmb",
        label: "Google Business Profile",
        category: "business",
        maxTextChars: 1500,
        maxHashtags: 5,
        maxMediaBytes: 5 * 1024 * 1024,
        formats: ["text", "image", "article"],
        requiresMedia: false,
        targetIdLabel: "Location Resource Name",
        targetIdPlaceholder: "accounts/{id}/locations/{locationId}",
        acceptedMimes: ["image/jpeg", "image/png"],
        aspectRatios: { post: "4:3 (720x540)" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, targetId: true },
        seoNotes: "Local SEO update (<= 1500 chars) with geographic/service keywords and CTA link.",
    },
    vk: {
        id: "vk",
        label: "VK",
        category: "social",
        maxTextChars: 15895,
        maxHashtags: 10,
        maxMediaBytes: 50 * 1024 * 1024,
        formats: ["text", "image", "article"],
        requiresMedia: false,
        targetIdLabel: "Owner / Group ID (Optional)",
        targetIdPlaceholder: "Leave blank for personal wall or negative Group ID",
        acceptedMimes: ["image/jpeg", "image/png", "image/gif"],
        aspectRatios: { feed: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, targetId: true },
        seoNotes: "Community wall update with clear headline, body copy, and attachment URL.",
    },
    lemmy: {
        id: "lemmy",
        label: "Lemmy",
        category: "community",
        maxTitleChars: 200,
        maxTextChars: 50000,
        maxHashtags: 0,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["text", "article"],
        requiresMedia: false,
        targetIdLabel: "Community ID or Name",
        targetIdPlaceholder: "e.g. 123 or technology@lemmy.world",
        targetIdRequired: true,
        acceptedMimes: ["image/jpeg", "image/png"],
        aspectRatios: {},
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true, markdown: true, targetId: true },
        seoNotes: "Fediverse link/text thread with descriptive title and Markdown discussion body.",
    },
    nostr: {
        id: "nostr",
        label: "Nostr",
        category: "decentralized",
        maxTextChars: 65000,
        maxHashtags: 10,
        maxMediaBytes: 0,
        formats: ["text"],
        requiresMedia: false,
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true },
        seoNotes: "Decentralized NIP-01 note with topic hashtags (requires external signer / relay bridge).",
    },
    farcaster: {
        id: "farcaster",
        label: "Farcaster / Warpcast",
        category: "decentralized",
        maxTextChars: 320,
        maxHashtags: 5,
        maxMediaBytes: 10 * 1024 * 1024,
        formats: ["text", "image", "article"],
        requiresMedia: false,
        targetIdLabel: "Channel ID (Optional)",
        targetIdPlaceholder: "e.g. founders, ai, dev",
        acceptedMimes: ["image/jpeg", "image/png", "image/gif"],
        aspectRatios: { feed: "16:9 / 1:1" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, targetId: true },
        seoNotes: "Crisp 320-byte cast with clear thesis, optional frame/link embed, and channel fit.",
    },
    tumblr: {
        id: "tumblr",
        label: "Tumblr",
        category: "publishing",
        maxTitleChars: 200,
        maxTextChars: 50000,
        maxHashtags: 0,
        maxTagCount: 30,
        maxMediaBytes: 100 * 1024 * 1024,
        formats: ["text", "image", "video", "article"],
        requiresMedia: false,
        targetIdLabel: "Blog Hostname",
        targetIdPlaceholder: "e.g. myblog.tumblr.com",
        acceptedMimes: ["image/jpeg", "image/png", "image/gif", "video/mp4"],
        aspectRatios: { feed: "1:1 / 16:9" },
        supports: { title: true, description: true, thumbnail: false, hashtags: false, tags: true, links: true, targetId: true },
        seoNotes: "Tumblr uses dedicated post Tags (up to 30) rather than inline body hashtags for search indexing.",
    },
    whop: {
        id: "whop",
        label: "Whop",
        category: "community",
        maxTextChars: 4000,
        maxHashtags: 0,
        maxMediaBytes: 0,
        formats: ["text"],
        requiresMedia: false,
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true },
        seoNotes: "Whop OAuth identity supported; feed posting awaits official public community write endpoints.",
    },
    skool: {
        id: "skool",
        label: "Skool",
        category: "community",
        maxTitleChars: 150,
        maxTextChars: 10000,
        maxHashtags: 0,
        maxMediaBytes: 0,
        formats: ["text"],
        requiresMedia: false,
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true },
        seoNotes: "Skool does not currently expose a public OAuth/publishing API; copy can be drafted and copied manually.",
    },
    listmonk: {
        id: "listmonk",
        label: "Listmonk",
        category: "newsletter",
        maxTitleChars: 200,
        maxTextChars: 100000,
        maxHashtags: 0,
        maxTagCount: 10,
        maxMediaBytes: 0,
        formats: ["article", "text"],
        requiresMedia: false,
        targetIdLabel: "Subscriber List ID",
        targetIdPlaceholder: "e.g. 1",
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: true, description: true, thumbnail: false, hashtags: false, tags: true, links: true, markdown: true, targetId: true },
        seoNotes: "Newsletter campaign with high-clarity Email Subject (Title), preheader, and scannable Markdown body.",
    },
    mewe: {
        id: "mewe",
        label: "MeWe",
        category: "social",
        maxTextChars: 63206,
        maxHashtags: 10,
        maxMediaBytes: 25 * 1024 * 1024,
        formats: ["text", "image"],
        requiresMedia: false,
        acceptedMimes: ["image/jpeg", "image/png"],
        aspectRatios: {},
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true },
        seoNotes: "Awaiting MeWe official partner API credentials and endpoint verification.",
    },
    moltbook: {
        id: "moltbook",
        label: "Moltbook",
        category: "community",
        maxTitleChars: 200,
        maxTextChars: 10000,
        maxHashtags: 0,
        maxMediaBytes: 0,
        formats: ["text", "article"],
        requiresMedia: false,
        targetIdLabel: "Submolt",
        targetIdPlaceholder: "e.g. general",
        acceptedMimes: [],
        aspectRatios: {},
        supports: { title: true, description: false, thumbnail: false, hashtags: false, links: true, targetId: true },
        seoNotes: "Submolt thread with clear descriptive title and technical/community body.",
    },
};

export const PLATFORM_CATALOG = {
    facebook: {
        id: "facebook",
        label: "Facebook",
        category: "core",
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
        category: "core",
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
        category: "core",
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
        category: "core",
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
        category: "core",
        maxTextChars: 3000,
        maxTitleChars: 200,
        maxHashtags: 15,
        maxMediaBytes: 200 * 1024 * 1024,
        maxImageBytes: 10 * 1024 * 1024,
        maxDocumentBytes: 100 * 1024 * 1024,
        formats: ["text", "image", "video", "document", "article"],
        requiresMedia: false,
    },
    ...EXTENDED_PLATFORM_CATALOG,
};

export const UNIVERSAL_PLATFORM_IDS = Object.keys(PLATFORM_CATALOG);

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
    if (clean === "warpcast") return "farcaster";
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
    if (/^https?:\/\//i.test(id)) return id;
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
        case "pinterest":
            return `https://www.pinterest.com/pin/${encodeURIComponent(id)}/`;
        case "reddit":
            return id.startsWith("t3_")
                ? `https://www.reddit.com/${encodeURIComponent(id.slice(3))}`
                : `https://www.reddit.com/comments/${encodeURIComponent(id)}`;
        default:
            return null;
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
        if (mediaUrls.length === 0 && !payload.hasUploadedVideo && !payload.preUploadedVideoId) {
            errors.push("YouTube requires a video file or video URL.");
        }
        if (!title.trim() && !text.trim()) {
            errors.push("YouTube requires a video title.");
        }
    } else if (id === "instagram") {
        if (mediaUrls.length === 0) {
            errors.push("Instagram requires at least one image or video.");
        }
        if (postType === "carousel" && (mediaUrls.length < 2 || mediaUrls.length > 10)) {
            errors.push("Instagram Carousel requires between 2 and 10 media items.");
        }
    } else if (id === "tiktok") {
        if (mediaUrls.length === 0 && !payload.hasUploadedVideo) {
            errors.push("TikTok requires a video or image.");
        }
    } else if (id === "pinterest") {
        if (mediaUrls.length === 0) {
            errors.push("Pinterest requires an image or video Pin URL.");
        }
        if (!payload.targetId && !payload.boardId && !payload.metadata?.boardId) {
            errors.push("Pinterest requires a Board ID.");
        }
    } else if (id === "dribbble") {
        if (mediaUrls.length === 0) {
            errors.push("Dribbble requires an image asset.");
        }
        if (!title.trim()) {
            errors.push("Dribbble requires a shot title.");
        }
    } else if (id === "reddit") {
        if (!title.trim()) {
            errors.push("Reddit requires a post title (max 300 chars).");
        }
        if (!payload.targetId && !payload.subreddit && !payload.metadata?.subreddit) {
            errors.push("Reddit requires a target subreddit (without r/).");
        }
    } else if (["wordpress", "medium", "devto", "hashnode", "listmonk"].includes(id)) {
        if (!title.trim()) {
            errors.push(`${spec.label} requires a headline / subject.`);
        }
        if (!text.trim()) {
            errors.push(`${spec.label} requires article or campaign body content.`);
        }
    } else if (id === "linkedin" && postType === "document" && mediaUrls.length === 0) {
        errors.push("LinkedIn Document post requires a PDF/document upload or URL.");
    } else if (spec.requiresMedia && mediaUrls.length === 0) {
        errors.push(`${spec.label} requires media.`);
    } else if (spec.maxTextChars && !spec.requiresMedia && !text.trim() && mediaUrls.length === 0 && !payload.linkUrl) {
        errors.push(`${spec.label} post requires text, media, or a link.`);
    }

    return { valid: errors.length === 0, errors };
}

/**
 * Authoritative Capability Matrix & Canonical Payload Builder for Composer + Workers.
 * Covers all 32+ platforms dynamically from a single source of truth.
 */
const CORE_CAPABILITY_ENTRIES = {
    facebook: {
        id: "facebook",
        label: "Facebook",
        formats: ["text", "image", "video", "reel", "article"],
        maxTextChars: 63206,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 10 * 1024 * 1024,
        maxVideoDurationSec: 14400,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "image/gif", "video/mp4", "video/quicktime"],
        aspectRatios: { feed: "16:9 / 1:1 / 4:5", reel: "9:16" },
        supports: { title: false, description: false, thumbnail: false, hashtags: true, links: true, mentions: false, pageSelect: true },
    },
    instagram: {
        id: "instagram",
        label: "Instagram",
        formats: ["image", "video", "reel", "carousel"],
        maxTextChars: 2200,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 8 * 1024 * 1024,
        maxVideoDurationSec: 900,
        acceptedMimes: ["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime"],
        aspectRatios: { image: "1:1 / 4:5 / 1.91:1", reel: "9:16" },
        supports: { title: false, description: false, thumbnail: true, hashtags: true, links: false, mentions: true, altText: true },
    },
    youtube: {
        id: "youtube",
        label: "YouTube",
        formats: ["video", "short"],
        maxTitleChars: 100,
        maxTextChars: 5000,
        maxTagCount: 30,
        maxMediaBytes: 2 * 1024 * 1024 * 1024,
        maxThumbnailBytes: 2 * 1024 * 1024,
        acceptedMimes: ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/x-msvideo"],
        aspectRatios: { video: "16:9", short: "9:16" },
        supports: { title: true, description: true, thumbnail: true, hashtags: true, tags: true, category: true, playlist: true, privacy: true, madeForKids: true },
    },
    tiktok: {
        id: "tiktok",
        label: "TikTok",
        formats: ["video", "image"],
        maxTitleChars: 90,
        maxTextChars: 2200,
        maxHashtags: 30,
        maxMediaBytes: 1024 * 1024 * 1024,
        maxImageBytes: 20 * 1024 * 1024,
        maxVideoDurationSec: 600,
        acceptedMimes: ["video/mp4", "video/quicktime", "video/webm", "image/jpeg", "image/png", "image/webp"],
        aspectRatios: { video: "9:16" },
        supports: { title: false, description: false, thumbnail: true, hashtags: true, privacy: true, commentToggle: true, duetToggle: true, stitchToggle: true },
    },
    linkedin: {
        id: "linkedin",
        label: "LinkedIn",
        formats: ["text", "image", "video", "document", "article"],
        maxTextChars: 3000,
        maxTitleChars: 200,
        maxHashtags: 15,
        maxMediaBytes: 200 * 1024 * 1024,
        maxImageBytes: 10 * 1024 * 1024,
        maxDocumentBytes: 100 * 1024 * 1024,
        acceptedMimes: ["image/jpeg", "image/png", "image/gif", "video/mp4", "application/pdf"],
        aspectRatios: { feed: "1.91:1 / 1:1 / 4:5" },
        supports: { title: true, description: true, thumbnail: false, hashtags: true, links: true, orgSelect: true, documents: true },
    },
};

export const PLATFORM_CAPABILITY_MATRIX = Object.freeze({
    ...EXTENDED_PLATFORM_CATALOG,
    ...CORE_CAPABILITY_ENTRIES,
});

export function getComposerSchemaForPlatform(platform) {
    const id = normalizePlatformId(platform);
    return PLATFORM_CAPABILITY_MATRIX[id] || PLATFORM_CATALOG[id] || null;
}

export function validateFormatCompatibility(platform, requestedFormat) {
    const id = normalizePlatformId(platform);
    const matrix = PLATFORM_CAPABILITY_MATRIX[id];
    const fmt = String(requestedFormat || "text").toLowerCase();
    if (!matrix || !Array.isArray(matrix.formats)) return { supported: true, allowedFormats: [] };
    if (matrix.formats.includes(fmt)) return { supported: true, allowedFormats: matrix.formats };
    return {
        supported: false,
        allowedFormats: matrix.formats,
        reason: `${matrix.label} does not support "${fmt}" format via its official API. Supported formats: ${matrix.formats.join(", ")}.`,
    };
}

export function buildCanonicalPayload(platform, payload = {}) {
    const id = normalizePlatformId(platform);
    const postType = String(payload.postType || payload.format || (id === "youtube" ? "video" : "text")).toLowerCase();
    return {
        platform: id,
        postType: postType.toUpperCase(),
        isShort: Boolean(payload.isShort || (id === "youtube" && (postType === "short" || postType === "shorts"))),
        contentText: String(payload.contentText ?? payload.text ?? payload.caption ?? payload.description ?? "").trim(),
        title: payload.title ? String(payload.title).trim() : null,
        description: id === "youtube" ? String(payload.description ?? payload.contentText ?? "").trim() : (payload.description ? String(payload.description).trim() : null),
        tags: Array.isArray(payload.tags) ? payload.tags.map((t) => String(t).trim()).filter(Boolean) : [],
        linkUrl: payload.linkUrl ? String(payload.linkUrl).trim() : null,
        targetId: payload.targetId ? String(payload.targetId).trim() : null,
        targetType: payload.targetType || "FEED",
        socialAccountId: payload.socialAccountId || null,
        mediaUrls: Array.isArray(payload.mediaUrls) ? payload.mediaUrls.filter(Boolean) : (payload.mediaUrl ? [payload.mediaUrl] : []),
        coverUrl: payload.coverUrl || null,
        coverTimestampMs: Number(payload.coverTimestampMs || 0) || 0,
        privacyStatus: payload.privacyStatus || (id === "tiktok" ? "PUBLIC_TO_EVERYONE" : "public"),
        categoryId: id === "youtube" ? String(payload.categoryId || "22") : null,
        playlistId: id === "youtube" && payload.playlistId ? String(payload.playlistId) : null,
        selfDeclaredMadeForKids: Boolean(payload.selfDeclaredMadeForKids),
        shareToFeed: payload.shareToFeed !== false,
        disableComment: Boolean(payload.disableComment),
        disableDuet: Boolean(payload.disableDuet),
        disableStitch: Boolean(payload.disableStitch),
        variantSource: payload.variantSource || "manual",
        approvedAt: new Date().toISOString(),
    };
}
