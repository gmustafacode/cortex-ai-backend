import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountRefreshToken } from "./adapter.interface.js";

const YOUTUBE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const YOUTUBE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const YOUTUBE_API_BASE = "https://www.googleapis.com/youtube/v3";
const YOUTUBE_UPLOAD_URL = "https://www.googleapis.com/upload/youtube/v3/videos";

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
        return Boolean(
            (process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID) &&
            (process.env.YOUTUBE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET) &&
            process.env.YOUTUBE_REDIRECT_URI
        );
    },

    getAuthUrl({ state, redirectUri }) {
        const clientId = process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
        if (!clientId) {
            throw new AdapterError("YOUTUBE_CLIENT_ID is not configured", { code: "NOT_CONFIGURED", status: 503 });
        }
        const params = new URLSearchParams({
            client_id: clientId,
            redirect_uri: redirectUri || process.env.YOUTUBE_REDIRECT_URI,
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
        const clientId = process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
        const clientSecret = process.env.YOUTUBE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
        try {
            const res = await axios.post(
                YOUTUBE_TOKEN_URL,
                new URLSearchParams({
                    code,
                    client_id: clientId,
                    client_secret: clientSecret,
                    redirect_uri: redirectUri || process.env.YOUTUBE_REDIRECT_URI,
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
        const clientId = process.env.YOUTUBE_CLIENT_ID || process.env.GOOGLE_CLIENT_ID;
        const clientSecret = process.env.YOUTUBE_CLIENT_SECRET || process.env.GOOGLE_CLIENT_SECRET;
        try {
            const res = await axios.post(
                YOUTUBE_TOKEN_URL,
                new URLSearchParams({
                    client_id: clientId,
                    client_secret: clientSecret,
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
            // Download video stream/buffer from media storage (Cloudinary)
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

            // Step 1: Initiate resumable upload session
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

            // Step 2: Upload video bytes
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
