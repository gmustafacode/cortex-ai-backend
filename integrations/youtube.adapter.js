import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountAccessToken, resolveAccountRefreshToken } from "./adapter.interface.js";
import { encrypt } from "../utils/encryption.js";

const YOUTUBE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const YOUTUBE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

export const YOUTUBE_CHUNK_GRANULARITY = 256 * 1024; // Google requires multiples of 256 KB
export const DEFAULT_YOUTUBE_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB (16 * 256 KB)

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
 * Parses YouTube resumable upload Range response header (e.g. "bytes=0-1048575" -> 1048576).
 */
export function parseRangeHeader(rangeHeader) {
    if (!rangeHeader || typeof rangeHeader !== "string") return 0;
    const match = rangeHeader.match(/bytes=(\d+)-(\d+)/i);
    if (!match) return 0;
    return Number(match[2]) + 1;
}

/**
 * Builds official YouTube Data API v3 videos.insert metadata respecting privacy,
 * Made for Kids, Shorts tag injection, categoryId, and scheduled publishAt rules.
 */
export function buildYouTubeMetadata(post = {}) {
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
            selfDeclaredMadeForKids: Boolean(post.selfDeclaredMadeForKids),
        },
    };

    if (hasScheduledPublishAt) {
        metadata.status.publishAt = new Date(post.publishAt).toISOString();
    }

    return { metadata, isShort, privacyStatus };
}

/**
 * Single authoritative source for YouTube OAuth 2.0 configuration.
 * Intentionally does NOT fall back to GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET.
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

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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
        scheduling: true,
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

    async getPlaylists(accessToken) {
        try {
            const res = await axios.get(`${YOUTUBE_API_BASE}/playlists`, {
                params: { part: "snippet,contentDetails", mine: true, maxResults: 50 },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            return (res.data?.items || []).map((pl) => ({
                id: pl.id,
                title: pl.snippet?.title || "Untitled Playlist",
                itemCount: Number(pl.contentDetails?.itemCount || 0),
            }));
        } catch (err) {
            if (err?.response?.status === 403) {
                return [];
            }
            throw classifyProviderError("youtube", err);
        }
    },

    async addToPlaylist({ accessToken, videoId, playlistId }) {
        if (!videoId || !playlistId) return { added: false };
        const res = await axios.post(
            `${YOUTUBE_API_BASE}/playlistItems?part=snippet`,
            {
                snippet: {
                    playlistId,
                    resourceId: { kind: "youtube#video", videoId },
                },
            },
            { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
        );
        return { added: true, playlistItemId: res.data?.id || null };
    },

    async initResumableSession({ account, accessToken, post, totalBytes, contentType = "video/mp4" }) {
        let activeToken = account ? await this.ensureValidAccessToken(account) : accessToken;
        const { metadata, isShort, privacyStatus } = buildYouTubeMetadata(post);

        const doInit = async (token) => {
            const initRes = await axios.post(
                `${YOUTUBE_UPLOAD_URL}?uploadType=resumable&part=snippet,status`,
                metadata,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        "Content-Type": "application/json; charset=UTF-8",
                        "X-Upload-Content-Length": String(totalBytes),
                        "X-Upload-Content-Type": contentType,
                    },
                    timeout: 30_000,
                }
            );
            const sessionUri = initRes.headers?.location;
            if (!sessionUri) {
                throw new AdapterError("YouTube resumable upload URL not returned.", {
                    code: "UPLOAD_INIT_FAILED",
                    retryable: true,
                });
            }
            return { sessionUri, metadata, isShort, privacyStatus, accessToken: token };
        };

        try {
            return await doInit(activeToken);
        } catch (err) {
            if (err?.response?.status === 401 && account) {
                const refreshed = await this.refreshAccessToken(account);
                return doInit(refreshed.accessToken);
            }
            throw classifyProviderError("youtube", err);
        }
    },

    async probeResumableOffset({ sessionUri, totalBytes, accessToken }) {
        try {
            const res = await axios.put(sessionUri, null, {
                headers: {
                    ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
                    "Content-Length": "0",
                    "Content-Range": `bytes */${totalBytes}`,
                },
                validateStatus: (s) => (s >= 200 && s < 300) || s === 308,
                timeout: 20_000,
            });
            if (res.status === 200 || res.status === 201) {
                return { completed: true, uploadedBytes: totalBytes, data: res.data };
            }
            return { completed: false, uploadedBytes: parseRangeHeader(res.headers?.range) };
        } catch (err) {
            if (err?.response?.status === 404 || err?.response?.status === 410) {
                throw new AdapterError("YouTube resumable upload session expired. Please restart the upload.", {
                    code: "UPLOAD_SESSION_EXPIRED",
                    status: 410,
                    retryable: false,
                    needsAction: true,
                });
            }
            throw classifyProviderError("youtube", err);
        }
    },

    async uploadResumableChunk({ sessionUri, chunk, start, end, totalBytes, contentType = "video/mp4", accessToken }) {
        const res = await axios.put(sessionUri, chunk, {
            headers: {
                ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
                "Content-Type": contentType,
                "Content-Length": String(chunk.length),
                "Content-Range": `bytes ${start}-${end}/${totalBytes}`,
            },
            maxBodyLength: Infinity,
            maxContentLength: Infinity,
            validateStatus: (s) => (s >= 200 && s < 300) || s === 308,
            timeout: 120_000,
        });

        if (res.status === 308) {
            const ackBytes = parseRangeHeader(res.headers?.range);
            return { completed: false, uploadedBytes: ackBytes > start ? ackBytes : end + 1 };
        }
        return { completed: true, uploadedBytes: totalBytes, data: res.data };
    },

    async uploadResumableChunks({
        sessionUri,
        videoBuffer,
        contentType = "video/mp4",
        accessToken,
        chunkSize = DEFAULT_YOUTUBE_CHUNK_SIZE,
        maxRetriesPerChunk = 4,
        onProgress,
        httpClient,
    }) {
        const totalBytes = videoBuffer.length;
        const safeChunkSize = Math.max(
            YOUTUBE_CHUNK_GRANULARITY,
            Math.floor(chunkSize / YOUTUBE_CHUNK_GRANULARITY) * YOUTUBE_CHUNK_GRANULARITY
        );
        const sendChunk = httpClient?.uploadChunk || this.uploadResumableChunk.bind(this);
        const probeOffset = httpClient?.probeOffset || this.probeResumableOffset.bind(this);

        let offset = 0;
        let finalData = null;

        while (offset < totalBytes) {
            const end = Math.min(totalBytes - 1, offset + safeChunkSize - 1);
            const chunk = videoBuffer.subarray(offset, end + 1);
            let attempt = 0;
            let chunkDone = false;

            while (!chunkDone) {
                try {
                    const step = await sendChunk({
                        sessionUri,
                        chunk,
                        start: offset,
                        end,
                        totalBytes,
                        contentType,
                        accessToken,
                    });
                    if (step.completed) {
                        finalData = step.data;
                        offset = totalBytes;
                    } else {
                        offset = step.uploadedBytes;
                    }
                    if (typeof onProgress === "function") {
                        onProgress({
                            uploadedBytes: offset,
                            totalBytes,
                            percent: Math.round((offset / totalBytes) * 100),
                        });
                    }
                    chunkDone = true;
                } catch (err) {
                    const status = err?.response?.status;
                    const transient = !status || status === 429 || status >= 500 || err?.code === "ECONNRESET" || err?.code === "ETIMEDOUT";
                    attempt += 1;
                    if (!transient || attempt > maxRetriesPerChunk) {
                        throw err;
                    }
                    // Exponential backoff with jitter before probing server offset
                    const backoffMs = Math.min(15_000, 500 * Math.pow(2, attempt - 1)) + Math.floor(Math.random() * 250);
                    await sleep(backoffMs);
                    const probe = await probeOffset({ sessionUri, totalBytes, accessToken });
                    if (probe.completed) {
                        finalData = probe.data;
                        offset = totalBytes;
                        chunkDone = true;
                    } else if (probe.uploadedBytes > offset) {
                        offset = probe.uploadedBytes;
                        chunkDone = true;
                    }
                }
            }
        }

        return finalData;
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
                const mediaRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 180_000, maxContentLength: Infinity });
                videoBuffer = Buffer.from(mediaRes.data);
                contentType = mediaRes.headers["content-type"] || "video/mp4";
            }

            const session = await this.initResumableSession({
                account,
                accessToken: activeToken,
                post,
                totalBytes: videoBuffer.length,
                contentType,
            });
            activeToken = session.accessToken;

            let uploadData;
            try {
                uploadData = await this.uploadResumableChunks({
                    sessionUri: session.sessionUri,
                    videoBuffer,
                    contentType,
                    accessToken: activeToken,
                    onProgress: post.onProgress,
                });
            } catch (uploadErr) {
                if (uploadErr?.response?.status === 401 && account) {
                    const refreshed = await this.refreshAccessToken(account);
                    activeToken = refreshed.accessToken;
                    uploadData = await this.uploadResumableChunks({
                        sessionUri: session.sessionUri,
                        videoBuffer,
                        contentType,
                        accessToken: activeToken,
                        onProgress: post.onProgress,
                    });
                } else {
                    throw uploadErr;
                }
            }

            const videoId = uploadData?.id;
            let thumbnailResult = {};
            if (videoId && (post.thumbnailBuffer || post.thumbnailUrl || post.coverUrl)) {
                try {
                    thumbnailResult = await this.setThumbnail({
                        accessToken: activeToken,
                        videoId,
                        thumbnailBuffer: post.thumbnailBuffer,
                        thumbnailContentType: post.thumbnailContentType,
                        thumbnailUrl: post.thumbnailUrl || post.coverUrl,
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

            let playlistResult = {};
            if (videoId && post.playlistId) {
                try {
                    playlistResult = await this.addToPlaylist({
                        accessToken: activeToken,
                        videoId,
                        playlistId: post.playlistId,
                    });
                } catch (plErr) {
                    playlistResult = {
                        playlistAdded: false,
                        playlistError: plErr?.response?.data?.error?.message || plErr?.message || "Failed to add video to playlist (may require youtube write scope).",
                    };
                }
            }

            return {
                id: videoId,
                isShort: session.isShort,
                privacyStatus: session.privacyStatus,
                url: videoId
                    ? (session.isShort ? `https://www.youtube.com/shorts/${videoId}` : `https://www.youtube.com/watch?v=${videoId}`)
                    : null,
                ...thumbnailResult,
                ...playlistResult,
                raw: uploadData,
            };
        } catch (err) {
            if (err instanceof AdapterError) throw err;
            throw classifyProviderError("youtube", err);
        }
    },

    async setThumbnail({ accessToken, videoId, thumbnailBuffer, thumbnailContentType, thumbnailUrl }) {
        let buffer = thumbnailBuffer;
        let contentType = thumbnailContentType || "image/jpeg";

        if (!buffer && thumbnailUrl) {
            const imgRes = await axios.get(thumbnailUrl, { responseType: "arraybuffer", timeout: 30_000 });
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
                timeout: 60_000,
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
