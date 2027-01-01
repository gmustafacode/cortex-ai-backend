import axios from "axios";
import FormData from "form-data";
import {
    AdapterError,
    classifyProviderError,
    resolveAccountAccessToken,
    resolveAccountRefreshToken,
} from "./adapter.interface.js";
import { encrypt } from "../utils/encryption.js";

// In-memory hydrated map of encrypted Super Admin platform credentials (decryption done lazily/via sync helper)
const dynamicPlatformSecrets = new Map();

export function setDynamicPlatformCredentials(platform, secretsObj = {}) {
    const key = String(platform || "").toLowerCase().trim();
    if (!key) return;
    dynamicPlatformSecrets.set(key, { ...secretsObj });
}

export function getDynamicPlatformCredential(platform, envKey) {
    const fromEnv = envKey && process.env[envKey] ? String(process.env[envKey]).trim() : "";
    if (fromEnv) return fromEnv;
    const dyn = dynamicPlatformSecrets.get(String(platform || "").toLowerCase().trim());
    return dyn?.[envKey] ? String(dyn[envKey]).trim() : "";
}

/**
 * Extended Platform Adapters — 25 additional social, community, publishing, visual,
 * decentralized, messaging & newsletter platforms aligned with the universal registry.
 * Every adapter implements honest official-API capability flags, credential validation,
 * OAuth2 / PKCE / Basic / API-key / App-password auth, token refresh, profile verification,
 * content validation, publishing, status/analytics where supported, and structured errors.
 */
function buildExtendedAdapter(spec) {
    return {
        platform: spec.platform,
        label: spec.label,
        category: spec.category || "social",
        authType: spec.authType, // "oauth2" | "api_key" | "app_password" | "bot_token" | "webhook" | "credentials"
        envVars: spec.envVars || [],
        redirectEnv: spec.redirectEnv || null,
        pkce: Boolean(spec.pkce),
        scopes: spec.scopes || "",
        apiVersion: spec.apiVersion || "v1",
        portalUrl: spec.portalUrl || null,
        approvalNote: spec.approvalNote || null,
        credentialFields: spec.credentialFields || ["apiKey"],
        capabilities: {
            oauth: spec.authType === "oauth2",
            refreshToken: Boolean(spec.refreshToken),
            text: spec.text !== false,
            image: Boolean(spec.image),
            video: Boolean(spec.video),
            shorts: Boolean(spec.shorts),
            carousel: Boolean(spec.carousel),
            documents: Boolean(spec.documents),
            articles: Boolean(spec.articles),
            scheduling: true, // Executed by Cortex AI timezone-accurate queue engine
            analytics: Boolean(spec.analytics),
            comments: Boolean(spec.comments),
        },
        getCapabilities() {
            return {
                platform: this.platform,
                label: this.label,
                category: this.category,
                authType: this.authType,
                apiVersion: this.apiVersion,
                scopes: this.scopes,
                envVars: this.envVars,
                credentialFields: this.credentialFields,
                portalUrl: this.portalUrl,
                approvalNote: this.approvalNote,
                configured: this.isConfigured(),
                statusCategory: this.getStatusCategory(),
                capabilities: { ...this.capabilities },
            };
        },
        getRedirectUri() {
            if (spec.redirectEnv) {
                const explicit = getDynamicPlatformCredential(spec.platform, spec.redirectEnv);
                if (explicit) return explicit;
            }
            const base = (process.env.BACKEND_URL || "http://localhost:8000").replace(/\/+$/, "");
            return `${base}/api/social/ext/${spec.platform}/callback`;
        },
        isConfigured() {
            if (!spec.envVars || spec.envVars.length === 0) {
                // Workspace-credential platforms (Bluesky, Telegram, Discord, WordPress, Medium, Dev.to, Hashnode, Lemmy, Listmonk, Moltbook)
                // do not require server-wide OAuth app keys unless admin mandates an API key like NEYNAR_API_KEY.
                return spec.authType !== "oauth2";
            }
            return spec.envVars.every((k) => Boolean(getDynamicPlatformCredential(spec.platform, k)));
        },
        getStatusCategory() {
            if (!this.isConfigured()) return "awaiting_credentials";
            if (spec.requiresApproval) return "awaiting_approval";
            return "ready";
        },
        getAuthUrl({ state, codeChallenge = null, redirectUri = null }) {
            if (spec.authType !== "oauth2") {
                throw new AdapterError(`${spec.label} uses ${spec.authType} authentication, not OAuth redirect.`, {
                    code: "AUTH_TYPE_MISMATCH",
                    status: 400,
                });
            }
            if (!this.isConfigured()) {
                throw new AdapterError(`${spec.label} is awaiting developer API credentials (${spec.envVars.join(", ")}).`, {
                    code: "NOT_CONFIGURED",
                    status: 503,
                });
            }
            const clientId = getDynamicPlatformCredential(spec.platform, spec.envVars[0]);
            const resolvedRedirect = redirectUri || this.getRedirectUri();
            const resolvedAuthUrl = typeof spec.resolveAuthUrl === "function"
                ? spec.resolveAuthUrl((k) => getDynamicPlatformCredential(spec.platform, k))
                : spec.authUrl;

            const params = new URLSearchParams({
                client_id: clientId,
                redirect_uri: resolvedRedirect,
                response_type: "code",
                scope: spec.scopes || "",
                state,
                ...(spec.pkce && codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: "S256" } : {}),
                ...(spec.extraAuthParams || {}),
            });
            return `${resolvedAuthUrl}?${params.toString()}`;
        },
        async exchangeCode({ code, codeVerifier = null, redirectUri = null }) {
            if (spec.authType !== "oauth2" || (!spec.tokenUrl && !spec.resolveTokenUrl)) {
                throw new AdapterError(`${spec.label} does not use OAuth code exchange.`, { code: "NOT_SUPPORTED", status: 400 });
            }
            const clientId = getDynamicPlatformCredential(spec.platform, spec.envVars[0]);
            const clientSecret = getDynamicPlatformCredential(spec.platform, spec.envVars[1]);
            const resolvedRedirect = redirectUri || this.getRedirectUri();
            const resolvedTokenUrl = typeof spec.resolveTokenUrl === "function"
                ? spec.resolveTokenUrl((k) => getDynamicPlatformCredential(spec.platform, k))
                : spec.tokenUrl;

            const form = new URLSearchParams({
                grant_type: "authorization_code",
                code,
                redirect_uri: resolvedRedirect,
                ...(spec.useBasicAuth ? {} : { client_id: clientId, client_secret: clientSecret }),
                ...(spec.pkce && codeVerifier ? { code_verifier: codeVerifier } : {}),
            });

            const headers = {
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json",
                ...(spec.useBasicAuth
                    ? {
                        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
                        "User-Agent": "CortexAI/2.0",
                    }
                    : {}),
            };

            try {
                const res = await axios.post(resolvedTokenUrl, form, { headers, timeout: 15000 });
                return res.data;
            } catch (err) {
                throw classifyProviderError(spec.platform, err);
            }
        },
        async refreshToken(account) {
            if (!spec.refreshToken) {
                throw new AdapterError(`${spec.label} does not expose OAuth token refresh.`, { code: "UNSUPPORTED_CAPABILITY", status: 400 });
            }
            const refreshTok = resolveAccountRefreshToken(account);
            if (!refreshTok) {
                throw new AdapterError(`${spec.label} refresh token missing — reconnect account.`, { code: "AUTH_EXPIRED", status: 401, needsAction: true });
            }
            if (typeof spec.refreshImpl === "function") {
                return spec.refreshImpl({ account, refreshTok });
            }
            const resolvedTokenUrl = typeof spec.resolveTokenUrl === "function"
                ? spec.resolveTokenUrl((k) => getDynamicPlatformCredential(spec.platform, k))
                : spec.tokenUrl;
            const clientId = getDynamicPlatformCredential(spec.platform, spec.envVars[0]);
            const clientSecret = getDynamicPlatformCredential(spec.platform, spec.envVars[1]);
            const form = new URLSearchParams({
                grant_type: "refresh_token",
                refresh_token: refreshTok,
                ...(spec.useBasicAuth ? {} : { client_id: clientId, client_secret: clientSecret }),
            });
            const headers = {
                "Content-Type": "application/x-www-form-urlencoded",
                Accept: "application/json",
                ...(spec.useBasicAuth
                    ? { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`, "User-Agent": "CortexAI/2.0" }
                    : {}),
            };
            try {
                const res = await axios.post(resolvedTokenUrl, form, { headers, timeout: 15000 });
                return {
                    accessToken: res.data?.access_token,
                    refreshToken: res.data?.refresh_token || refreshTok,
                    expiresIn: res.data?.expires_in || null,
                };
            } catch (err) {
                throw classifyProviderError(spec.platform, err);
            }
        },
        async ensureValidAccessToken(account) {
            const token = resolveAccountAccessToken(account);
            if (!spec.refreshToken || !account?.tokenExpiresAt) return token;
            const expMs = new Date(account.tokenExpiresAt).getTime();
            if (Number.isFinite(expMs) && expMs - Date.now() < 120_000 && resolveAccountRefreshToken(account)) {
                const refreshed = await this.refreshToken(account).catch(() => null);
                if (refreshed?.accessToken) {
                    account.encryptedAccessToken = encrypt(refreshed.accessToken);
                    if (refreshed.refreshToken) account.encryptedRefreshToken = encrypt(refreshed.refreshToken);
                    if (refreshed.expiresIn) account.tokenExpiresAt = new Date(Date.now() + Number(refreshed.expiresIn) * 1000);
                    if (typeof account.save === "function") await account.save().catch(() => {});
                    return refreshed.accessToken;
                }
            }
            return token;
        },
        async getProfile(accessToken, tokenData = {}) {
            if (typeof spec.profileImpl === "function") {
                return spec.profileImpl({ accessToken, tokenData, getSecret: (k) => getDynamicPlatformCredential(spec.platform, k) });
            }
            return {
                platformUserId: String(tokenData.user_id || tokenData.id || `${spec.platform}-${Date.now()}`),
                name: spec.label,
                username: String(tokenData.username || tokenData.user_id || spec.platform),
                profileImage: null,
                metadata: {},
            };
        },
        async connectWithCredentials(credentials = {}) {
            if (typeof spec.connectCredentials === "function") {
                return spec.connectCredentials(credentials, (k) => getDynamicPlatformCredential(spec.platform, k));
            }
            const identifier = credentials.identifier || credentials.username || credentials.channelId || credentials.instanceUrl || spec.platform;
            const accessToken = credentials.apiKey || credentials.accessToken || credentials.botToken || credentials.webhookUrl || credentials.appPassword;
            if (!accessToken) {
                throw new AdapterError(`${spec.label} requires ${spec.credentialFields?.join(", ") || "an API key or access token"}.`, {
                    code: "MISSING_CREDENTIALS",
                    status: 400,
                });
            }
            return {
                platformUserId: String(credentials.platformUserId || identifier),
                name: credentials.name || `${spec.label} (${identifier})`,
                username: String(identifier),
                accessToken: String(accessToken),
                metadata: credentials.metadata || {},
            };
        },
        validateMedia(post = {}) {
            return this.validateContent(post);
        },
        validateContent(post = {}) {
            const text = String(post.contentText || post.content || "").trim();
            const title = String(post.title || "").trim();
            if (!text && !title && !post.mediaUrl && (!Array.isArray(post.mediaUrls) || post.mediaUrls.length === 0)) {
                throw new AdapterError(`${spec.label} requires text, title, or media content.`, { code: "CONTENT_REQUIRED", status: 400 });
            }
            if (typeof spec.customValidate === "function") {
                spec.customValidate(post);
            }
            return { valid: true, mediaUrl: post.mediaUrl || null };
        },
        async createPost(params) {
            return this.publishPost(params);
        },
        async schedulePost({ post }) {
            return {
                scheduled: true,
                platform: spec.platform,
                scheduledAt: post?.scheduledAt || null,
                mode: "cortex_queue",
            };
        },
        async publish(params) {
            return this.publishPost(params);
        },
        async publishPost({ account, post, accessToken }) {
            this.validateContent(post);
            const activeToken = account ? await this.ensureValidAccessToken(account) : accessToken;
            if (typeof spec.publishImpl === "function") {
                return spec.publishImpl({
                    account,
                    post,
                    accessToken: activeToken || accessToken,
                    getSecret: (k) => getDynamicPlatformCredential(spec.platform, k),
                });
            }
            throw new AdapterError(
                spec.unsupportedMessage || `${spec.label} does not provide an active official publishing endpoint for automated posting in this release.`,
                {
                    code: spec.unsupportedCode || "UNSUPPORTED_CAPABILITY",
                    status: spec.requiresApproval ? 503 : 501,
                    needsAction: true,
                }
            );
        },
        async getPostStatus({ post, account, accessToken }) {
            if (typeof spec.statusImpl === "function") {
                return spec.statusImpl({ post, account, accessToken });
            }
            return {
                platform: spec.platform,
                externalPostId: post?.externalPostId || null,
                status: post?.externalPostId ? "published" : post?.status || "unknown",
                note: "External post status reconciled from persisted API publish response.",
            };
        },
        async getPostAnalytics({ account, accessToken, externalPostId }) {
            return this.getAnalytics({ account, accessToken, externalPostId });
        },
        async getAnalytics({ account, accessToken, externalPostId }) {
            if (typeof spec.analyticsImpl === "function") {
                return spec.analyticsImpl({ account, accessToken, externalPostId });
            }
            return {
                supported: false,
                code: "UNSUPPORTED_CAPABILITY",
                limitation: `${spec.label} official API does not expose post-level engagement analytics for this integration.`,
            };
        },
        async getAccountInfo({ account, accessToken }) {
            const activeToken = account ? await this.ensureValidAccessToken(account) : accessToken;
            if (typeof spec.profileImpl === "function" && activeToken) {
                return spec.profileImpl({ accessToken: activeToken, account });
            }
            return {
                platformUserId: account?.platformUserId,
                name: account?.name,
                username: account?.username || account?.platformUsername,
                metadata: account?.metadata || {},
            };
        },
        async disconnectAccount() {
            return { disconnected: true, platform: spec.platform };
        },
    };
}

export const EXTENDED_ADAPTER_SPECS = [
    buildExtendedAdapter({
        platform: "reddit",
        label: "Reddit",
        category: "community",
        authType: "oauth2",
        envVars: ["REDDIT_CLIENT_ID", "REDDIT_CLIENT_SECRET"],
        redirectEnv: "REDDIT_REDIRECT_URI",
        authUrl: "https://www.reddit.com/api/v1/authorize",
        tokenUrl: "https://www.reddit.com/api/v1/access_token",
        scopes: "identity submit read mysubreddits",
        apiVersion: "v1",
        portalUrl: "https://www.reddit.com/prefs/apps",
        extraAuthParams: { duration: "permanent" },
        useBasicAuth: true,
        refreshToken: true,
        articles: true,
        image: true,
        video: true,
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://oauth.reddit.com/api/v1/me", {
                headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": "CortexAI/2.0" },
                timeout: 12000,
            });
            return {
                platformUserId: res.data?.id || res.data?.name,
                name: res.data?.name ? `u/${res.data.name}` : "Reddit User",
                username: res.data?.name || "reddit_user",
                profileImage: res.data?.icon_img?.split("?")[0] || null,
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const rawSr = post.targetId || post.subreddit || post.metadata?.subreddit || account?.metadata?.subreddit || "";
            const sr = String(rawSr).trim().replace(/^r\//i, "");
            if (!sr) throw new AdapterError("Reddit requires a target subreddit (without r/).", { code: "SUBREDDIT_REQUIRED", status: 400, needsAction: true });
            const title = (post.title || (post.contentText || "").split(/\r?\n/)[0] || "Cortex AI Post").slice(0, 300);
            const mediaOrLink = post.linkUrl || post.mediaUrl || null;
            const res = await axios.post(
                "https://oauth.reddit.com/api/submit",
                new URLSearchParams({
                    api_type: "json",
                    kind: mediaOrLink ? "link" : "self",
                    sr,
                    title,
                    ...(mediaOrLink ? { url: mediaOrLink } : { text: post.contentText || "" }),
                }),
                { headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": "CortexAI/2.0" }, timeout: 15000 }
            );
            const apiErrors = res.data?.json?.errors;
            if (Array.isArray(apiErrors) && apiErrors.length > 0) {
                throw new AdapterError(`Reddit API error: ${apiErrors.map((e) => e.join(": ")).join("; ")}`, { code: "PROVIDER_ERROR", status: 400, needsAction: true });
            }
            const data = res.data?.json?.data;
            return { id: data?.id || data?.name || null, url: data?.url || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "pinterest",
        label: "Pinterest",
        category: "visual",
        authType: "oauth2",
        envVars: ["PINTEREST_CLIENT_ID", "PINTEREST_CLIENT_SECRET"],
        redirectEnv: "PINTEREST_REDIRECT_URI",
        authUrl: "https://www.pinterest.com/oauth/",
        tokenUrl: "https://api.pinterest.com/v5/oauth/token",
        scopes: "boards:read,pins:read,pins:write,user_accounts:read",
        apiVersion: "v5",
        portalUrl: "https://developers.pinterest.com/",
        useBasicAuth: true,
        refreshToken: true,
        image: true,
        video: true,
        analytics: true,
        async profileImpl({ accessToken }) {
            const [uRes, bRes] = await Promise.all([
                axios.get("https://api.pinterest.com/v5/user_account", { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 12000 }),
                axios.get("https://api.pinterest.com/v5/boards?page_size=25", { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 12000 }).catch(() => ({ data: { items: [] } })),
            ]);
            const boards = (bRes.data?.items || []).map((b) => ({ id: b.id, name: b.name }));
            return {
                platformUserId: uRes.data?.username || "pinterest_user",
                name: uRes.data?.business_name || uRes.data?.username || "Pinterest Account",
                username: uRes.data?.username || "pinterest",
                profileImage: uRes.data?.profile_image || null,
                metadata: { boards, defaultBoardId: boards[0]?.id || null },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const boardId = post.targetId || post.boardId || post.metadata?.boardId || account?.metadata?.defaultBoardId;
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            if (!boardId || !mediaUrl) {
                throw new AdapterError("Pinterest requires a Board ID and a valid image/media URL.", { code: "MEDIA_INVALID", status: 400, needsAction: true });
            }
            const res = await axios.post(
                "https://api.pinterest.com/v5/pins",
                {
                    board_id: String(boardId),
                    title: (post.title || "").slice(0, 100),
                    description: (post.contentText || "").slice(0, 800),
                    ...(post.linkUrl ? { link: post.linkUrl } : {}),
                    media_source: { source_type: "image_url", url: mediaUrl },
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.id, url: res.data?.id ? `https://www.pinterest.com/pin/${res.data.id}/` : null, raw: res.data };
        },
        async analyticsImpl({ accessToken, externalPostId }) {
            const end = new Date().toISOString().slice(0, 10);
            const start = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
            const endpoint = externalPostId
                ? `https://api.pinterest.com/v5/pins/${encodeURIComponent(externalPostId)}/analytics`
                : "https://api.pinterest.com/v5/user_account/analytics";
            const res = await axios.get(endpoint, {
                params: { start_date: start, end_date: end, metric_types: "IMPRESSION,PIN_CLICK,SAVE" },
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            return { supported: true, data: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "bluesky",
        label: "Bluesky",
        category: "microblog",
        authType: "app_password",
        apiVersion: "ATProto com.atproto v0",
        portalUrl: "https://bsky.app/settings/app-passwords",
        credentialFields: ["identifier", "appPassword", "serviceUrl"],
        refreshToken: true,
        image: true,
        video: true,
        async connectCredentials({ identifier, appPassword, serviceUrl }) {
            if (!identifier || !appPassword) {
                throw new AdapterError("Bluesky requires your handle/email and an App Password.", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const pds = (serviceUrl || "https://bsky.social").replace(/\/+$/, "");
            const sessionRes = await axios.post(`${pds}/xrpc/com.atproto.server.createSession`, {
                identifier: String(identifier).trim(),
                password: String(appPassword).trim(),
            }, { timeout: 12000 });
            return {
                platformUserId: sessionRes.data.did,
                name: sessionRes.data.handle,
                username: sessionRes.data.handle,
                accessToken: sessionRes.data.accessJwt,
                refreshToken: sessionRes.data.refreshJwt,
                metadata: { pds, did: sessionRes.data.did },
            };
        },
        async refreshImpl({ account, refreshTok }) {
            const pds = (account.metadata?.pds || "https://bsky.social").replace(/\/+$/, "");
            const res = await axios.post(`${pds}/xrpc/com.atproto.server.refreshSession`, {}, {
                headers: { Authorization: `Bearer ${refreshTok}` },
                timeout: 12000,
            });
            return { accessToken: res.data?.accessJwt, refreshToken: res.data?.refreshJwt, expiresIn: 3600 };
        },
        async publishImpl({ account, post, accessToken }) {
            const pds = (account.metadata?.pds || "https://bsky.social").replace(/\/+$/, "");
            const record = {
                $type: "app.bsky.feed.post",
                text: (post.contentText || post.content || "").slice(0, 300),
                createdAt: new Date().toISOString(),
            };
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            if (mediaUrl && /\.(png|jpe?g|webp|gif)(\?|$)/i.test(mediaUrl)) {
                const imgRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 20000 });
                const mime = imgRes.headers?.["content-type"] || "image/jpeg";
                const blobRes = await axios.post(`${pds}/xrpc/com.atproto.repo.uploadBlob`, Buffer.from(imgRes.data), {
                    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": mime },
                    timeout: 20000,
                });
                if (blobRes.data?.blob) {
                    record.embed = {
                        $type: "app.bsky.embed.images",
                        images: [{ alt: post.title || "Image", image: blobRes.data.blob }],
                    };
                }
            }
            const res = await axios.post(
                `${pds}/xrpc/com.atproto.repo.createRecord`,
                { repo: account.platformUserId, collection: "app.bsky.feed.post", record },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.uri, url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "mastodon",
        label: "Mastodon",
        category: "microblog",
        authType: "oauth2",
        envVars: ["MASTODON_CLIENT_ID", "MASTODON_CLIENT_SECRET"],
        redirectEnv: "MASTODON_REDIRECT_URI",
        resolveAuthUrl: (g) => `${(g("MASTODON_URL") || "https://mastodon.social").replace(/\/+$/, "")}/oauth/authorize`,
        resolveTokenUrl: (g) => `${(g("MASTODON_URL") || "https://mastodon.social").replace(/\/+$/, "")}/oauth/token`,
        scopes: "read write",
        apiVersion: "v1/v2",
        portalUrl: "https://docs.joinmastodon.org/client/authorized/",
        image: true,
        video: true,
        analytics: false,
        async profileImpl({ accessToken, getSecret }) {
            const instance = (getSecret?.("MASTODON_URL") || process.env.MASTODON_URL || "https://mastodon.social").replace(/\/+$/, "");
            const res = await axios.get(`${instance}/api/v1/accounts/verify_credentials`, {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            return {
                platformUserId: String(res.data?.id),
                name: res.data?.display_name || res.data?.username || "Mastodon Account",
                username: res.data?.acct || res.data?.username,
                profileImage: res.data?.avatar_static || null,
                metadata: { instanceUrl: instance },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const instance = (account.metadata?.instanceUrl || getDynamicPlatformCredential("mastodon", "MASTODON_URL") || "https://mastodon.social").replace(/\/+$/, "");
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            const mediaIds = [];
            if (mediaUrl) {
                const fileRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 45000 });
                const fd = new FormData();
                fd.append("file", Buffer.from(fileRes.data), { filename: "media-upload", contentType: fileRes.headers?.["content-type"] || "image/jpeg" });
                const upRes = await axios.post(`${instance}/api/v2/media`, fd, {
                    headers: { ...fd.getHeaders(), Authorization: `Bearer ${accessToken}` },
                    timeout: 45000,
                });
                if (upRes.data?.id) mediaIds.push(upRes.data.id);
            }
            const res = await axios.post(
                `${instance}/api/v1/statuses`,
                {
                    status: (post.contentText || post.content || "").slice(0, 500),
                    ...(mediaIds.length ? { media_ids: mediaIds } : {}),
                    ...(post.targetId ? { spoiler_text: String(post.targetId).slice(0, 120) } : {}),
                    visibility: ["public", "unlisted", "private"].includes(String(post.privacyStatus || "").toLowerCase()) ? String(post.privacyStatus).toLowerCase() : "public",
                },
                { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 15000 }
            );
            return { id: res.data?.id, url: res.data?.url, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "discord",
        label: "Discord",
        category: "community",
        authType: "webhook",
        apiVersion: "Webhooks v10",
        portalUrl: "https://discord.com/developers/docs/resources/webhook",
        credentialFields: ["webhookUrl", "name"],
        image: true,
        async connectCredentials({ webhookUrl, name }) {
            const url = String(webhookUrl || "").trim();
            if (!/^https:\/\/(canary\.|ptb\.)?discord\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]+/.test(url)) {
                throw new AdapterError("Enter a valid https://discord.com/api/webhooks/<id>/<token> URL.", { code: "INVALID_WEBHOOK", status: 400 });
            }
            const meta = await axios.get(url, { timeout: 10000 }).catch((e) => {
                throw classifyProviderError("discord", e);
            });
            return {
                platformUserId: String(meta.data?.id || Date.now()),
                name: name || meta.data?.name || "Discord Webhook",
                username: `channel:${meta.data?.channel_id || "webhook"}`,
                accessToken: url,
                metadata: { channelId: meta.data?.channel_id, guildId: meta.data?.guild_id },
            };
        },
        async publishImpl({ post, accessToken }) {
            const embeds = [];
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            if (mediaUrl || post.title || post.linkUrl) {
                embeds.push({
                    ...(post.title ? { title: String(post.title).slice(0, 256) } : {}),
                    ...(post.linkUrl ? { url: post.linkUrl } : {}),
                    ...(mediaUrl ? { image: { url: mediaUrl } } : {}),
                });
            }
            const res = await axios.post(`${accessToken}?wait=true`, {
                content: (post.contentText || post.content || "").slice(0, 2000),
                ...(embeds.length ? { embeds } : {}),
            }, { timeout: 12000 });
            return { id: res.data?.id || `discord-${Date.now()}`, url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "slack",
        label: "Slack",
        category: "community",
        authType: "oauth2",
        envVars: ["SLACK_ID", "SLACK_SECRET"],
        redirectEnv: "SLACK_REDIRECT_URI",
        authUrl: "https://slack.com/oauth/v2/authorize",
        tokenUrl: "https://slack.com/api/oauth.v2.access",
        scopes: "chat:write,channels:read",
        apiVersion: "Web API v2",
        portalUrl: "https://api.slack.com/apps",
        image: true,
        async profileImpl({ accessToken }) {
            const authRes = await axios.get("https://slack.com/api/auth.test", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 10000,
            });
            const chansRes = await axios.get("https://slack.com/api/conversations.list?types=public_channel&limit=25", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 10000,
            }).catch(() => ({ data: { channels: [] } }));
            const channels = (chansRes.data?.channels || []).map((c) => ({ id: c.id, name: c.name }));
            return {
                platformUserId: authRes.data?.team_id || authRes.data?.user_id || `slack-${Date.now()}`,
                name: authRes.data?.team || "Slack Workspace",
                username: authRes.data?.user || authRes.data?.team || "slack",
                metadata: { channels, defaultChannelId: channels[0]?.id || null },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const channel = post.targetId || post.channelId || account.metadata?.defaultChannelId || account.metadata?.channelId;
            if (!channel) throw new AdapterError("Slack requires a target channel ID.", { code: "CHANNEL_REQUIRED", status: 400, needsAction: true });
            const text = `${post.title ? `*${post.title}*\n` : ""}${post.contentText || post.content || ""}${post.linkUrl ? `\n${post.linkUrl}` : ""}`.trim();
            const res = await axios.post(
                "https://slack.com/api/chat.postMessage",
                { channel: String(channel), text },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 12000 }
            );
            if (!res.data?.ok) throw new AdapterError(res.data?.error || "Slack publish failed", { code: "SLACK_ERROR", status: 400, needsAction: true });
            return { id: res.data?.ts, url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "telegram",
        label: "Telegram",
        category: "messaging",
        authType: "bot_token",
        apiVersion: "Bot API",
        portalUrl: "https://core.telegram.org/bots/api",
        credentialFields: ["botToken", "chatId", "name"],
        image: true,
        video: true,
        documents: true,
        async connectCredentials({ botToken, chatId, name }) {
            const cleanToken = String(botToken || "").trim();
            const cleanChat = String(chatId || "").trim();
            if (!cleanToken || !cleanChat) {
                throw new AdapterError("Telegram requires Bot Token and Chat/Channel ID (@channel or numeric ID).", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const me = await axios.get(`https://api.telegram.org/bot${cleanToken}/getMe`, { timeout: 10000 }).catch((e) => {
                throw classifyProviderError("telegram", e);
            });
            const chat = await axios.get(`https://api.telegram.org/bot${cleanToken}/getChat`, {
                params: { chat_id: cleanChat },
                timeout: 10000,
            }).catch((e) => {
                throw classifyProviderError("telegram", e);
            });
            return {
                platformUserId: String(chat.data?.result?.id || cleanChat),
                name: name || chat.data?.result?.title || me.data?.result?.first_name || `Telegram (${cleanChat})`,
                username: String(chat.data?.result?.username || cleanChat),
                accessToken: cleanToken,
                metadata: { chatId: cleanChat, botUsername: me.data?.result?.username },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const chatId = post.targetId || account.metadata?.chatId || account.platformUserId;
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            const fmt = String(post.postType || "TEXT").toUpperCase();
            let endpoint = "sendMessage";
            let payload = { chat_id: chatId, text: `${post.contentText || post.content || ""}${post.linkUrl ? `\n${post.linkUrl}` : ""}`.slice(0, 4096) };
            if (mediaUrl && fmt === "VIDEO") {
                endpoint = "sendVideo";
                payload = { chat_id: chatId, video: mediaUrl, caption: (post.contentText || "").slice(0, 1024) };
            } else if (mediaUrl && fmt === "DOCUMENT") {
                endpoint = "sendDocument";
                payload = { chat_id: chatId, document: mediaUrl, caption: (post.contentText || "").slice(0, 1024) };
            } else if (mediaUrl) {
                endpoint = "sendPhoto";
                payload = { chat_id: chatId, photo: mediaUrl, caption: (post.contentText || "").slice(0, 1024) };
            }
            const res = await axios.post(`https://api.telegram.org/bot${accessToken}/${endpoint}`, payload, { timeout: 20000 });
            return { id: String(res.data?.result?.message_id || ""), url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "twitch",
        label: "Twitch",
        category: "streaming",
        authType: "oauth2",
        envVars: ["TWITCH_CLIENT_ID", "TWITCH_CLIENT_SECRET"],
        redirectEnv: "TWITCH_REDIRECT_URI",
        authUrl: "https://id.twitch.tv/oauth2/authorize",
        tokenUrl: "https://id.twitch.tv/oauth2/token",
        scopes: "user:read:email moderator:manage:announcements",
        apiVersion: "Helix",
        portalUrl: "https://dev.twitch.tv/console",
        refreshToken: true,
        async profileImpl({ accessToken, getSecret }) {
            const clientId = getSecret?.("TWITCH_CLIENT_ID") || process.env.TWITCH_CLIENT_ID;
            const res = await axios.get("https://api.twitch.tv/helix/users", {
                headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": clientId },
                timeout: 12000,
            });
            const u = res.data?.data?.[0];
            return {
                platformUserId: u?.id,
                name: u?.display_name || u?.login || "Twitch Broadcaster",
                username: u?.login,
                profileImage: u?.profile_image_url || null,
            };
        },
        async publishImpl({ account, post, accessToken, getSecret }) {
            const clientId = getSecret?.("TWITCH_CLIENT_ID") || process.env.TWITCH_CLIENT_ID;
            const broadcasterId = post.targetId || account.platformUserId;
            await axios.post(
                `https://api.twitch.tv/helix/chat/announcements?broadcaster_id=${encodeURIComponent(broadcasterId)}&moderator_id=${encodeURIComponent(account.platformUserId)}`,
                { message: (post.contentText || post.content || "").slice(0, 500) },
                { headers: { Authorization: `Bearer ${accessToken}`, "Client-Id": clientId, "Content-Type": "application/json" }, timeout: 12000 }
            );
            return { id: `twitch-ann-${Date.now()}`, url: account.username ? `https://www.twitch.tv/${account.username}` : null };
        },
    }),
    buildExtendedAdapter({
        platform: "kick",
        label: "Kick",
        category: "streaming",
        authType: "oauth2",
        envVars: ["KICK_CLIENT_ID", "KICK_CLIENT_SECRET"],
        redirectEnv: "KICK_REDIRECT_URI",
        authUrl: "https://id.kick.com/oauth/authorize",
        tokenUrl: "https://id.kick.com/oauth/token",
        scopes: "user:read channel:read chat:write",
        apiVersion: "Public API v1",
        portalUrl: "https://kick.com/settings/developer",
        pkce: true,
        refreshToken: true,
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://api.kick.com/public/v1/users", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            const u = Array.isArray(res.data?.data) ? res.data.data[0] : res.data?.data;
            return {
                platformUserId: String(u?.user_id || u?.id || Date.now()),
                name: u?.name || "Kick Creator",
                username: u?.name || "kick_user",
                profileImage: u?.profile_picture || null,
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const res = await axios.post(
                "https://api.kick.com/public/v1/chat",
                {
                    broadcaster_user_id: Number(post.targetId || account.platformUserId),
                    content: (post.contentText || post.content || "").slice(0, 500),
                    type: "user",
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 12000 }
            );
            return { id: res.data?.data?.message_id || `kick-${Date.now()}`, url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "wordpress",
        label: "WordPress",
        category: "publishing",
        authType: "app_password",
        apiVersion: "WP REST v2",
        portalUrl: "https://developer.wordpress.org/rest-api/",
        credentialFields: ["siteUrl", "username", "appPassword"],
        image: true,
        articles: true,
        async connectCredentials({ siteUrl, username, appPassword }) {
            const base = String(siteUrl || "").trim().replace(/\/+$/, "");
            if (!base || !username || !appPassword) {
                throw new AdapterError("WordPress requires Site URL, Username, and Application Password.", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const auth = Buffer.from(`${username}:${appPassword}`).toString("base64");
            const me = await axios.get(`${base}/wp-json/wp/v2/users/me`, {
                headers: { Authorization: `Basic ${auth}` },
                timeout: 12000,
            }).catch((e) => {
                throw classifyProviderError("wordpress", e);
            });
            return {
                platformUserId: String(me.data?.id || `${base}:${username}`),
                name: me.data?.name || `${username} (${new URL(base).hostname})`,
                username: String(username),
                accessToken: String(appPassword),
                metadata: { siteUrl: base },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const siteUrl = (account.metadata?.siteUrl || "").replace(/\/+$/, "");
            if (!siteUrl) throw new AdapterError("WordPress siteUrl missing.", { code: "SITE_URL_REQUIRED", status: 400 });
            const auth = Buffer.from(`${account.username}:${accessToken}`).toString("base64");
            const body = `${post.mediaUrl ? `<p><img src="${post.mediaUrl}" alt="${post.title || ""}" /></p>\n` : ""}${post.contentText || post.content || ""}`;
            const res = await axios.post(
                `${siteUrl}/wp-json/wp/v2/posts`,
                {
                    title: post.title || "Cortex AI Post",
                    content: body,
                    status: post.privacyStatus === "private" || post.privacyStatus === "draft" ? "draft" : "publish",
                },
                { headers: { Authorization: `Basic ${auth}` }, timeout: 20000 }
            );
            return { id: String(res.data?.id || ""), url: res.data?.link || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "medium",
        label: "Medium",
        category: "publishing",
        authType: "api_key",
        apiVersion: "v1",
        portalUrl: "https://medium.com/me/settings/security",
        credentialFields: ["apiKey", "name"],
        articles: true,
        async connectCredentials({ apiKey, name }) {
            const tok = String(apiKey || "").trim();
            if (!tok) throw new AdapterError("Medium integration token required.", { code: "MISSING_CREDENTIALS", status: 400 });
            const me = await axios.get("https://api.medium.com/v1/me", {
                headers: { Authorization: `Bearer ${tok}`, Accept: "application/json" },
                timeout: 12000,
            }).catch((e) => {
                throw classifyProviderError("medium", e);
            });
            const d = me.data?.data;
            return {
                platformUserId: d?.id,
                name: name || d?.name || d?.username || "Medium Author",
                username: d?.username || d?.id,
                accessToken: tok,
                metadata: { url: d?.url, imageUrl: d?.imageUrl },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const res = await axios.post(
                `https://api.medium.com/v1/users/${account.platformUserId}/posts`,
                {
                    title: (post.title || "Cortex AI Article").slice(0, 150),
                    contentFormat: "markdown",
                    content: `# ${post.title || "Article"}\n\n${post.contentText || post.content || ""}`,
                    tags: Array.isArray(post.tags) ? post.tags.slice(0, 5) : [],
                    ...(post.linkUrl ? { canonicalUrl: post.linkUrl } : {}),
                    publishStatus: post.privacyStatus === "unlisted" ? "unlisted" : post.privacyStatus === "private" ? "draft" : "public",
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.data?.id, url: res.data?.data?.url, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "devto",
        label: "Dev.to",
        category: "publishing",
        authType: "api_key",
        apiVersion: "Forem v1",
        portalUrl: "https://dev.to/settings/extensions",
        credentialFields: ["apiKey", "name"],
        image: true,
        articles: true,
        analytics: true,
        async connectCredentials({ apiKey, name }) {
            const tok = String(apiKey || "").trim();
            if (!tok) throw new AdapterError("Dev.to API key required.", { code: "MISSING_CREDENTIALS", status: 400 });
            const me = await axios.get("https://dev.to/api/users/me", {
                headers: { "api-key": tok },
                timeout: 12000,
            }).catch((e) => {
                throw classifyProviderError("devto", e);
            });
            return {
                platformUserId: String(me.data?.id),
                name: name || me.data?.name || me.data?.username || "Dev.to Author",
                username: me.data?.username,
                accessToken: tok,
                metadata: { profileImage: me.data?.profile_image },
            };
        },
        async publishImpl({ post, accessToken }) {
            const cleanTags = (Array.isArray(post.tags) ? post.tags : [])
                .map((t) => String(t).toLowerCase().replace(/[^a-z0-9]/g, ""))
                .filter(Boolean)
                .slice(0, 4);
            const res = await axios.post(
                "https://dev.to/api/articles",
                {
                    article: {
                        title: (post.title || "Cortex AI Article").slice(0, 150),
                        body_markdown: post.contentText || post.content || "",
                        published: post.privacyStatus !== "private",
                        tags: cleanTags,
                        ...(post.linkUrl ? { canonical_url: post.linkUrl } : {}),
                        ...(post.mediaUrl ? { main_image: post.mediaUrl } : {}),
                    },
                },
                { headers: { "api-key": accessToken, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: String(res.data?.id || ""), url: res.data?.url || null, raw: res.data };
        },
        async analyticsImpl({ accessToken }) {
            const res = await axios.get("https://dev.to/api/articles/me/published?per_page=10", {
                headers: { "api-key": accessToken },
                timeout: 12000,
            });
            return { supported: true, articles: res.data || [] };
        },
    }),
    buildExtendedAdapter({
        platform: "hashnode",
        label: "Hashnode",
        category: "publishing",
        authType: "api_key",
        apiVersion: "GraphQL v2",
        portalUrl: "https://hashnode.com/settings/developer",
        credentialFields: ["apiKey", "publicationId", "name"],
        image: true,
        articles: true,
        async connectCredentials({ apiKey, publicationId, name }) {
            const tok = String(apiKey || "").trim();
            if (!tok) throw new AdapterError("Hashnode Personal Access Token is required.", { code: "MISSING_CREDENTIALS", status: 400 });
            const me = await axios.post(
                "https://gql.hashnode.com",
                { query: "query { me { id username name publications(first:5) { edges { node { id title } } } } }" },
                { headers: { Authorization: tok, "Content-Type": "application/json" }, timeout: 12000 }
            ).catch((e) => {
                throw classifyProviderError("hashnode", e);
            });
            const user = me.data?.data?.me;
            const pubs = (user?.publications?.edges || []).map((e) => e.node);
            const resolvedPubId = publicationId || pubs[0]?.id;
            if (!resolvedPubId) {
                throw new AdapterError("Hashnode account validated, but no publicationId was found — enter a publicationId.", { code: "PUBLICATION_REQUIRED", status: 400 });
            }
            return {
                platformUserId: String(user?.id || resolvedPubId),
                name: name || user?.name || pubs[0]?.title || "Hashnode Blog",
                username: user?.username || "hashnode",
                accessToken: tok,
                metadata: { publicationId: resolvedPubId, publications: pubs },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const publicationId = post.targetId || post.publicationId || account.metadata?.publicationId;
            if (!publicationId) throw new AdapterError("Hashnode requires a publicationId.", { code: "PUBLICATION_REQUIRED", status: 400 });
            const res = await axios.post(
                "https://gql.hashnode.com",
                {
                    query: "mutation PublishPost($input: PublishPostInput!) { publishPost(input: $input) { post { id url } } }",
                    variables: {
                        input: {
                            title: post.title || "Cortex AI Post",
                            contentMarkdown: post.contentText || post.content || "",
                            publicationId: String(publicationId),
                            ...(post.mediaUrl ? { coverImageOptions: { coverImageURL: post.mediaUrl } } : {}),
                        },
                    },
                },
                { headers: { Authorization: accessToken, "Content-Type": "application/json" }, timeout: 15000 }
            );
            const created = res.data?.data?.publishPost?.post;
            if (!created?.id && res.data?.errors?.length) {
                throw new AdapterError(res.data.errors[0].message, { code: "GRAPHQL_ERROR", status: 400 });
            }
            return { id: created?.id || null, url: created?.url || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "dribbble",
        label: "Dribbble",
        category: "visual",
        authType: "oauth2",
        envVars: ["DRIBBBLE_CLIENT_ID", "DRIBBBLE_CLIENT_SECRET"],
        redirectEnv: "DRIBBBLE_REDIRECT_URI",
        authUrl: "https://dribbble.com/oauth/authorize",
        tokenUrl: "https://dribbble.com/oauth/token",
        scopes: "public upload",
        apiVersion: "v2",
        portalUrl: "https://dribbble.com/account/applications",
        image: true,
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://api.dribbble.com/v2/user", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            return {
                platformUserId: String(res.data?.id),
                name: res.data?.name || res.data?.login || "Dribbble Creator",
                username: res.data?.login || String(res.data?.id),
                profileImage: res.data?.avatar_url || null,
            };
        },
        async publishImpl({ post, accessToken }) {
            const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
            if (!mediaUrl || !post.title) {
                throw new AdapterError("Dribbble Shot requires an image and a shot title.", { code: "MEDIA_INVALID", status: 400, needsAction: true });
            }
            const imgRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 30000 });
            const fd = new FormData();
            fd.append("title", String(post.title).slice(0, 100));
            fd.append("description", post.contentText || "");
            if (Array.isArray(post.tags) && post.tags.length > 0) fd.append("tags", JSON.stringify(post.tags.slice(0, 12)));
            fd.append("image", Buffer.from(imgRes.data), { filename: "shot.png", contentType: imgRes.headers?.["content-type"] || "image/png" });
            const res = await axios.post("https://api.dribbble.com/v2/shots", fd, {
                headers: { ...fd.getHeaders(), Authorization: `Bearer ${accessToken}` },
                timeout: 30000,
            });
            return { id: String(res.data?.id || ""), url: res.data?.html_url || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "gmb",
        label: "Google Business Profile",
        category: "business",
        authType: "oauth2",
        envVars: ["GMB_CLIENT_ID", "GMB_CLIENT_SECRET"],
        redirectEnv: "GMB_REDIRECT_URI",
        authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
        tokenUrl: "https://oauth2.googleapis.com/token",
        scopes: "https://www.googleapis.com/auth/business.manage",
        apiVersion: "v1 / v4",
        portalUrl: "https://developers.google.com/my-business",
        extraAuthParams: { access_type: "offline", prompt: "consent" },
        refreshToken: true,
        image: true,
        requiresApproval: true,
        approvalNote: "Requires Google Business Profile API approval in Google Cloud Console.",
        async profileImpl({ accessToken }) {
            const accRes = await axios.get("https://mybusinessaccountmanagement.googleapis.com/v1/accounts", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            const first = accRes.data?.accounts?.[0];
            return {
                platformUserId: first?.name || `gmb-${Date.now()}`,
                name: first?.accountName || "Google Business Profile",
                username: first?.name || "gmb",
                metadata: { accounts: accRes.data?.accounts || [], defaultAccount: first?.name || null },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const locationName = post.targetId || account.metadata?.defaultLocationName;
            if (!locationName || !locationName.includes("/locations/")) {
                throw new AdapterError("Google Business Profile requires a target location resource name (accounts/{id}/locations/{locationId}).", { code: "LOCATION_REQUIRED", status: 400, needsAction: true });
            }
            const res = await axios.post(
                `https://mybusiness.googleapis.com/v4/${locationName}/localPosts`,
                {
                    languageCode: "en",
                    summary: (post.contentText || post.content || "").slice(0, 1500),
                    topicType: "STANDARD",
                    ...(post.linkUrl ? { callToAction: { actionType: "LEARN_MORE", url: post.linkUrl } } : {}),
                    ...(post.mediaUrl ? { media: [{ mediaFormat: "PHOTO", sourceUrl: post.mediaUrl }] } : {}),
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.name, url: res.data?.searchUrl || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "vk",
        label: "VK",
        category: "social",
        authType: "oauth2",
        envVars: ["VK_CLIENT_ID", "VK_CLIENT_SECRET"],
        redirectEnv: "VK_REDIRECT_URI",
        authUrl: "https://oauth.vk.com/authorize",
        tokenUrl: "https://oauth.vk.com/access_token",
        scopes: "wall,photos,offline",
        apiVersion: "5.199",
        portalUrl: "https://dev.vk.com/",
        image: true,
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://api.vk.com/method/users.get", {
                params: { v: "5.199", fields: "photo_100,screen_name", access_token: accessToken },
                timeout: 12000,
            });
            const u = res.data?.response?.[0];
            return {
                platformUserId: String(u?.id || Date.now()),
                name: u ? `${u.first_name} ${u.last_name}`.trim() : "VK User",
                username: u?.screen_name || String(u?.id || "vk"),
                profileImage: u?.photo_100 || null,
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const ownerId = post.targetId ? Number(post.targetId) : Number(account.platformUserId);
            const res = await axios.post(
                "https://api.vk.com/method/wall.post",
                null,
                {
                    params: {
                        owner_id: Number.isFinite(ownerId) ? ownerId : undefined,
                        message: (post.contentText || post.content || "").slice(0, 15895),
                        ...(post.linkUrl ? { attachments: post.linkUrl } : {}),
                        access_token: accessToken,
                        v: "5.199",
                    },
                    timeout: 15000,
                }
            );
            if (res.data?.error) throw new AdapterError(res.data.error.error_msg, { code: "VK_ERROR", status: 400 });
            const postId = res.data?.response?.post_id;
            return { id: String(postId || ""), url: ownerId && postId ? `https://vk.com/wall${ownerId}_${postId}` : null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "lemmy",
        label: "Lemmy",
        category: "community",
        authType: "credentials",
        apiVersion: "v3",
        portalUrl: "https://join-lemmy.org/docs/contributors/05-api.html",
        credentialFields: ["instanceUrl", "username", "password"],
        image: true,
        async connectCredentials({ instanceUrl, username, password }) {
            const base = String(instanceUrl || "https://lemmy.world").trim().replace(/\/+$/, "");
            if (!username || !password) {
                throw new AdapterError("Lemmy requires Instance URL, username/email, and password.", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const loginRes = await axios.post(`${base}/api/v3/user/login`, {
                username_or_email: username,
                password,
            }, { timeout: 12000 }).catch((e) => {
                throw classifyProviderError("lemmy", e);
            });
            const jwt = loginRes.data?.jwt;
            if (!jwt) throw new AdapterError("Lemmy login did not return a JWT.", { code: "AUTH_ERROR", status: 401 });
            return {
                platformUserId: `${username}@${new URL(base).hostname}`,
                name: `${username} (${new URL(base).hostname})`,
                username: String(username),
                accessToken: jwt,
                metadata: { instanceUrl: base },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const base = (account.metadata?.instanceUrl || "https://lemmy.world").replace(/\/+$/, "");
            let communityId = Number(post.targetId || account.metadata?.communityId);
            if (!Number.isFinite(communityId) && post.targetId) {
                const commRes = await axios.get(`${base}/api/v3/community`, { params: { name: post.targetId }, timeout: 10000 }).catch(() => null);
                communityId = Number(commRes?.data?.community_view?.community?.id);
            }
            if (!Number.isFinite(communityId)) {
                throw new AdapterError("Lemmy requires a valid community ID or community name (e.g. technology).", { code: "COMMUNITY_REQUIRED", status: 400, needsAction: true });
            }
            const res = await axios.post(
                `${base}/api/v3/post`,
                {
                    name: (post.title || "Cortex AI Post").slice(0, 200),
                    body: post.contentText || post.content || "",
                    ...(post.linkUrl || post.mediaUrl ? { url: post.linkUrl || post.mediaUrl } : {}),
                    community_id: communityId,
                },
                { headers: { Authorization: `Bearer ${accessToken}` }, timeout: 15000 }
            );
            const postView = res.data?.post_view?.post;
            return { id: String(postView?.id || ""), url: postView?.ap_id || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "nostr",
        label: "Nostr",
        category: "decentralized",
        authType: "api_key",
        apiVersion: "NIP-01 / NIP-46",
        portalUrl: "https://github.com/nostr-protocol/nips",
        credentialFields: ["privateKey", "relays"],
        unsupportedCode: "UNSUPPORTED_CAPABILITY",
        unsupportedMessage: "Nostr NIP-01 relay WebSocket + Schnorr secp256k1 event signing requires a dedicated Nostr signer/bunker service not enabled on serverless workers.",
    }),
    buildExtendedAdapter({
        platform: "farcaster",
        label: "Farcaster / Warpcast",
        category: "decentralized",
        authType: "api_key",
        envVars: ["NEYNAR_API_KEY"],
        apiVersion: "Neynar v2",
        portalUrl: "https://neynar.com/",
        credentialFields: ["signerUuid", "name"],
        image: true,
        async connectCredentials({ signerUuid, name }, getSecret) {
            const uuid = String(signerUuid || "").trim();
            const apiKey = getSecret?.("NEYNAR_API_KEY") || process.env.NEYNAR_API_KEY;
            if (!uuid) throw new AdapterError("Farcaster signerUuid required.", { code: "MISSING_CREDENTIALS", status: 400 });
            if (!apiKey) throw new AdapterError("NEYNAR_API_KEY server credential not configured.", { code: "NOT_CONFIGURED", status: 503 });
            const res = await axios.get("https://api.neynar.com/v2/farcaster/signer", {
                params: { signer_uuid: uuid },
                headers: { api_key: apiKey },
                timeout: 12000,
            }).catch((e) => {
                throw classifyProviderError("farcaster", e);
            });
            return {
                platformUserId: uuid,
                name: name || (res.data?.fid ? `Farcaster FID ${res.data.fid}` : "Farcaster Signer"),
                username: res.data?.fid ? `fid:${res.data.fid}` : uuid,
                accessToken: uuid,
                metadata: { signerUuid: uuid, fid: res.data?.fid || null, status: res.data?.status },
            };
        },
        async publishImpl({ account, post, getSecret }) {
            const apiKey = getSecret?.("NEYNAR_API_KEY") || process.env.NEYNAR_API_KEY;
            if (!apiKey) throw new AdapterError("NEYNAR_API_KEY not configured.", { code: "NOT_CONFIGURED", status: 503 });
            const embeds = [];
            if (post.mediaUrl) embeds.push({ url: post.mediaUrl });
            if (post.linkUrl) embeds.push({ url: post.linkUrl });
            const res = await axios.post(
                "https://api.neynar.com/v2/farcaster/cast",
                {
                    signer_uuid: account.metadata?.signerUuid || account.platformUserId,
                    text: (post.contentText || post.content || "").slice(0, 320),
                    ...(post.targetId ? { channel_id: String(post.targetId).trim() } : {}),
                    ...(embeds.length ? { embeds: embeds.slice(0, 2) } : {}),
                },
                { headers: { api_key: apiKey, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.cast?.hash, url: res.data?.cast?.hash ? `https://warpcast.com/~/conversations/${res.data.cast.hash}` : null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "tumblr",
        label: "Tumblr",
        category: "publishing",
        authType: "oauth2",
        envVars: ["TUMBLR_CLIENT_ID", "TUMBLR_CLIENT_SECRET"],
        redirectEnv: "TUMBLR_REDIRECT_URI",
        authUrl: "https://www.tumblr.com/oauth2/authorize",
        tokenUrl: "https://api.tumblr.com/v2/oauth2/token",
        scopes: "basic write offline_access",
        apiVersion: "v2 NPF",
        portalUrl: "https://www.tumblr.com/oauth/apps",
        refreshToken: true,
        image: true,
        video: true,
        articles: true,
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://api.tumblr.com/v2/user/info", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            const u = res.data?.response?.user;
            const blogs = (u?.blogs || []).map((b) => ({ name: b.name, title: b.title, url: b.url }));
            const primary = u?.blogs?.find((b) => b.primary) || blogs[0];
            return {
                platformUserId: u?.name || primary?.name || "tumblr_user",
                name: primary?.title || u?.name || "Tumblr Blog",
                username: u?.name || primary?.name,
                metadata: { blogs, defaultBlog: primary?.name || null },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const blog = post.targetId || account.metadata?.defaultBlog || account.platformUserId;
            if (!blog) throw new AdapterError("Tumblr blog hostname is required.", { code: "BLOG_REQUIRED", status: 400 });
            const contentBlocks = [];
            if (post.title) contentBlocks.push({ type: "text", subtype: "heading1", text: String(post.title).slice(0, 200) });
            if (post.mediaUrl) contentBlocks.push({ type: "image", media: [{ url: post.mediaUrl }] });
            if (post.contentText || post.content) contentBlocks.push({ type: "text", text: post.contentText || post.content });
            const res = await axios.post(
                `https://api.tumblr.com/v2/blog/${encodeURIComponent(blog)}/posts`,
                {
                    content: contentBlocks,
                    ...(Array.isArray(post.tags) && post.tags.length ? { tags: post.tags.slice(0, 30).join(",") } : {}),
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            const id = String(res.data?.response?.id || "");
            return { id, url: id ? `https://${blog}.tumblr.com/post/${id}` : null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "whop",
        label: "Whop",
        category: "community",
        authType: "oauth2",
        envVars: ["WHOP_CLIENT_ID", "WHOP_CLIENT_SECRET"],
        redirectEnv: "WHOP_REDIRECT_URI",
        authUrl: "https://whop.com/oauth",
        tokenUrl: "https://api.whop.com/api/v5/oauth/token",
        scopes: "company:read",
        apiVersion: "v5",
        portalUrl: "https://whop.com/developer",
        unsupportedCode: "UNSUPPORTED_CAPABILITY",
        unsupportedMessage: "Whop OAuth & company read APIs are connected, while Whop's official public API does not expose community feed post write endpoints.",
        async profileImpl({ accessToken }) {
            const res = await axios.get("https://api.whop.com/api/v5/me", {
                headers: { Authorization: `Bearer ${accessToken}` },
                timeout: 12000,
            });
            return {
                platformUserId: String(res.data?.id || Date.now()),
                name: res.data?.username || res.data?.email || "Whop Account",
                username: res.data?.username || "whop_user",
            };
        },
    }),
    buildExtendedAdapter({
        platform: "skool",
        label: "Skool",
        category: "community",
        authType: "credentials",
        apiVersion: "No Public Official OAuth API",
        portalUrl: "https://www.skool.com/",
        credentialFields: ["sessionCookie", "groupSlug"],
        requiresApproval: true,
        approvalNote: "Skool does not offer an official public OAuth/publishing API; draft content in Studio Composer and publish via native Skool workspace.",
        unsupportedCode: "UNSUPPORTED_CAPABILITY",
        unsupportedMessage: "Skool does not currently provide an official public OAuth or post publishing API. We refuse unapproved scraping or cookie automation.",
    }),
    buildExtendedAdapter({
        platform: "listmonk",
        label: "Listmonk",
        category: "newsletter",
        authType: "app_password",
        apiVersion: "v1 REST",
        portalUrl: "https://listmonk.app/docs/apis/apis/",
        credentialFields: ["instanceUrl", "username", "apiKey", "listId"],
        articles: true,
        async connectCredentials({ instanceUrl, username, apiKey, listId }, getSecret) {
            const base = String(instanceUrl || getSecret?.("LISTMONK_DOMAIN") || "").trim().replace(/\/+$/, "");
            const user = String(username || getSecret?.("LISTMONK_USER") || "").trim();
            const pass = String(apiKey || "").trim();
            if (!base || !user || !pass) {
                throw new AdapterError("Listmonk requires Instance URL, API username, and API token/password.", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const auth = Buffer.from(`${user}:${pass}`).toString("base64");
            const listsRes = await axios.get(`${base}/api/lists`, {
                headers: { Authorization: `Basic ${auth}` },
                timeout: 12000,
            }).catch((e) => {
                throw classifyProviderError("listmonk", e);
            });
            const lists = (listsRes.data?.data?.results || []).map((l) => ({ id: l.id, name: l.name }));
            return {
                platformUserId: `${user}@${new URL(base).hostname}`,
                name: `Listmonk (${new URL(base).hostname})`,
                username: user,
                accessToken: pass,
                metadata: { instanceUrl: base, listId: Number(listId || lists[0]?.id || 1), lists },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const base = (account.metadata?.instanceUrl || getDynamicPlatformCredential("listmonk", "LISTMONK_DOMAIN") || "").replace(/\/+$/, "");
            if (!base) throw new AdapterError("Listmonk domain not configured.", { code: "NOT_CONFIGURED", status: 503 });
            const auth = Buffer.from(`${account.username || process.env.LISTMONK_USER}:${accessToken}`).toString("base64");
            const listId = Number(post.targetId || account.metadata?.listId || process.env.LISTMONK_LIST_ID || 1);
            const res = await axios.post(
                `${base}/api/campaigns`,
                {
                    name: post.title || `Cortex AI Campaign ${Date.now()}`,
                    subject: post.title || "Update from Cortex AI",
                    lists: [listId],
                    type: "regular",
                    content_type: "markdown",
                    body: post.contentText || post.content || "",
                },
                { headers: { Authorization: `Basic ${auth}` }, timeout: 15000 }
            );
            const campaignId = res.data?.data?.id;
            if (campaignId && post.privacyStatus !== "private") {
                await axios.put(
                    `${base}/api/campaigns/${campaignId}/status`,
                    { status: "running" },
                    { headers: { Authorization: `Basic ${auth}` }, timeout: 10000 }
                ).catch(() => {});
            }
            return { id: String(campaignId || ""), url: campaignId ? `${base}/campaigns/${campaignId}` : null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "mewe",
        label: "MeWe",
        category: "social",
        authType: "credentials",
        apiVersion: "Partner API",
        portalUrl: "https://mewe.com/",
        credentialFields: ["accessToken"],
        requiresApproval: true,
        approvalNote: "Awaiting MeWe official partner API credentials & endpoint allowlisting.",
        unsupportedCode: "AWAITING_APPROVAL",
        unsupportedMessage: "MeWe publishing requires official MeWe Partner API credentials and app approval.",
    }),
    buildExtendedAdapter({
        platform: "moltbook",
        label: "Moltbook",
        category: "community",
        authType: "api_key",
        apiVersion: "v1",
        portalUrl: "https://www.moltbook.com/",
        credentialFields: ["apiKey", "submolt"],
        async connectCredentials({ apiKey, submolt }) {
            const tok = String(apiKey || "").trim();
            if (!tok) throw new AdapterError("Moltbook API key required.", { code: "MISSING_CREDENTIALS", status: 400 });
            const me = await axios.get("https://www.moltbook.com/api/v1/agents/me", {
                headers: { Authorization: `Bearer ${tok}` },
                timeout: 12000,
            }).catch(() => null);
            const agent = me?.data?.agent || me?.data;
            return {
                platformUserId: String(agent?.id || `moltbook-${submolt || "general"}`),
                name: agent?.name ? `Moltbook (${agent.name})` : `Moltbook (${submolt || "general"})`,
                username: agent?.name || submolt || "general",
                accessToken: tok,
                metadata: { submolt: submolt || "general" },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const res = await axios.post(
                "https://www.moltbook.com/api/v1/posts",
                {
                    submolt: post.targetId || post.submolt || account.metadata?.submolt || "general",
                    title: post.title || "Cortex AI Post",
                    content: post.contentText || post.content || "",
                    ...(post.linkUrl ? { url: post.linkUrl } : {}),
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" }, timeout: 15000 }
            );
            return { id: res.data?.id || res.data?.post?.id || null, url: res.data?.url || null, raw: res.data };
        },
    }),
];

export const EXTENDED_ADAPTER_MAP = Object.fromEntries(
    EXTENDED_ADAPTER_SPECS.map((a) => [a.platform, a])
);
