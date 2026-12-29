import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountAccessToken, resolveAccountRefreshToken } from "./adapter.interface.js";
import { encrypt } from "../utils/encryption.js";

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
            throw new AdapterError("YouTube refresh token missing; please reconnect your YouTube channel.", {
                code: "YOUTUBE_REAUTH_REQUIRED",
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
            const accessToken = res.data.access_token;
            const expiresIn = Number(res.data.expires_in || 3600);
            if (account && typeof account.updateOne === "function") {
                const encryptedAccessToken = encrypt(accessToken);
                const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);
                await account.updateOne({
                    $set: {
                        encryptedAccessToken,
                        accessToken: null,
                        tokenExpiresAt,
                        status: "active",
                        lastHealthStatus: "healthy",
                        lastHealthCheckAt: new Date(),
                    },
                });
                account.encryptedAccessToken = encryptedAccessToken;
                account.tokenExpiresAt = tokenExpiresAt;
            }
            return { accessToken, expiresIn };
        } catch (err) {
            if (account && typeof account.updateOne === "function" && err?.response?.status === 400) {
                await account.updateOne({ $set: { status: "needs_reauth", lastHealthStatus: "expired" } }).catch(() => {});
            }
            throw classifyProviderError("youtube", err);
        }
    },

    async ensureValidAccessToken(account) {
        const current = resolveAccountAccessToken(account);
        const expiresAt = account?.tokenExpiresAt ? new Date(account.tokenExpiresAt).getTime() : 0;
        const isExpired = !current || (expiresAt > 0 && expiresAt <= Date.now() + 60_000);
        if (!isExpired) return current;
        const refreshed = await this.refreshAccessToken(account);
        return refreshed.accessToken;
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
        if (post.videoBuffer && Buffer.isBuffer(post.videoBuffer) && post.videoBuffer.length > 0) {
            return { mediaUrl: post.mediaUrl || null, videoBuffer: post.videoBuffer, contentType: post.contentType || "video/mp4" };
        }
        const mediaUrl = post.mediaUrl || post.videoUrl || post.mediaUrls?.[0];
        if (!mediaUrl) {
            throw new AdapterError("YouTube requires a video file or video URL to publish.", {
                code: "MEDIA_INVALID",
                status: 400,
                needsAction: true,
            });
        }
        return { mediaUrl, videoBuffer: null, contentType: null };
    },

    async publish({ account, post, accessToken }) {
        const { mediaUrl, videoBuffer: inlineBuffer, contentType: inlineType } = this.validateMedia(post);
        let activeToken = account ? await this.ensureValidAccessToken(account) : accessToken;

        try {
            let videoBuffer = inlineBuffer;
            let contentType = inlineType || "video/mp4";
            if (!videoBuffer) {
                const mediaRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 120000 });
                videoBuffer = Buffer.from(mediaRes.data);
                contentType = mediaRes.headers["content-type"] || "video/mp4";
            }

            const postTypeUpper = String(post.postType || "").toUpperCase();
            const isShort = postTypeUpper === "SHORT" || postTypeUpper === "SHORTS" || Boolean(post.isShort);
            const fallbackTitle = (post.contentText || post.content || "Cortex AI Video").split(/\r?\n/)[0].trim() || "Cortex AI Video";
            let title = (post.title || fallbackTitle).trim().slice(0, isShort ? 91 : 100);
            if (isShort && !/#shorts\b/i.test(title)) {
                title = `${title} #Shorts`.slice(0, 100);
            }

            let description = (post.description || post.contentText || post.content || "").trim().slice(0, 4980);
            if (isShort && !/#shorts\b/i.test(description)) {
                description = description ? `${description}\n\n#Shorts` : "#Shorts";
            }

            // YouTube requires privacyStatus="private" when status.publishAt is provided
            const hasScheduledPublishAt = Boolean(post.publishAt);
            const privacyStatus = hasScheduledPublishAt
                ? "private"
                : (["public", "unlisted", "private"].includes(post.privacyStatus) ? post.privacyStatus : "public");

            const tags = Array.isArray(post.tags)
                ? post.tags.map((t) => String(t).trim().replace(/^#/, "")).filter(Boolean).slice(0, 30)
                : [];
            if (isShort && !tags.some((t) => t.toLowerCase() === "shorts")) {
                tags.unshift("Shorts");
            }

            const metadata = {
                snippet: {
                    title,
                    description: description.slice(0, 5000),
                    tags,
                    categoryId: String(post.categoryId || "22"),
                },
                status: {
                    privacyStatus,
                    selfDeclaredMadeForKids: false,
                },
            };

            if (hasScheduledPublishAt) {
                metadata.status.publishAt = new Date(post.publishAt).toISOString();
            }

            const performUpload = async (token) => {
                const initRes = await axios.post(
                    `${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`,
                    metadata,
                    {
                        headers: {
                            Authorization: `Bearer ${token}`,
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

                return axios.put(uploadLocation, videoBuffer, {
                    headers: {
                        "Content-Type": contentType,
                        "Content-Length": String(videoBuffer.length),
                    },
                    maxBodyLength: Infinity,
                    maxContentLength: Infinity,
                    timeout: 300000,
                });
            };

            let uploadRes;
            try {
                uploadRes = await performUpload(activeToken);
            } catch (uploadErr) {
                if (uploadErr?.response?.status === 401 && account) {
                    const refreshed = await this.refreshAccessToken(account);
                    activeToken = refreshed.accessToken;
                    uploadRes = await performUpload(activeToken);
                } else {
                    throw uploadErr;
                }
            }

            const videoId = uploadRes.data?.id;
            let thumbnailResult = {};
            if (videoId && (post.thumbnailBuffer || post.thumbnailUrl)) {
                try {
                    thumbnailResult = await this.setThumbnail({
                        accessToken: activeToken,
                        videoId,
                        thumbnailBuffer: post.thumbnailBuffer,
                        thumbnailContentType: post.thumbnailContentType,
                        thumbnailUrl: post.thumbnailUrl,
                    });
                } catch (thumbErr) {
                    thumbnailResult = {
                        thumbnailSet: false,
                        thumbnailError:
                            thumbErr?.response?.data?.error?.message ||
                            thumbErr?.message ||
                            "Failed to set custom YouTube thumbnail",
                    };
                }
            }

            return {
                id: videoId,
                isShort,
                privacyStatus,
                url: videoId
                    ? (isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`)
                    : null,
                ...thumbnailResult,
                raw: uploadRes.data,
            };
        } catch (err) {
            throw classifyProviderError("youtube", err);
        }
    },

    async setThumbnail({ accessToken, videoId, thumbnailBuffer, thumbnailContentType, thumbnailUrl }) {
        let buffer = thumbnailBuffer;
        let contentType = thumbnailContentType || "image/jpeg";

        if (!buffer && thumbnailUrl) {
            const imgRes = await axios.get(thumbnailUrl, { responseType: "arraybuffer", timeout: 30000 });
            buffer = Buffer.from(imgRes.data);
            contentType = imgRes.headers?.["content-type"] || "image/jpeg";
        }

        if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
            return { thumbnailSet: false };
        }
        if (buffer.length > 2 * 1024 * 1024) {
            throw new AdapterError("YouTube thumbnail must be 2 MB or smaller.", {
                code: "THUMBNAIL_TOO_LARGE",
                status: 400,
                needsAction: true,
            });
        }

        const thumbRes = await axios.post(
            `${YOUTUBE_UPLOAD_URL.replace("/videos", "/thumbnails/set")}?videoId=${encodeURIComponent(videoId)}`,
            buffer,
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": contentType,
                    "Content-Length": String(buffer.length),
                },
                maxBodyLength: Infinity,
                maxContentLength: Infinity,
                timeout: 60000,
            }
        );

        const item = thumbRes.data?.items?.[0];
        return {
            thumbnailSet: true,
            thumbnailUrl: item?.high?.url || item?.medium?.url || item?.default?.url || thumbnailUrl || null,
        };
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
