import bcrypt from "bcryptjs";
import User from "../models/user.model.js";
import Post from "../models/post.model.js";
import PostHistory from "../models/postHistory.model.js";
import AILog from "../models/aiLog.model.js";
import Session from "../models/session.model.js";
import SocialAccount from "../models/socialAccount.model.js";
import Preference from "../models/preference.model.js";
import { resolveWorkspaceOwnerId, ROLES } from "../lib/rbac.js";
import { getUsageSummary } from "../services/quota.service.js";
import { logAudit } from "../services/audit.service.js";
import { isValidTimeZone } from "../utils/timezone.js";

const OPS_LIMITS = {
    LINKEDIN: { DAILY_POSTS: 25, MIN_INTERVAL_MINUTES: 15 },
    X: { DAILY_POSTS: 25, MIN_INTERVAL_MINUTES: 5 },
    FACEBOOK: { DAILY_POSTS: 25, MIN_INTERVAL_MINUTES: 10 },
    INSTAGRAM: { DAILY_POSTS: 25, MIN_INTERVAL_MINUTES: 15 }
};

// GET /api/user/limits?platform=linkedin
export const getUserLimits = async (req, res) => {
    try {
        const userId = req.userId;
        const platform = (req.query.platform || "linkedin").toLowerCase();
        const platformKey = platform.toUpperCase();

        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);

        // Daily post count from PostHistory and Post
        const historyCount = await PostHistory.countDocuments({
            userId,
            platform,
            postedAt: { $gte: todayStart, $lte: todayEnd },
            status: "PUBLISHED"
        });

        const todayPosts = await Post.countDocuments({
            userId,
            createdAt: { $gte: todayStart, $lte: todayEnd }
        });

        // AI Calls count today
        const todayAiCalls = await AILog.countDocuments({
            userId: userId.toString(),
            createdAt: { $gte: todayStart, $lte: todayEnd }
        });

        const dailyCount = Math.max(historyCount, todayPosts);
        const limit = OPS_LIMITS[platformKey]?.DAILY_POSTS || 25;
        const minInterval = OPS_LIMITS[platformKey]?.MIN_INTERVAL_MINUTES || 10;

        const lastPost = await PostHistory.findOne({
            userId,
            platform
        }).sort({ postedAt: -1 }).lean();

        let nextPostAvailableAt = now;
        let isRateLimited = false;

        if (lastPost && lastPost.postedAt) {
            const postedDate = new Date(lastPost.postedAt);
            const nextAllowed = new Date(postedDate.getTime() + minInterval * 60000);
            if (now < nextAllowed) {
                isRateLimited = true;
                nextPostAvailableAt = nextAllowed;
            }
        }

        const ownerId = resolveWorkspaceOwnerId(req.user || { _id: userId });
        const summary = await getUsageSummary(ownerId).catch(() => null);
        const monthlyPostsLimit = summary?.unlimitedPosts ? null : (summary?.limits?.postsPerMonth ?? limit);
        const monthlyAiLimit = summary?.unlimitedAi ? null : (summary?.limits?.aiCallsPerMonth ?? 100);

        res.status(200).json({
            success: true,
            plan: summary?.plan || "free",
            unlimitedPosts: Boolean(summary?.unlimitedPosts),
            unlimitedAi: Boolean(summary?.unlimitedAi),
            postsToday: summary?.unlimitedPosts ? (summary?.usage?.postsPublished || dailyCount) : (summary?.usage?.postsPublished ?? dailyCount),
            postsLimit: summary?.unlimitedPosts ? -1 : (monthlyPostsLimit ?? limit),
            aiCallsToday: summary?.usage?.aiCalls ?? todayAiCalls,
            aiCallsLimit: summary?.unlimitedAi ? -1 : (monthlyAiLimit ?? 100),
            usageSummary: summary,
            limits: {
                platform,
                used: dailyCount,
                limit,
                percentage: Math.min(100, Math.round((dailyCount / limit) * 100)),
                isRateLimited,
                nextPostAvailableAt: nextPostAvailableAt.toISOString(),
                exhausted: summary?.unlimitedPosts ? false : (monthlyPostsLimit ? (summary?.usage?.postsPublished || 0) >= monthlyPostsLimit : dailyCount >= limit)
            }
        });
    } catch (error) {
        console.error("[User Limits Error]:", error);
        res.status(500).json({ success: false, message: "Failed to fetch limits", error: error.message });
    }
};

// GET /api/user/profile
export const getUserProfile = async (req, res) => {
    try {
        const user = await User.findById(req.userId).select("-password").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found" });
        res.status(200).json({ success: true, user });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// PATCH /api/user/profile
export const updateUserProfile = async (req, res) => {
    try {
        const allowed = {};
        if (typeof req.body?.name === "string" && req.body.name.trim()) allowed.name = req.body.name.trim();
        if (typeof req.body?.bio === "string") allowed.bio = req.body.bio.trim().slice(0, 500);
        if (typeof req.body?.timezone === "string") {
            const tz = req.body.timezone.trim();
            if (!isValidTimeZone(tz)) {
                return res.status(400).json({ success: false, message: `Invalid IANA timezone "${tz}".` });
            }
            allowed.timezone = tz;
        }
        const user = await User.findByIdAndUpdate(req.userId, { $set: allowed }, { new: true }).select("-password").lean();
        if (!user) return res.status(404).json({ success: false, message: "User not found" });
        res.status(200).json({ success: true, user });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// DELETE /api/user/account
export const deleteOwnAccount = async (req, res) => {
    try {
        const user = await User.findById(req.userId);
        if (!user) return res.status(404).json({ success: false, message: "User not found" });
        if (user.role === ROLES.SUPER_ADMIN) {
            return res.status(403).json({
                success: false,
                code: "SELF_DELETE_FORBIDDEN",
                message: "A Super Admin cannot delete their own account.",
            });
        }
        if (user.password) {
            const password = String(req.body?.password || "");
            const valid = password ? await bcrypt.compare(password, user.password) : false;
            if (!valid) {
                return res.status(401).json({ success: false, message: "Current password is required to delete your account." });
            }
        }
        await Promise.all([
            Session.deleteMany({ userId: user._id }),
            SocialAccount.deleteMany({ userId: String(user._id) }),
            Preference.deleteMany({ userId: user._id }),
        ]);
        await logAudit({ req, action: "user.self_delete", resourceType: "user", resourceId: user._id });
        await User.deleteOne({ _id: user._id });
        res.status(200).json({ success: true, message: "Account and connected credentials deleted." });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
