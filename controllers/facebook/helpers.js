import SocialAccount from "../../models/socialAccount.model.js";
import Post from "../../models/post.model.js";
import User from "../../models/user.model.js";
import { decrypt, isEncrypted } from "../../utils/encryption.js";
import { resolveAccountAccessToken } from "../../integrations/adapter.interface.js";

/**
 * Resolves the authenticated Facebook social account from the request.
 */
export async function getFacebookAccount(req) {
    let userId = req.userId?.toString();

    if (!userId) return null;
    const account = await SocialAccount.findOne({ platform: "facebook", userId }).sort({ updatedAt: -1 });

    if (!account) {
        return null;
    }

    const pages = account.metadata?.pages || [];
    const defaultPage = pages.length > 0 ? pages[0] : null;

    return {
        account,
        userId,
        pages,
        defaultPage,
        accessToken: resolveAccountAccessToken(account)
    };
}

/**
 * Extracts the Facebook Page ID and decrypted Page Access Token.
 */
export function getFacebookPageToken(accountData, requestedPageId) {
    const pages = accountData.pages || [];

    if (pages.length === 0) {
        throw new Error(
            "No Facebook Page found for this account. Meta Graph API requires a Facebook Page to publish content. Please create a Facebook Page at https://www.facebook.com/pages/create/ and click 'Sync Facebook Pages' in Connected Accounts."
        );
    }

    let page = null;
    if (requestedPageId) {
        page = pages.find((p) => p.id === requestedPageId);
    }

    if (!page) {
        page = pages[0];
    }

    const rawPageToken = page?.encryptedAccessToken || page?.access_token;
    if (!rawPageToken) {
        throw new Error(`Page Access Token missing for Facebook Page: "${page?.name || requestedPageId}"`);
    }

    const pageAccessToken = isEncrypted(rawPageToken) ? decrypt(rawPageToken) : rawPageToken;

    return {
        pageId: page.id,
        pageAccessToken,
        pageName: page.name
    };
}

/**
 * Records a successfully published Facebook post across Post collection.
 */
export async function recordFacebookPost({
    userId,
    socialAccountId,
    platformPostId,
    postType = "text",
    message,
    mediaUrls = [],
    pageId
}) {
    try {
        if (userId) {
            await Post.create({
                userId,
                socialAccountId,
                platform: "facebook",
                platforms: ["facebook"],
                postType: postType.toUpperCase(),
                contentText: message || "",
                content: message || "",
                mediaUrls: mediaUrls.filter(Boolean),
                targetType: "PAGE",
                targetId: pageId,
                visibility: "PUBLIC",
                status: "published",
                platformPostId,
                publishedAt: new Date()
            });
        }
    } catch (err) {
        console.error("[Facebook DB Record Error]:", err.message);
    }
}

export default {
    getFacebookAccount,
    getFacebookPageToken,
    recordFacebookPost
};
