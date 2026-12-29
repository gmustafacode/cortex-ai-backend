import axios from "axios";
import { AdapterError, classifyProviderError } from "./adapter.interface.js";

const THREADS_AUTH_URL = "https://threads.net/oauth/authorize";
const THREADS_GRAPH_BASE = "https://graph.threads.net/v1.0";

export const threadsAdapter = {
    platform: "threads",
    label: "Threads",
    capabilities: {
        oauth: true,
        refreshToken: true,
        text: true,
        image: true,
        video: true,
        shorts: false,
        carousel: false,
        scheduling: false, // handled by Cortex AI scheduler
        analytics: true,
    },

    isConfigured() {
        return Boolean(process.env.THREADS_APP_ID && process.env.THREADS_APP_SECRET && process.env.THREADS_REDIRECT_URI);
    },

    getAuthUrl({ state, redirectUri }) {
        if (!process.env.THREADS_APP_ID) {
            throw new AdapterError("THREADS_APP_ID is not configured", { code: "NOT_CONFIGURED", status: 503 });
        }
        const params = new URLSearchParams({
            client_id: process.env.THREADS_APP_ID,
            redirect_uri: redirectUri || process.env.THREADS_REDIRECT_URI,
            scope: "threads_basic,threads_content_publish,threads_manage_insights",
            response_type: "code",
            state,
        });
        return `${THREADS_AUTH_URL}?${params.toString()}`;
    },

    async exchangeCode({ code, redirectUri }) {
        try {
            const shortRes = await axios.post(
                "https://graph.threads.net/oauth/access_token",
                new URLSearchParams({
                    client_id: process.env.THREADS_APP_ID,
                    client_secret: process.env.THREADS_APP_SECRET,
                    grant_type: "authorization_code",
                    redirect_uri: redirectUri || process.env.THREADS_REDIRECT_URI,
                    code,
                }),
                { headers: { "Content-Type": "application/x-www-form-urlencoded" } }
            );
            const shortToken = shortRes.data?.access_token;
            if (!shortToken) {
                throw new AdapterError("Threads short-lived token missing.", { code: "AUTH_ERROR", needsAction: true });
            }

            // Exchange for long-lived 60-day token
            const longRes = await axios.get("https://graph.threads.net/access_token", {
                params: {
                    grant_type: "th_exchange_token",
                    client_secret: process.env.THREADS_APP_SECRET,
                    access_token: shortToken,
                },
            });
            return {
                access_token: longRes.data?.access_token || shortToken,
                expires_in: longRes.data?.expires_in || 5184000,
                user_id: shortRes.data?.user_id,
            };
        } catch (err) {
            throw classifyProviderError("threads", err);
        }
    },

    async refreshAccessToken(account, currentAccessToken) {
        try {
            const res = await axios.get("https://graph.threads.net/refresh_access_token", {
                params: {
                    grant_type: "th_refresh_token",
                    access_token: currentAccessToken,
                },
            });
            return {
                accessToken: res.data.access_token,
                expiresIn: res.data.expires_in || 5184000,
            };
        } catch (err) {
            throw classifyProviderError("threads", err);
        }
    },

    async getProfile(accessToken) {
        try {
            const res = await axios.get(`${THREADS_GRAPH_BASE}/me`, {
                params: { fields: "id,username,name,threads_profile_picture_url", access_token: accessToken },
            });
            return {
                platformUserId: res.data.id,
                name: res.data.name || res.data.username || "Threads User",
                username: res.data.username || res.data.id,
                profileImage: res.data.threads_profile_picture_url || null,
            };
        } catch (err) {
            throw classifyProviderError("threads", err);
        }
    },

    async waitForContainer(containerId, accessToken, maxAttempts = 10) {
        for (let i = 0; i < maxAttempts; i++) {
            const res = await axios.get(`${THREADS_GRAPH_BASE}/${containerId}`, {
                params: { fields: "status,error_message", access_token: accessToken },
            });
            const status = res.data?.status;
            if (status === "FINISHED") return true;
            if (status === "ERROR" || status === "EXPIRED") {
                throw new AdapterError(`Threads media container failed: ${res.data?.error_message || status}`, {
                    code: "MEDIA_PROCESSING_FAILED",
                    needsAction: true,
                });
            }
            await new Promise((r) => setTimeout(r, 2000));
        }
        return false;
    },

    async publish({ account, post, accessToken }) {
        const text = (post.contentText || "").slice(0, 500);
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        const postType = String(post.postType || "TEXT").toUpperCase();

        const params = { access_token: accessToken, text };
        if (mediaUrl && (postType === "VIDEO" || postType === "REEL")) {
            params.media_type = "VIDEO";
            params.video_url = mediaUrl;
        } else if (mediaUrl && postType === "IMAGE") {
            params.media_type = "IMAGE";
            params.image_url = mediaUrl;
        } else {
            params.media_type = "TEXT";
        }

        try {
            const containerRes = await axios.post(
                `${THREADS_GRAPH_BASE}/${account.platformUserId}/threads`,
                null,
                { params }
            );
            const containerId = containerRes.data?.id;
            if (!containerId) {
                throw new AdapterError("Threads container creation failed.", { retryable: true });
            }

            if (params.media_type === "VIDEO" || params.media_type === "IMAGE") {
                await this.waitForContainer(containerId, accessToken);
            }

            const pubRes = await axios.post(
                `${THREADS_GRAPH_BASE}/${account.platformUserId}/threads_publish`,
                null,
                { params: { creation_id: containerId, access_token: accessToken } }
            );
            return { id: pubRes.data?.id, raw: pubRes.data };
        } catch (err) {
            throw classifyProviderError("threads", err);
        }
    },

    async getAnalytics({ account, accessToken }) {
        try {
            const res = await axios.get(`${THREADS_GRAPH_BASE}/${account.platformUserId}/threads_insights`, {
                params: { metric: "views,likes,replies,reposts,quotes,followers_count", access_token: accessToken },
            });
            return { data: res.data?.data || [] };
        } catch (err) {
            throw classifyProviderError("threads", err);
        }
    },
};
