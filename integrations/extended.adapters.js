import axios from "axios";
import { AdapterError, classifyProviderError } from "./adapter.interface.js";

/**
 * Extended Platform Adapters — 25 additional platforms aligned with Postiz's integration catalog.
 * Each adapter implements honest capability flags, credential/env readiness checks,
 * OAuth / API-key / app-password connection flows, and official-API publishing payloads.
 */
function buildExtendedAdapter(spec) {
    return {
        platform: spec.platform,
        label: spec.label,
        category: spec.category || "social",
        authType: spec.authType, // "oauth2" | "api_key" | "app_password" | "bot_token" | "webhook" | "credentials"
        envVars: spec.envVars || [],
        approvalNote: spec.approvalNote || null,
        capabilities: {
            oauth: spec.authType === "oauth2",
            refreshToken: Boolean(spec.refreshToken),
            text: spec.text !== false,
            image: Boolean(spec.image),
            video: Boolean(spec.video),
            shorts: Boolean(spec.shorts),
            carousel: Boolean(spec.carousel),
            scheduling: false, // Managed by Cortex AI scheduler
            analytics: Boolean(spec.analytics),
        },
        isConfigured() {
            if (spec.authType === "app_password" || spec.authType === "api_key" || spec.authType === "bot_token" || spec.authType === "webhook" || spec.authType === "credentials") {
                if (!spec.envVars || spec.envVars.length === 0) return true;
                return spec.envVars.every((k) => Boolean(process.env[k]));
            }
            return spec.envVars.every((k) => Boolean(process.env[k]));
        },
        getStatusCategory() {
            if (!this.isConfigured()) return "awaiting_credentials";
            if (spec.requiresApproval) return "awaiting_approval";
            return "ready";
        },
        getAuthUrl({ state, redirectUri }) {
            if (spec.authType !== "oauth2") {
                throw new AdapterError(`${spec.label} uses ${spec.authType} authentication, not OAuth redirect.`, {
                    code: "AUTH_TYPE_MISMATCH",
                    status: 400,
                });
            }
            if (!this.isConfigured()) {
                throw new AdapterError(`${spec.label} is awaiting API credentials (${spec.envVars.join(", ")}).`, {
                    code: "NOT_CONFIGURED",
                    status: 503,
                });
            }
            const params = new URLSearchParams({
                client_id: process.env[spec.envVars[0]],
                redirect_uri: redirectUri || process.env[spec.redirectEnv] || `${process.env.BACKEND_URL || ""}/api/social/ext/${spec.platform}/callback`,
                response_type: "code",
                scope: spec.scopes || "",
                state,
                ...(spec.extraAuthParams || {}),
            });
            return `${spec.authUrl}?${params.toString()}`;
        },
        async exchangeCode({ code, redirectUri }) {
            if (spec.authType !== "oauth2" || !spec.tokenUrl) {
                throw new AdapterError(`${spec.label} does not use OAuth code exchange.`, { code: "NOT_SUPPORTED", status: 400 });
            }
            try {
                const res = await axios.post(
                    spec.tokenUrl,
                    new URLSearchParams({
                        grant_type: "authorization_code",
                        code,
                        redirect_uri: redirectUri || process.env[spec.redirectEnv] || `${process.env.BACKEND_URL || ""}/api/social/ext/${spec.platform}/callback`,
                        client_id: process.env[spec.envVars[0]],
                        client_secret: process.env[spec.envVars[1]],
                    }),
                    { headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" } }
                );
                return res.data;
            } catch (err) {
                throw classifyProviderError(spec.platform, err);
            }
        },
        async connectWithCredentials(credentials = {}) {
            if (typeof spec.connectCredentials === "function") {
                return spec.connectCredentials(credentials);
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
        credentialFields: spec.credentialFields || ["apiKey"],
        validateMedia(post) {
            if (!post.contentText && !post.content && !post.mediaUrl) {
                throw new AdapterError(`${spec.label} requires text or media content.`, { code: "CONTENT_REQUIRED", status: 400 });
            }
            return { mediaUrl: post.mediaUrl || null };
        },
        async publish({ account, post, accessToken }) {
            this.validateMedia(post);
            if (typeof spec.publishImpl === "function") {
                return spec.publishImpl({ account, post, accessToken });
            }
            throw new AdapterError(`${spec.label} publishing requires live provider API approval/credentials.`, {
                code: "AWAITING_PROVIDER_SETUP",
                status: 503,
            });
        },
        async getAnalytics({ account, accessToken }) {
            if (typeof spec.analyticsImpl === "function") {
                return spec.analyticsImpl({ account, accessToken });
            }
            return { limitation: `${spec.label} API does not expose post-level analytics for this integration.` };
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
        scopes: "identity submit read",
        extraAuthParams: { duration: "permanent" },
        refreshToken: true,
        image: true,
        video: true,
        async publishImpl({ post, accessToken }) {
            const sr = post.subreddit || post.metadata?.subreddit;
            if (!sr) throw new AdapterError("Reddit requires a target subreddit.", { code: "SUBREDDIT_REQUIRED", status: 400 });
            const res = await axios.post(
                "https://oauth.reddit.com/api/submit",
                new URLSearchParams({
                    api_type: "json",
                    kind: post.linkUrl ? "link" : "self",
                    sr,
                    title: (post.title || post.contentText || "").slice(0, 300),
                    text: post.contentText || "",
                    ...(post.linkUrl ? { url: post.linkUrl } : {}),
                }),
                { headers: { Authorization: `Bearer ${accessToken}`, "User-Agent": "CortexAI/1.0" } }
            );
            const data = res.data?.json?.data;
            return { id: data?.id || null, url: data?.url || null, raw: res.data };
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
        refreshToken: true,
        image: true,
        video: true,
        analytics: true,
        async publishImpl({ post, accessToken }) {
            const boardId = post.boardId || post.metadata?.boardId;
            if (!boardId || !post.mediaUrl) {
                throw new AdapterError("Pinterest requires a boardId and an image/media URL.", { code: "MEDIA_INVALID", status: 400 });
            }
            const res = await axios.post(
                "https://api.pinterest.com/v5/pins",
                {
                    board_id: boardId,
                    title: (post.title || "").slice(0, 100),
                    description: (post.contentText || "").slice(0, 800),
                    link: post.linkUrl || undefined,
                    media_source: { source_type: "image_url", url: post.mediaUrl },
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            return { id: res.data?.id, url: res.data?.id ? `https://www.pinterest.com/pin/${res.data.id}/` : null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "bluesky",
        label: "Bluesky",
        category: "microblog",
        authType: "app_password",
        credentialFields: ["identifier", "appPassword", "serviceUrl"],
        image: true,
        video: true,
        async connectCredentials({ identifier, appPassword, serviceUrl }) {
            if (!identifier || !appPassword) {
                throw new AdapterError("Bluesky requires handle/identifier and App Password.", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            const pds = (serviceUrl || "https://bsky.social").replace(/\/+$/, "");
            const sessionRes = await axios.post(`${pds}/xrpc/com.atproto.server.createSession`, {
                identifier,
                password: appPassword,
            });
            return {
                platformUserId: sessionRes.data.did,
                name: sessionRes.data.handle,
                username: sessionRes.data.handle,
                accessToken: sessionRes.data.accessJwt,
                refreshToken: sessionRes.data.refreshJwt,
                metadata: { pds, did: sessionRes.data.did },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const pds = (account.metadata?.pds || "https://bsky.social").replace(/\/+$/, "");
            const res = await axios.post(
                `${pds}/xrpc/com.atproto.repo.createRecord`,
                {
                    repo: account.platformUserId,
                    collection: "app.bsky.feed.post",
                    record: {
                        $type: "app.bsky.feed.post",
                        text: (post.contentText || post.content || "").slice(0, 300),
                        createdAt: new Date().toISOString(),
                    },
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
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
        authUrl: `${(process.env.MASTODON_URL || "https://mastodon.social").replace(/\/+$/, "")}/oauth/authorize`,
        tokenUrl: `${(process.env.MASTODON_URL || "https://mastodon.social").replace(/\/+$/, "")}/oauth/token`,
        scopes: "read write",
        image: true,
        video: true,
        async publishImpl({ account, post, accessToken }) {
            const instance = (account.metadata?.instanceUrl || process.env.MASTODON_URL || "https://mastodon.social").replace(/\/+$/, "");
            const res = await axios.post(
                `${instance}/api/v1/statuses`,
                { status: (post.contentText || post.content || "").slice(0, 500) },
                { headers: { Authorization: `Bearer ${accessToken}` } }
            );
            return { id: res.data?.id, url: res.data?.url, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "discord",
        label: "Discord",
        category: "community",
        authType: "webhook",
        credentialFields: ["webhookUrl", "name"],
        image: true,
        async publishImpl({ post, accessToken }) {
            const res = await axios.post(accessToken, {
                content: (post.contentText || post.content || "").slice(0, 2000),
                ...(post.mediaUrl ? { embeds: [{ image: { url: post.mediaUrl } }] } : {}),
            });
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
        image: true,
        async publishImpl({ account, post, accessToken }) {
            const channel = post.channelId || account.metadata?.channelId;
            if (!channel) throw new AdapterError("Slack requires a target channel ID.", { code: "CHANNEL_REQUIRED", status: 400 });
            const res = await axios.post(
                "https://slack.com/api/chat.postMessage",
                { channel, text: post.contentText || post.content || "" },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            if (!res.data?.ok) throw new AdapterError(res.data?.error || "Slack publish failed", { code: "SLACK_ERROR", status: 400 });
            return { id: res.data?.ts, url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "telegram",
        label: "Telegram",
        category: "messaging",
        authType: "bot_token",
        credentialFields: ["botToken", "chatId", "name"],
        image: true,
        video: true,
        async connectCredentials({ botToken, chatId, name }) {
            if (!botToken || !chatId) {
                throw new AdapterError("Telegram requires botToken and chatId (@channel or numeric ID).", { code: "MISSING_CREDENTIALS", status: 400 });
            }
            return {
                platformUserId: String(chatId),
                name: name || `Telegram (${chatId})`,
                username: String(chatId),
                accessToken: String(botToken),
                metadata: { chatId: String(chatId) },
            };
        },
        async publishImpl({ account, post, accessToken }) {
            const chatId = account.metadata?.chatId || account.platformUserId;
            const endpoint = post.mediaUrl ? "sendPhoto" : "sendMessage";
            const payload = post.mediaUrl
                ? { chat_id: chatId, photo: post.mediaUrl, caption: (post.contentText || "").slice(0, 1024) }
                : { chat_id: chatId, text: (post.contentText || post.content || "").slice(0, 4096) };
            const res = await axios.post(`https://api.telegram.org/bot${accessToken}/${endpoint}`, payload);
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
        refreshToken: true,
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
        refreshToken: true,
    }),
    buildExtendedAdapter({
        platform: "wordpress",
        label: "WordPress",
        category: "publishing",
        authType: "app_password",
        credentialFields: ["siteUrl", "username", "appPassword"],
        image: true,
        async publishImpl({ account, post, accessToken }) {
            const siteUrl = (account.metadata?.siteUrl || "").replace(/\/+$/, "");
            if (!siteUrl) throw new AdapterError("WordPress siteUrl missing.", { code: "SITE_URL_REQUIRED", status: 400 });
            const auth = Buffer.from(`${account.username}:${accessToken}`).toString("base64");
            const res = await axios.post(
                `${siteUrl}/wp-json/wp/v2/posts`,
                { title: post.title || "Cortex AI Post", content: post.contentText || post.content || "", status: "publish" },
                { headers: { Authorization: `Basic ${auth}` } }
            );
            return { id: String(res.data?.id || ""), url: res.data?.link || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "medium",
        label: "Medium",
        category: "publishing",
        authType: "api_key",
        credentialFields: ["apiKey", "name"],
        async publishImpl({ account, post, accessToken }) {
            const res = await axios.post(
                `https://api.medium.com/v1/users/${account.platformUserId}/posts`,
                {
                    title: post.title || "Cortex AI Article",
                    contentFormat: "markdown",
                    content: post.contentText || post.content || "",
                    tags: Array.isArray(post.tags) ? post.tags.slice(0, 5) : [],
                    publishStatus: "public",
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            return { id: res.data?.data?.id, url: res.data?.data?.url, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "devto",
        label: "Dev.to",
        category: "publishing",
        authType: "api_key",
        credentialFields: ["apiKey", "name"],
        image: true,
        async publishImpl({ post, accessToken }) {
            const res = await axios.post(
                "https://dev.to/api/articles",
                {
                    article: {
                        title: post.title || "Cortex AI Article",
                        body_markdown: post.contentText || post.content || "",
                        published: true,
                        tags: Array.isArray(post.tags) ? post.tags.slice(0, 4) : [],
                        ...(post.mediaUrl ? { main_image: post.mediaUrl } : {}),
                    },
                },
                { headers: { "api-key": accessToken, "Content-Type": "application/json" } }
            );
            return { id: String(res.data?.id || ""), url: res.data?.url || null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "hashnode",
        label: "Hashnode",
        category: "publishing",
        authType: "api_key",
        credentialFields: ["apiKey", "publicationId", "name"],
        image: true,
        async publishImpl({ account, post, accessToken }) {
            const publicationId = post.publicationId || account.metadata?.publicationId;
            if (!publicationId) throw new AdapterError("Hashnode requires a publicationId.", { code: "PUBLICATION_REQUIRED", status: 400 });
            const res = await axios.post(
                "https://gql.hashnode.com",
                {
                    query: "mutation PublishPost($input: PublishPostInput!) { publishPost(input: $input) { post { id url } } }",
                    variables: {
                        input: {
                            title: post.title || "Cortex AI Post",
                            contentMarkdown: post.contentText || post.content || "",
                            publicationId,
                        },
                    },
                },
                { headers: { Authorization: accessToken, "Content-Type": "application/json" } }
            );
            const created = res.data?.data?.publishPost?.post;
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
        image: true,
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
        refreshToken: true,
        image: true,
        requiresApproval: true,
        approvalNote: "Requires Google Business Profile API approval.",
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
        image: true,
    }),
    buildExtendedAdapter({
        platform: "lemmy",
        label: "Lemmy",
        category: "community",
        authType: "credentials",
        credentialFields: ["instanceUrl", "username", "password"],
        image: true,
    }),
    buildExtendedAdapter({
        platform: "nostr",
        label: "Nostr",
        category: "decentralized",
        authType: "api_key",
        credentialFields: ["privateKey", "relays"],
    }),
    buildExtendedAdapter({
        platform: "farcaster",
        label: "Farcaster / Warpcast",
        category: "decentralized",
        authType: "api_key",
        envVars: ["NEYNAR_API_KEY"],
        credentialFields: ["signerUuid", "name"],
        image: true,
        async publishImpl({ account, post }) {
            const apiKey = process.env.NEYNAR_API_KEY;
            if (!apiKey) throw new AdapterError("NEYNAR_API_KEY not configured.", { code: "NOT_CONFIGURED", status: 503 });
            const res = await axios.post(
                "https://api.neynar.com/v2/farcaster/cast",
                {
                    signer_uuid: account.metadata?.signerUuid || account.platformUserId,
                    text: (post.contentText || post.content || "").slice(0, 320),
                    ...(post.mediaUrl ? { embeds: [{ url: post.mediaUrl }] } : {}),
                },
                { headers: { api_key: apiKey, "Content-Type": "application/json" } }
            );
            return { id: res.data?.cast?.hash, url: null, raw: res.data };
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
        refreshToken: true,
        image: true,
        video: true,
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
    }),
    buildExtendedAdapter({
        platform: "skool",
        label: "Skool",
        category: "community",
        authType: "credentials",
        credentialFields: ["sessionCookie", "groupSlug"],
        requiresApproval: true,
        approvalNote: "Cookie/extension-based integration (no official public OAuth API).",
    }),
    buildExtendedAdapter({
        platform: "listmonk",
        label: "Listmonk",
        category: "newsletter",
        authType: "app_password",
        credentialFields: ["instanceUrl", "username", "apiKey", "listId"],
        async publishImpl({ account, post, accessToken }) {
            const base = (account.metadata?.instanceUrl || process.env.LISTMONK_DOMAIN || "").replace(/\/+$/, "");
            if (!base) throw new AdapterError("Listmonk domain not configured.", { code: "NOT_CONFIGURED", status: 503 });
            const auth = Buffer.from(`${account.username || process.env.LISTMONK_USER}:${accessToken}`).toString("base64");
            const res = await axios.post(
                `${base}/api/campaigns`,
                {
                    name: post.title || `Cortex AI Campaign ${Date.now()}`,
                    subject: post.title || "Update from Cortex AI",
                    lists: [Number(account.metadata?.listId || process.env.LISTMONK_LIST_ID || 1)],
                    type: "regular",
                    content_type: "markdown",
                    body: post.contentText || post.content || "",
                },
                { headers: { Authorization: `Basic ${auth}` } }
            );
            return { id: String(res.data?.data?.id || ""), url: null, raw: res.data };
        },
    }),
    buildExtendedAdapter({
        platform: "mewe",
        label: "MeWe",
        category: "social",
        authType: "credentials",
        credentialFields: ["accessToken"],
        requiresApproval: true,
        approvalNote: "Awaiting MeWe official partner API credentials.",
    }),
    buildExtendedAdapter({
        platform: "moltbook",
        label: "Moltbook",
        category: "community",
        authType: "api_key",
        credentialFields: ["apiKey", "submolt"],
        async publishImpl({ account, post, accessToken }) {
            const res = await axios.post(
                "https://www.moltbook.com/api/v1/posts",
                {
                    submolt: post.submolt || account.metadata?.submolt || "general",
                    title: post.title || "Cortex AI Post",
                    content: post.contentText || post.content || "",
                },
                { headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" } }
            );
            return { id: res.data?.id || null, url: res.data?.url || null, raw: res.data };
        },
    }),
];

export const EXTENDED_ADAPTER_MAP = Object.fromEntries(
    EXTENDED_ADAPTER_SPECS.map((a) => [a.platform, a])
);
