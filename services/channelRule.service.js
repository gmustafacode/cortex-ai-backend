import ChannelRule from "../models/channelRule.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";

/**
 * Resolves enabled ChannelRules matching a workspace + platform + optional socialAccountId
 * and returns formatted content/approval/retry/daily-cap directives.
 */
export const evaluateChannelRules = async ({
    workspaceOwnerId,
    platform,
    socialAccountId = null,
    contentText = "",
}) => {
    const plat = String(platform || "all").toLowerCase();
    const rules = await ChannelRule.find({
        workspaceOwnerId: String(workspaceOwnerId),
        enabled: true,
        platform: { $in: ["all", plat] },
    })
        .sort({ createdAt: 1 })
        .lean()
        .catch(() => []);

    const matching = rules.filter((r) => {
        if (!r.socialAccountId) return true;
        return socialAccountId && String(r.socialAccountId) === String(socialAccountId);
    });

    if (matching.length === 0) {
        return {
            matchedRuleIds: [],
            contentText,
            requireApproval: false,
            maxRetries: null,
            dailyCapExceeded: false,
            dailyCapReason: null,
        };
    }

    let nextContent = String(contentText || "");
    let requireApproval = false;
    let maxRetries = null;
    let dailyCapExceeded = false;
    let dailyCapReason = null;

    for (const rule of matching) {
        if (rule.requireApproval) requireApproval = true;
        if (typeof rule.retryPolicy?.maxRetries === "number") {
            maxRetries = rule.retryPolicy.maxRetries;
        }
        if (rule.captionPrefix && !nextContent.startsWith(rule.captionPrefix)) {
            nextContent = `${rule.captionPrefix}\n${nextContent}`.trim();
        }
        if (rule.captionSuffix && !nextContent.endsWith(rule.captionSuffix)) {
            nextContent = `${nextContent}\n${rule.captionSuffix}`.trim();
        }
        if (Array.isArray(rule.defaultHashtags) && rule.defaultHashtags.length > 0) {
            const tagsToAdd = rule.defaultHashtags
                .map((h) => (String(h).startsWith("#") ? String(h) : `#${h}`).trim())
                .filter((h) => h.length > 1 && !nextContent.toLowerCase().includes(h.toLowerCase()));
            if (tagsToAdd.length > 0) {
                nextContent = `${nextContent}\n\n${tagsToAdd.join(" ")}`.trim();
            }
        }
        if (typeof rule.maxPostsPerDay === "number" && rule.maxPostsPerDay > 0) {
            const dayStart = new Date();
            dayStart.setUTCHours(0, 0, 0, 0);
            const countToday = await ScheduledPost.countDocuments({
                workspaceOwnerId: String(workspaceOwnerId),
                platform: plat,
                createdAt: { $gte: dayStart },
                status: { $nin: ["cancelled", "failed"] },
            }).catch(() => 0);
            if (countToday >= rule.maxPostsPerDay) {
                dailyCapExceeded = true;
                dailyCapReason = `Channel rule "${rule.name}" limits ${plat} to ${rule.maxPostsPerDay} post(s) per day (${countToday} already queued/published today).`;
            }
        }
    }

    return {
        matchedRuleIds: matching.map((r) => String(r._id)),
        contentText: nextContent,
        requireApproval,
        maxRetries,
        dailyCapExceeded,
        dailyCapReason,
    };
};
