import axios from "axios";
import SocialAccount from "../models/socialAccount.model.js";
import User from "../models/user.model.js";
import { encrypt, decrypt, isEncrypted } from "../utils/encryption.js";
import { publishLinkedInVideo } from "../controllers/linkedin/videoPost.controller.js";
import { getLinkedInVersion } from "../controllers/linkedin/helpers.js";
import { checkPlatformPublishAccess, isPlatformActive } from "../middleware/platformAccess.js";
import { getAdapter } from "../integrations/registry.js";
import PublishingLog from "../models/publishingLog.model.js";
import { isPlatformAllowedForWorkspace } from "./quota.service.js";
import {
    buildPlatformPostUrl,
    getFacebookApiVersion,
    normalizePlatformId,
} from "../utils/platformCatalog.js";
import {
    AdapterError,
    classifyProviderError,
    resolveAccountAccessToken,
    resolveAccountRefreshToken,
} from "../integrations/adapter.interface.js";

/**
 * Unified publishing dispatcher for all Cortex AI platforms (core 7 + extended).
 * Enforces global platform freeze/deactivation, plan gating, workspace platform restrictions,
 * explicit platform identity (no silent LinkedIn default), and records PublishingLog entries.
 */
export const publishPost = async (post) => {
    const rawPlatform = normalizePlatformId(post.platform);
    if (!rawPlatform || rawPlatform === "general") {
        throw new AdapterError("Destination platform is required for publishing.", {
            code: "PLATFORM_REQUIRED",
            status: 400,
            retryable: false,
            needsAction: true,
        });
    }
    const platform = rawPlatform;
    const userDoc = post.userId
        ? await User.findById(post.userId).select("role disabledPlatforms allowedPlatforms workspaceOwnerId").lean().catch(() => null)
        : null;
    const workspaceOwnerId = String(post.workspaceOwnerId || userDoc?.workspaceOwnerId || post.userId || "unknown");

    const active = await isPlatformActive(platform);
    const accessCheck = await checkPlatformPublishAccess({
        platform,
        user: userDoc,
        workspaceOwnerId: workspaceOwnerId === "unknown" ? null : workspaceOwnerId,
        bypassSuperAdmin: false,
    });

    if (!active || !accessCheck.allowed) {
        await PublishingLog.create({
            workspaceOwnerId,
            userId: String(post.userId || "unknown"),
            postId: post._id ? String(post._id) : null,
            platform,
            status: "skipped_frozen",
            errorCode: accessCheck.code || "PLATFORM_MAINTENANCE",
            errorMessage: accessCheck.message,
        }).catch(() => {});
        throw new AdapterError(accessCheck.message, {
            code: accessCheck.code || "PLATFORM_MAINTENANCE",
            status: accessCheck.status || 503,
            retryable: false,
            needsAction: accessCheck.policy?.scheduledPolicy === "block",
            policy: accessCheck.policy?.scheduledPolicy || "pause",
        });
    }

    if (post.userId) {
        const platCheck = await isPlatformAllowedForWorkspace(String(post.workspaceOwnerId || post.userId), platform).catch(() => ({ allowed: true }));
        if (!platCheck.allowed) {
            throw new AdapterError(platCheck.reason, {
                code: "PLATFORM_DISABLED_FOR_WORKSPACE",
                status: 403,
                retryable: false,
                needsAction: true,
            });
        }
    }

    let account = null;
    const accountReference = post.socialAccountId;
    const accountId = accountReference?._id || (typeof accountReference === "string" ? accountReference : null);

    if (accountId && post.userId) {
        account = await SocialAccount.findOne({ _id: accountId, userId: String(post.userId) });
        // Prevent accidentally publishing a YouTube post using a LinkedIn account if mismatched
        if (account && normalizePlatformId(account.platform) !== platform) {
            account = null;
        }
    }
    if (!account && post.userId) {
        const uid = String(post.userId);
        account = await SocialAccount.findOne({
            userId: { $in: [uid, post.userId] },
            platform,
            isConnected: true,
        }).sort({ updatedAt: -1 });

        if (!account) {
            account = await SocialAccount.findOne({
                userId: { $in: [uid, post.userId] },
                platform,
                status: "active",
            }).sort({ updatedAt: -1 });
        }
    }

    if (!account) {
        throw new AdapterError(`No connected ${platform} social account found for this user.`, {
            code: "ACCOUNT_NOT_CONNECTED",
            status: 404,
            retryable: false,
            needsAction: true,
        });
    }

    post.socialAccountId = account;
    if (post.canonicalPayload && typeof post.canonicalPayload === "object") {
        // Guarantee approved canonical payload is sent verbatim without silent post-approval alteration
        const cp = post.canonicalPayload;
        if (cp.contentText) post.contentText = cp.contentText;
        if (cp.title !== undefined) post.title = cp.title;
        if (cp.description !== undefined) post.description = cp.description;
        if (Array.isArray(cp.tags)) post.tags = cp.tags;
        if (cp.linkUrl !== undefined) post.linkUrl = cp.linkUrl;
        if (cp.targetId !== undefined) post.targetId = cp.targetId;
        if (Array.isArray(cp.mediaUrls) && cp.mediaUrls.length > 0) {
            post.mediaUrls = cp.mediaUrls;
            post.mediaUrl = cp.mediaUrls[0];
        }
        if (cp.coverUrl !== undefined) post.coverUrl = cp.coverUrl;
        if (cp.privacyStatus) post.privacyStatus = cp.privacyStatus;
        if (cp.postType) post.postType = cp.postType;
        if (typeof cp.isShort === "boolean") post.isShort = cp.isShort;
    }
    const accessToken = resolveAccountAccessToken(account);
    if (!accessToken && platform !== "facebook") {
        throw new AdapterError(`Missing access token for ${platform}. Please reconnect the account.`, {
            code: "AUTH_EXPIRED",
            status: 401,
            retryable: false,
            needsAction: true,
        });
    }

    const adapter = getAdapter(platform);
    let result;
    if (adapter) {
        result = await adapter.publish({ account, post, accessToken });
    } else {
        switch (platform) {
            case "linkedin":
                result = await publishToLinkedIn(account, post, accessToken);
                break;
            case "facebook":
                result = await publishToFacebook(account, post, accessToken);
                break;
            case "x":
                result = await publishToX(account, post, accessToken);
                break;
            case "instagram":
                result = await publishToInstagram(account, post, accessToken);
                break;
            default:
                throw new AdapterError(`Platform ${platform} is not supported.`, {
                    code: "UNSUPPORTED_PLATFORM",
                    status: 400,
                    needsAction: true,
                });
        }
    }

    const externalId = result?.id || null;
    if (!externalId) {
        throw new AdapterError(`${platform} did not return a valid publication ID.`, {
            code: "NO_EXTERNAL_ID",
            status: 502,
            retryable: true,
        });
    }

    const url = result?.url || buildPlatformPostUrl(platform, externalId, {
        isShort: result?.isShort ?? post.isShort,
        postType: post.postType,
    });

    await PublishingLog.create({
        workspaceOwnerId,
        userId: String(post.userId || "unknown"),
        postId: post._id ? String(post._id) : null,
        platform,
        status: "published",
        externalPostId: externalId,
    }).catch(() => {});

    return {
        ...result,
        id: externalId,
        url,
        platform,
    };
};

export const publishToLinkedIn = async (account, post, accessToken) => {
    try {
        const defaultPersonUrn = account.platformUserId.startsWith("urn:li:")
            ? account.platformUserId
            : `urn:li:person:${account.platformUserId}`;
        const requestedTarget = typeof post.targetId === "string" ? post.targetId.trim() : "";
        const author = requestedTarget && requestedTarget.startsWith("urn:li:")
            ? requestedTarget
            : defaultPersonUrn;
        const version = getLinkedInVersion();
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        const postType = String(post.postType || "TEXT").toUpperCase();
        const commentary = post.contentText || post.content || "";
        const headers = {
            Authorization: `Bearer ${accessToken}`,
            "LinkedIn-Version": version,
            "X-Restli-Protocol-Version": "2.0.0",
            "Content-Type": "application/json",
        };

        if (postType === "VIDEO" && mediaUrl) {
            const vidRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 180000 });
            const buffer = Buffer.from(vidRes.data);
            const title = post.title || "Video";
            const videoResult = await publishLinkedInVideo({
                author,
                accessToken,
                version,
                commentary,
                title,
                buffer,
                size: buffer.length,
            });
            return { id: videoResult.postId, videoUrn: videoResult.videoUrn };
        }

        if (postType === "IMAGE" && mediaUrl) {
            const imgRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 60000 });
            const buffer = Buffer.from(imgRes.data);
            const contentType = imgRes.headers?.["content-type"] || "image/jpeg";
            const initRes = await axios.post(
                "https://api.linkedin.com/rest/images?action=initializeUpload",
                { initializeUploadRequest: { owner: author } },
                { headers }
            );
            const uploadUrl = initRes.data?.value?.uploadUrl;
            const imageUrn = initRes.data?.value?.image;
            if (!uploadUrl || !imageUrn) {
                throw new AdapterError("LinkedIn image upload initialization failed.", { retryable: true });
            }
            await axios.put(uploadUrl, buffer, {
                headers: { "Content-Type": contentType },
                maxBodyLength: Infinity,
            });
            const postRes = await axios.post(
                "https://api.linkedin.com/rest/posts",
                {
                    author,
                    commentary,
                    visibility: "PUBLIC",
                    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
                    content: { media: { id: imageUrn, title: post.title || "Image" } },
                    lifecycleState: "PUBLISHED",
                },
                { headers }
            );
            return { id: postRes.headers["x-restli-id"] || postRes.data?.id };
        }

        if (postType === "DOCUMENT" && mediaUrl) {
            const docRes = await axios.get(mediaUrl, { responseType: "arraybuffer", timeout: 90000 });
            const buffer = Buffer.from(docRes.data);
            const contentType = docRes.headers?.["content-type"] || "application/pdf";
            const initRes = await axios.post(
                "https://api.linkedin.com/rest/documents?action=initializeUpload",
                { initializeUploadRequest: { owner: author } },
                { headers }
            );
            const uploadUrl = initRes.data?.value?.uploadUrl;
            const documentUrn = initRes.data?.value?.document;
            if (!uploadUrl || !documentUrn) {
                throw new AdapterError("LinkedIn document upload initialization failed.", { retryable: true });
            }
            await axios.put(uploadUrl, buffer, {
                headers: { "Content-Type": contentType },
                maxBodyLength: Infinity,
            });
            const postRes = await axios.post(
                "https://api.linkedin.com/rest/posts",
                {
                    author,
                    commentary,
                    visibility: "PUBLIC",
                    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
                    content: { media: { id: documentUrn, title: post.title || "Shared Document" } },
                    lifecycleState: "PUBLISHED",
                },
                { headers }
            );
            return { id: postRes.headers["x-restli-id"] || postRes.data?.id };
        }

        const payload = {
            author,
            commentary,
            visibility: "PUBLIC",
            distribution: {
                feedDistribution: "MAIN_FEED",
                targetEntities: [],
                thirdPartyDistributionChannels: [],
            },
            lifecycleState: "PUBLISHED",
        };

        if (post.linkUrl || post.articleUrl) {
            payload.content = {
                article: {
                    source: post.linkUrl || post.articleUrl,
                    title: post.title || post.linkTitle || "Article",
                    description: post.description || post.linkDescription || commentary,
                },
            };
        }

        const response = await axios.post("https://api.linkedin.com/rest/posts", payload, { headers });
        return { id: response.headers["x-restli-id"] || response.data?.id };
    } catch (err) {
        if (err instanceof AdapterError) throw err;
        throw classifyProviderError("linkedin", err);
    }
};

export const publishToFacebook = async (account, post) => {
    try {
        const apiVersion = getFacebookApiVersion();
        const graphUrl = `https://graph.facebook.com/${apiVersion}`;
        const pages = account.metadata?.pages || [];
        if (pages.length === 0) {
            throw new AdapterError(
                "No Facebook Page connected. Sync a Facebook Page in Connected Accounts before publishing.",
                { code: "NO_PAGE_CONNECTED", status: 400, needsAction: true }
            );
        }

        const targetPageId = post.targetId;
        const page = targetPageId ? pages.find((p) => p.id === targetPageId) || pages[0] : pages[0];
        const rawPageToken = page?.encryptedAccessToken || page?.access_token;
        if (!rawPageToken) {
            throw new AdapterError(`Page access token missing for "${page?.name || page?.id}"`, {
                code: "AUTH_EXPIRED",
                status: 401,
                needsAction: true,
            });
        }
        const pageAccessToken = isEncrypted(rawPageToken) ? decrypt(rawPageToken) : rawPageToken;
        const pageId = page.id;
        const message = post.contentText || post.content || "";
        const mediaUrl = post.mediaUrl || post.mediaUrls?.[0];
        const postType = String(post.postType || "TEXT").toUpperCase();

        if (postType === "REEL" && mediaUrl) {
            // Official Facebook Reels Publishing API (3-phase: start -> hosted upload -> finish)
            const startRes = await axios.post(`${graphUrl}/${pageId}/video_reels`, null, {
                params: { upload_phase: "start", access_token: pageAccessToken },
            });
            const videoId = startRes.data?.video_id;
            const uploadUrl = startRes.data?.upload_url;
            if (!videoId || !uploadUrl) {
                throw new AdapterError("Facebook Reels start phase did not return video_id/upload_url.", { retryable: true });
            }
            await axios.post(uploadUrl, null, {
                headers: {
                    Authorization: `OAuth ${pageAccessToken}`,
                    file_url: mediaUrl,
                },
            });
            const finishRes = await axios.post(`${graphUrl}/${pageId}/video_reels`, null, {
                params: {
                    upload_phase: "finish",
                    video_id: videoId,
                    video_state: "PUBLISHED",
                    description: message,
                    access_token: pageAccessToken,
                },
            });
            return { id: finishRes.data?.post_id || videoId, pageName: page.name };
        }
        if (postType === "IMAGE" && mediaUrl) {
            const response = await axios.post(`${graphUrl}/${pageId}/photos`, null, {
                params: { url: mediaUrl, caption: message, access_token: pageAccessToken },
            });
            return { id: response.data?.post_id || response.data?.id, pageName: page.name };
        }
        if (postType === "VIDEO" && mediaUrl) {
            const params = { file_url: mediaUrl, description: message, access_token: pageAccessToken };
            if (post.title) params.title = post.title;
            const response = await axios.post(`${graphUrl}/${pageId}/videos`, null, { params });
            return { id: response.data?.id, pageName: page.name };
        }
        if (post.linkUrl || post.articleUrl) {
            const response = await axios.post(`${graphUrl}/${pageId}/feed`, null, {
                params: { message, link: post.linkUrl || post.articleUrl, access_token: pageAccessToken },
            });
            return { id: response.data?.id, pageName: page.name };
        }
        const response = await axios.post(`${graphUrl}/${pageId}/feed`, null, {
            params: { message, access_token: pageAccessToken },
        });
        return { id: response.data?.id, pageName: page.name };
    } catch (err) {
        if (err instanceof AdapterError) throw err;
        throw classifyProviderError("facebook", err);
    }
};

const publishToX = async (account, post, currentAccessToken) => {
    try {
        let accessToken = currentAccessToken;
        if (account?.tokenExpiresAt && new Date(account.tokenExpiresAt).getTime() - Date.now() < 120_000) {
            const refreshTok = resolveAccountRefreshToken(account);
            if (refreshTok && process.env.X_CLIENT_ID) {
                try {
                    const basicAuth = Buffer.from(`${process.env.X_CLIENT_ID}:${process.env.X_CLIENT_SECRET || ""}`).toString("base64");
                    const tokRes = await axios.post(
                        "https://api.twitter.com/2/oauth2/token",
                        new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshTok }),
                        { headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: `Basic ${basicAuth}` } }
                    );
                    if (tokRes.data?.access_token) {
                        accessToken = tokRes.data.access_token;
                        account.encryptedAccessToken = encrypt(accessToken);
                        if (tokRes.data.refresh_token) account.encryptedRefreshToken = encrypt(tokRes.data.refresh_token);
                        if (tokRes.data.expires_in) account.tokenExpiresAt = new Date(Date.now() + Number(tokRes.data.expires_in) * 1000);
                        await account.save().catch(() => {});
                    }
                } catch { /* fallback to current token */ }
            }
        }
        const text = (post.contentText || post.content || "").slice(0, 280);
        const response = await axios.post(
            "https://api.twitter.com/2/tweets",
            { text },
            {
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    "Content-Type": "application/json",
                },
            }
        );
        return { id: response.data?.data?.id };
    } catch (err) {
        throw classifyProviderError("x", err);
    }
};

async function waitForInstagramContainer(graphUrl, containerId, accessToken, maxAttempts = 12) {
    for (let i = 0; i < maxAttempts; i++) {
        const res = await axios.get(`${graphUrl}/${containerId}`, {
            params: { fields: "status_code,status", access_token: accessToken },
        });
        const statusCode = res.data?.status_code;
        if (statusCode === "FINISHED") return true;
        if (statusCode === "ERROR" || statusCode === "EXPIRED") {
            throw new AdapterError(`Instagram container processing failed: ${res.data?.status || statusCode}`, {
                code: "MEDIA_PROCESSING_FAILED",
                needsAction: true,
            });
        }
        await new Promise((r) => setTimeout(r, 2500));
    }
    return false;
}

export const publishToInstagram = async (account, post, accessToken) => {
    try {
        const apiVersion = process.env.INSTAGRAM_API_VERSION || "v22.0";
        const graphUrl = `https://graph.facebook.com/${apiVersion}`;
        const mediaUrls = Array.isArray(post.mediaUrls) && post.mediaUrls.length > 0
            ? post.mediaUrls
            : (post.mediaUrl ? [post.mediaUrl] : []);
        const postType = String(post.postType || "IMAGE").toUpperCase();

        if (mediaUrls.length === 0) {
            throw new AdapterError("Instagram requires at least one image or video URL.", {
                code: "MEDIA_INVALID",
                status: 400,
                needsAction: true,
            });
        }

        let containerId;
        if (postType === "CAROUSEL" && mediaUrls.length >= 2) {
            const childIds = [];
            for (const url of mediaUrls.slice(0, 10)) {
                const isVideo = /\.(mp4|mov|webm)(\?|$)/i.test(url);
                const child = await axios.post(`${graphUrl}/${account.platformUserId}/media`, null, {
                    params: {
                        ...(isVideo ? { media_type: "VIDEO", video_url: url } : { image_url: url }),
                        is_carousel_item: true,
                        access_token: accessToken,
                    },
                });
                if (!child.data?.id) {
                    throw new AdapterError("Instagram carousel child container ID missing.", { retryable: true });
                }
                if (isVideo) {
                    await waitForInstagramContainer(graphUrl, child.data.id, accessToken);
                }
                childIds.push(child.data.id);
            }
            const carouselRes = await axios.post(`${graphUrl}/${account.platformUserId}/media`, null, {
                params: {
                    media_type: "CAROUSEL",
                    children: childIds.join(","),
                    caption: post.contentText || "",
                    access_token: accessToken,
                },
            });
            containerId = carouselRes.data?.id;
        } else if (postType === "VIDEO" || postType === "REEL") {
            const params = {
                media_type: "REELS",
                video_url: mediaUrls[0],
                caption: post.contentText || "",
                share_to_feed: post.shareToFeed !== false,
                access_token: accessToken,
            };
            if (post.coverUrl) params.cover_url = post.coverUrl;
            if (typeof post.coverTimestampMs === "number" && post.coverTimestampMs > 0) {
                params.thumb_offset = Math.round(post.coverTimestampMs);
            }
            const res = await axios.post(`${graphUrl}/${account.platformUserId}/media`, null, { params });
            containerId = res.data?.id;
        } else {
            const res = await axios.post(`${graphUrl}/${account.platformUserId}/media`, null, {
                params: {
                    image_url: mediaUrls[0],
                    caption: post.contentText || "",
                    access_token: accessToken,
                },
            });
            containerId = res.data?.id;
        }

        if (!containerId) {
            throw new AdapterError("Instagram container ID not received.", { retryable: true });
        }

        if (postType === "VIDEO" || postType === "REEL" || postType === "CAROUSEL") {
            await waitForInstagramContainer(graphUrl, containerId, accessToken);
        }

        const publishRes = await axios.post(`${graphUrl}/${account.platformUserId}/media_publish`, null, {
            params: { creation_id: containerId, access_token: accessToken },
        });
        return { id: publishRes.data?.id };
    } catch (err) {
        if (err instanceof AdapterError) throw err;
        throw classifyProviderError("instagram", err);
    }
};
