import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountRefreshToken } from "./adapter.interface.js";

const YOUTUBE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const YOUTUBE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

const cleanEnv = (val) => {
    if (typeof val !== "string") return "";
    return val.trim().replace(/^["']|["']$/g, "");
};

const normalizeRedirectUri = (val) => cleanEnv(val).replace(/\/+$/, "");

export function maskClientId(clientId) {
    const clean = cleanEnv(clientId);
    if (!clean) return "<NOT_SET>";
    const suffix = clean.includes(".apps.googleusercontent.com") ? ".apps.googleusercontent.com" : "";
    const prefix = clean.slice(0, Math.min(12, clean.length));
    return suffix ? `${prefix}****${suffix}` : `${prefix}****`;
}

/**
 * Single authoritative source for YouTube OAuth 2.0 configuration.
 * Intentionally does NOT fall back to GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET
 * so Google Sign-In credentials can never silently hijack YouTube OAuth.
 */
export function getYouTubeOAuthConfig() {
    const clientId = cleanEnv(process.env.YOUTUBE_CLIENT_ID);
    const clientSecret = cleanEnv(process.env.YOUTUBE_CLIENT_SECRET);
    const redirectUri = normalizeRedirectUri(process.env.YOUTUBE_REDIRECT_URI);

    return {
        clientId,
        clientSecret,
        redirectUri,
        source: "YOUTUBE_CLIENT_ID",
        configured: Boolean(clientId && clientSecret && redirectUri),
    };
}

export function getYouTubeOAuthDiagnostics(overrideRedirectUri = null) {
    const cfg = getYouTubeOAuthConfig();
    const effectiveRedirectUri = overrideRedirectUri ? normalizeRedirectUri(overrideRedirectUri) : cfg.redirectUri;
    const issues = [];
    if (!cfg.clientId) issues.push("YOUTUBE_CLIENT_ID is missing");
    if (!cfg.clientSecret) issues.push("YOUTUBE_CLIENT_SECRET is missing");
    if (!effectiveRedirectUri) issues.push("YOUTUBE_REDIRECT_URI is missing");
    if (process.env.NODE_ENV === "production" && effectiveRedirectUri && !/^https:\/\//i.test(effectiveRedirectUri)) {
        issues.push("YOUTUBE_REDIRECT_URI must use https:// in production");
    }

    return {
        environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "development",
        deploymentId: process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 7) || null,
        clientIdSource: cfg.source,
        clientIdPresent: Boolean(cfg.clientId),
        clientIdMasked: maskClientId(cfg.clientId),
        clientSecretConfigured: Boolean(cfg.clientSecret),
        googleClientIdFallbackDisabled: true,
        configuredRedirectUri: cfg.redirectUri || null,
        effectiveRedirectUri: effectiveRedirectUri || null,
        status: issues.length === 0 ? "VALID" : "INVALID",
        issues,
        timestamp: new Date().toISOString(),
    };
}

export const youtubeAdapter = {
    platform: "youtube",
    label: "YouTube",
    capabilities: {
        oauth: true,
        refreshToken: true,
        text: false,
        image: false,
        video: true,
        shorts: true,
        carousel: false,
        scheduling: true, // via status.publishAt for private videos
        analytics: true,
    },

    isConfigured() {
        return getYouTubeOAuthConfig().configured;
    },

    getRedirectUri() {
        return getYouTubeOAuthConfig().redirectUri;
    },

    getDiagnostics(overrideRedirectUri = null) {
        return getYouTubeOAuthDiagnostics(overrideRedirectUri);
    },

    getAuthUrl({ state, redirectUri }) {
        const cfg = getYouTubeOAuthConfig();
        if (!cfg.clientId || !cfg.clientSecret) {
            throw new AdapterError(
                "YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET must be explicitly configured (fallback to GOOGLE_CLIENT_ID is disabled).",
                { code: "NOT_CONFIGURED", status: 503 }
            );
        }
        const effectiveRedirectUri = redirectUri ? normalizeRedirectUri(redirectUri) : cfg.redirectUri;
        if (!effectiveRedirectUri) {
            throw new AdapterError("YOUTUBE_REDIRECT_URI must be explicitly configured.", {
                code: "NOT_CONFIGURED",
                status: 503,
            });
        }

        const params = new URLSearchParams({
            client_id: cfg.clientId,
            redirect_uri: effectiveRedirectUri,
            response_type: "code",
            access_type: "offline",
            prompt: "consent",
            state,
            scope: [
                "https://www.googleapis.com/auth/youtube.upload",
                "https://www.googleapis.com/auth/youtube.readonly",
            ].join(" "),
        });
        return `${YOUTUBE_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        const cfg = getYouTubeOAuthConfig();
        if (!cfg.clientId || !cfg.clientSecret) {
            throw new AdapterError("YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET not configured.", {
                code: "NOT_CONFIGURED",
                status: 503,
            });
        }
        const effectiveRedirectUri = redirectUri ? normalizeRedirectUri(redirectUri) : cfg.redirectUri;
        try {
            const res = await axios.post(
                YOUTUBE_TOKEN_URL,
                new URLSearchParams({
                    code,
                    client_id: cfg.clientId,
                    client_secret: cfg.clientSecret,
                    redirect_uri: effectiveRedirectUri,
                    grant_type: "authorization_code",
                }),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
            );
            return res.data;
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },

    async refreshAccessToken(account) {
        const refreshToken = resolveAccountRefreshToken(account);
        if (!refreshToken) {
            throw new AdapterError("YouTube refresh token missing; reconnect channel.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsAction: true,
            });
        }
        const cfg = getYouTubeOAuthConfig();
        if (!cfg.clientId || !cfg.clientSecret) {
            throw new AdapterError("YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET not configured.", {
                code: "NOT_CONFIGURED",
                status: 503,
            });
        }
        try {
            const res = await axios.post(
                YOUTUBE_TOKEN_URL,
                new URLSearchParams({
                    client_id: cfg.clientId,
                    client_secret: cfg.clientSecret,
                    refresh_token: refreshToken,
                    grant_type: "refresh_token",
                }),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
            );
            return {
                accessToken: res.data.access_token,
                expiresIn: res.data.expires_in || 3600,
            };
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },

    async getProfile(accessToken) {
        try {
            const res = await axios.get(`${YOUTUBE_API_BASE}/channels`, {
                params: { part: "snippet,statistics", mine: true },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            const ch = res.data?.items?.[0];
            if (!ch) {
                throw new AdapterError("No YouTube channel found on this Google account.", {
                    code: "NO_CHANNEL",
                    status: 404,
                    needsAction: true,
                });
            }
            return {
                platformUserId: ch.id,
                name: ch.snippet?.title || "YouTube Channel",
                username: ch.snippet?.customUrl || ch.id,
                profileImage: ch.snippet?.thumbnails?.default?.url || null,
                metadata: {
                    subscriberCount: Number(ch.statistics?.subscriberCount || 0),
                    videoCount: Number(ch.statistics?.videoCount || 0),
                    viewCount: Number(ch.statistics?.viewCount || 0),
                },
            };
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },

    validateMedia(post) {
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        if (!mediaUrl) {
            throw new AdapterError("YouTube requires a video URL to publish.", {
                code: "MEDIA_INVALID",
                status: 400,
                needsAction: true,
            });
        }
        return { mediaUrl };
    },

    async publish({ post, accessToken }) {
        const { mediaUrl } = this.validateMedia(post);
        try {
            const mediaRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 120000 });
            const videoBuffer = Buffer.from(mediaRes.data);
            const contentType = mediaRes.headers["content-type"] || "video/mp4";

            const isShort = String(post.postType || "").toUpperCase() === "SHORT";
            const rawTitle = (post.title || post.contentText || "Cortex AI Video").slice(0, 95);
            const title = isShort && !/#shorts/i.test(rawTitle) ? `${rawTitle} #Shorts`.slice(0, 100) : rawTitle;
            const privacyStatus = ["public", "unlisted", "private"].includes(post.privacyStatus)
                ? post.privacyStatus
                : "private";

            const metadata = {
                snippet: {
                    title,
                    description: (post.description || post.contentText || "").slice(0, 5000),
                    tags: Array.isArray(post.tags) ? post.tags.slice(0, 30) : [],
                    categoryId: "22",
                },
                status: {
                    privacyStatus,
                    selfDeclaredMadeForKids: false,
                },
            };

            if (post.publishAt && privacyStatus === "private") {
                metadata.status.publishAt = new Date(post.publishAt).toISOString();
            }

            const initRes = await axios.post(
                `${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`,
                metadata,
                {
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "Content-Type": "application/json; charset=UTF-8",
                        "X-Upload-Content-Length": String(videoBuffer.length),
                        "X-Upload-Content-Type": contentType,
                    },
                }
            );

            const uploadLocation = initRes.headers.location;
            if (!uploadLocation) {
                throw new AdapterError("YouTube resumable upload URL not returned.", {
                    code: "UPLOAD_INIT_FAILED",
                    retryable: true,
                });
            }

            const uploadRes = await axios.put(uploadLocation, videoBuffer, {
                headers: {
                    "Content-Type": contentType,
                    "Content-Length": String(videoBuffer.length),
                },
                maxBodyLength: Infinity,
                maxContentLength: Infinity,
                timeout: 300000,
            });

            return {
                id: uploadRes.data?.id,
                url: uploadRes.data?.id ? `https://www.youtube.com/watch?v=${uploadRes.data.id}` : null,
                raw: uploadRes.data,
            };
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },

    async getAnalytics({ account, accessToken }) {
        try {
            const res = await axios.get(`${YOUTUBE_API_BASE}/channels`, {
                params: { part: "statistics", id: account.platformUserId },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            const stats = res.data?.items?.[0]?.statistics || {};
            return {
                subscribers: Number(stats.subscriberCount || 0),
                views: Number(stats.viewCount || 0),
                videos: Number(stats.videoCount || 0),
                limitation: "YouTube Data API v3 returns channel totals; per-video watch-time requires YouTube Analytics API scope.",
            };
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },
};
