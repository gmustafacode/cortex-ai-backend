import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountAccessToken, resolveAccountRefreshToken } from "./adapter.interface.js";
import { encrypt } from "../utils/encryption.js";
import { mapTikTokPrivacy } from "../utils/platformCatalog.js";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_API_BASE = "https://open.tiktokapis.com/v2";

export const TIKTOK_MIN_CHUNK_SIZE = 5 * 1024 * 1024;
export const TIKTOK_MAX_CHUNK_SIZE = 64 * 1024 * 1024;

export function buildTikTokVideoInitPayload(post = {}, { source = "PULL_FROM_URL", mediaUrl = null, videoSize = 0, chunkSize = 10 * 1024 * 1024 } = {}) {
    const postInfo = {
        title: (post.contentText || post.title || "").slice(0, 2200),
        privacy_level: mapTikTokPrivacy(post.privacyStatus),
        disable_duet: Boolean(post.disableDuet),
        disable_comment: Boolean(post.disableComment),
        disable_stitch: Boolean(post.disableStitch),
    };
    if (typeof post.coverTimestampMs === "number" && post.coverTimestampMs > 0) {
        postInfo.video_cover_timestamp_ms = Math.round(post.coverTimestampMs);
    }

    if (source === "FILE_UPLOAD") {
        const sizeNum = Number(videoSize) || 0;
        const requestedChunk = Number(chunkSize) || 10 * 1024 * 1024;
        const safeChunk = sizeNum > 0 && sizeNum <= TIKTOK_MIN_CHUNK_SIZE
            ? sizeNum
            : Math.min(sizeNum || requestedChunk, Math.max(TIKTOK_MIN_CHUNK_SIZE, Math.min(requestedChunk, TIKTOK_MAX_CHUNK_SIZE)));
        const totalChunkCount = Math.max(1, Math.floor((sizeNum || safeChunk) / safeChunk));
        return {
            post_info: postInfo,
            source_info: {
                source: "FILE_UPLOAD",
                video_size: sizeNum,
                chunk_size: safeChunk,
                total_chunk_count: totalChunkCount,
            },
        };
    }

    return {
        post_info: postInfo,
        source_info: {
            source: "PULL_FROM_URL",
            video_url: mediaUrl,
        },
    };
}

export const tiktokAdapter = {
    platform: "tiktok",
    label: "TikTok",
    capabilities: {
        oauth: true,
        refreshToken: true,
        text: false,
        image: true,
        video: true,
        shorts: true,
        carousel: false,
        scheduling: false,
        analytics: true,
    },

    isConfigured() {
        return Boolean(process.env.TIKTOK_CLIENT_KEY && process.env.TIKTOK_CLIENT_SECRET && process.env.TIKTOK_REDIRECT_URI);
    },

    getAuthUrl({ state, codeChallenge, redirectUri }) {
        if (!process.env.TIKTOK_CLIENT_KEY) {
            throw new AdapterError("TIKTOK_CLIENT_KEY is not configured", { code: "NOT_CONFIGURED", status: 503 });
        }
        const params = new URLSearchParams({
            client_key: process.env.TIKTOK_CLIENT_KEY,
            scope: "user.info.basic,video.publish,video.upload",
            response_type: "code",
            redirect_uri: redirectUri || process.env.TIKTOK_REDIRECT_URI,
            state,
        });
        if (codeChallenge) {
            params.set("code_challenge", codeChallenge);
            params.set("code_challenge_method", "S256");
        }
        return `${TIKTOK_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, codeVerifier, redirectUri }) {
        try {
            const body = new URLSearchParams({
                client_key: process.env.TIKTOK_CLIENT_KEY,
                client_secret: process.env.TIKTOK_CLIENT_SECRET,
                code,
                grant_type: "authorization_code",
                redirect_uri: redirectUri || process.env.TIKTOK_REDIRECT_URI,
            });
            if (codeVerifier) body.set("code_verifier", codeVerifier);
            const res = await axios.post(TIKTOK_TOKEN_URL, body, {
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
            });
            return res.data;
        } catch (err) {
            throw classifyProviderError("tiktok", err);
        }
    },

    async refreshAccessToken(account) {
        const refreshToken = resolveAccountRefreshToken(account);
        if (!refreshToken) {
            throw new AdapterError("TikTok refresh token missing; reconnect account.", {
                code: "AUTH_EXPIRED",
                status: 401,
                needsAction: true,
            });
        }
        try {
            const res = await axios.post(
                TIKTOK_TOKEN_URL,
                new URLSearchParams({
                    client_key: process.env.TIKTOK_CLIENT_KEY,
                    client_secret: process.env.TIKTOK_CLIENT_SECRET,
                    grant_type: "refresh_token",
                    refresh_token: refreshToken,
                }),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
            );
            const nextAccess = res.data.access_token;
            const nextRefresh = res.data.refresh_token || refreshToken;
            const expiresIn = Number(res.data.expires_in || 86400);
            if (account && typeof account.updateOne === "function" && nextAccess) {
                const encryptedAccessToken = encrypt(nextAccess);
                const encryptedRefreshToken = encrypt(nextRefresh);
                const tokenExpiresAt = new Date(Date.now() + expiresIn * 1000);
                await account.updateOne({
                    $set: {
                        encryptedAccessToken,
                        encryptedRefreshToken,
                        accessToken: null,
                        refreshToken: null,
                        tokenExpiresAt,
                        status: "active",
                        lastHealthStatus: "healthy",
                        lastHealthCheckAt: new Date(),
                    },
                });
                account.encryptedAccessToken = encryptedAccessToken;
                account.encryptedRefreshToken = encryptedRefreshToken;
                account.tokenExpiresAt = tokenExpiresAt;
            }
            return {
                accessToken: nextAccess,
                refreshToken: nextRefresh,
                expiresIn,
            };
        } catch (err) {
            throw classifyProviderError("tiktok", err);
        }
    },

    async ensureValidAccessToken(account) {
        const current = resolveAccountAccessToken(account);
        const expiresAt = account?.tokenExpiresAt ? new Date(account.tokenExpiresAt).getTime() : 0;
        if (current && !(expiresAt > 0 && expiresAt <= Date.now() + 60_000)) {
            return current;
        }
        const refreshed = await this.refreshAccessToken(account);
        return refreshed.accessToken;
    },

    async getProfile(accessToken) {
        try {
            const res = await axios.get(`${TIKTOK_API_BASE}/user/info/`, {
                params: { fields: "open_id,union_id,avatar_url,display_name,username" },
                headers: { Authorization: `Bearer ${accessToken}` },
            });
            const user = res.data?.data?.user;
            if (!user?.open_id) {
                throw new AdapterError("TikTok user profile not returned.", { code: "PROFILE_ERROR", needsAction: true });
            }
            return {
                platformUserId: user.open_id,
                name: user.display_name || user.username || "TikTok User",
                username: user.username || user.open_id,
                profileImage: user.avatar_url || null,
            };
        } catch (err) {
            throw classifyProviderError("tiktok", err);
        }
    },

    async initFileUpload({ account, accessToken, post, totalBytes, chunkSize = 10 * 1024 * 1024 }) {
        let token = account ? await this.ensureValidAccessToken(account) : accessToken;
        const payload = buildTikTokVideoInitPayload(post, {
            source: "FILE_UPLOAD",
            videoSize: totalBytes,
            chunkSize,
        });
        try {
            const res = await axios.post(`${TIKTOK_API_BASE}/post/publish/video/init/`, payload, {
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            });
            return {
                publishId: res.data?.data?.publish_id || null,
                uploadUrl: res.data?.data?.upload_url || null,
                chunkSize: payload.source_info.chunk_size,
                totalChunkCount: payload.source_info.total_chunk_count,
                raw: res.data,
            };
        } catch (err) {
            if (err?.response?.status === 401 && account) {
                const refreshed = await this.refreshAccessToken(account);
                token = refreshed.accessToken;
                const retry = await axios.post(`${TIKTOK_API_BASE}/post/publish/video/init/`, payload, {
                    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
                });
                return {
                    publishId: retry.data?.data?.publish_id || null,
                    uploadUrl: retry.data?.data?.upload_url || null,
                    chunkSize: payload.source_info.chunk_size,
                    totalChunkCount: payload.source_info.total_chunk_count,
                    raw: retry.data,
                };
            }
            throw classifyProviderError("tiktok", err);
        }
    },

    validateMedia(post) {
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        if (!mediaUrl) {
            throw new AdapterError("TikTok requires a public video or image URL (PULL_FROM_URL) or direct FILE_UPLOAD session.", {
                code: "MEDIA_INVALID",
                status: 400,
                needsAction: true,
            });
        }
        return { mediaUrl };
    },

    async publish({ account, post, accessToken }) {
        const { mediaUrl } = this.validateMedia(post);
        const isImage = String(post.postType || "").toUpperCase() === "IMAGE";
        let activeToken = account ? await this.ensureValidAccessToken(account) : accessToken;

        const execute = async (token) => {
            if (isImage) {
                const photoUrls = Array.isArray(post.mediaUrls) && post.mediaUrls.length > 0
                    ? post.mediaUrls.filter(Boolean)
                    : [mediaUrl];
                const res = await axios.post(
                    `${TIKTOK_API_BASE}/post/publish/content/init/`,
                    {
                        post_info: {
                            title: (post.title || post.contentText || "").slice(0, 90),
                            description: (post.contentText || "").slice(0, 4000),
                            privacy_level: mapTikTokPrivacy(post.privacyStatus),
                            disable_comment: Boolean(post.disableComment),
                        },
                        source_info: {
                            source: "PULL_FROM_URL",
                            photo_cover_index: 0,
                            photo_images: photoUrls,
                        },
                        post_mode: "DIRECT_POST",
                        media_type: "PHOTO",
                    },
                    { headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }
                );
                return { id: res.data?.data?.publish_id || null, raw: res.data };
            }

            const payload = buildTikTokVideoInitPayload(post, { source: "PULL_FROM_URL", mediaUrl });
            const res = await axios.post(`${TIKTOK_API_BASE}/post/publish/video/init/`, payload, {
                headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
            });
            return { id: res.data?.data?.publish_id || null, raw: res.data };
        };

        try {
            return await execute(activeToken);
        } catch (err) {
            if (err?.response?.status === 401 && account) {
                const refreshed = await this.refreshAccessToken(account);
                activeToken = refreshed.accessToken;
                return execute(activeToken);
            }
            throw classifyProviderError("tiktok", err);
        }
    },

    async getPublishStatus({ publishId, accessToken }) {
        try {
            const res = await axios.post(
                `${TIKTOK_API_BASE}/post/publish/status/fetch/`,
                { publish_id: publishId },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            return res.data?.data || res.data;
        } catch (err) {
            throw classifyProviderError("tiktok", err);
        }
    },
};
