import axios from "axios";
import { AdapterError, classifyProviderError, resolveAccountRefreshToken } from "./adapter.interface.js";

const TIKTOK_AUTH_URL = "https://www.tiktok.com/v2/auth/authorize/";
const TIKTOK_TOKEN_URL = "https://open.tiktokapis.com/v2/oauth/token/";
const TIKTOK_API_BASE = "https://open.tiktokapis.com/v2";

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
        scheduling: false, // handled by Cortex AI scheduler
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
            return {
                accessToken: res.data.access_token,
                refreshToken: res.data.refresh_token || refreshToken,
                expiresIn: res.data.expires_in || 86400,
            };
        } catch (err) {
            throw classifyProviderError("tiktok", err);
        }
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

    validateMedia(post) {
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        if (!mediaUrl) {
            throw new AdapterError("TikTok requires a public video or image URL (PULL_FROM_URL).", {
                code: "MEDIA_INVALID",
                status: 400,
                needsAction: true,
            });
        }
        return { mediaUrl };
    },

    async publish({ post, accessToken }) {
        const { mediaUrl } = this.validateMedia(post);
        const isImage = String(post.postType || "").toUpperCase() === "IMAGE";
        try {
            if (isImage) {
                const res = await axios.post(
                    `${TIKTOK_API_BASE}/post/publish/content/init/`,
                    {
                        post_info: {
                            title: (post.title || post.contentText || "").slice(0, 90),
                            description: (post.contentText || "").slice(0, 4000),
                            privacy_level: post.privacyStatus === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY",
                        },
                        source_info: {
                            source: "PULL_FROM_URL",
                            photo_cover_index: 0,
                            photo_images: [mediaUrl],
                        },
                        post_mode: "DIRECT_POST",
                        media_type: "PHOTO",
                    },
                    { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
                );
                return { id: res.data?.data?.publish_id || null, raw: res.data };
            }

            // Video Direct Post via PULL_FROM_URL (domain must be verified in TikTok Developer Portal)
            const res = await axios.post(
                `${TIKTOK_API_BASE}/post/publish/video/init/`,
                {
                    post_info: {
                        title: (post.contentText || post.title || "").slice(0, 2200),
                        privacy_level: post.privacyStatus === "public" ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY",
                        disable_duet: false,
                        disable_comment: false,
                        disable_stitch: false,
                    },
                    source_info: {
                        source: "PULL_FROM_URL",
                        video_url: mediaUrl,
                    },
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            return { id: res.data?.data?.publish_id || null, raw: res.data };
        } catch (err) {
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
