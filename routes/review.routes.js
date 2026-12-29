import express from "express";
import ReviewLink from "../models/reviewLink.model.js";
import ScheduledPost from "../models/scheduledPost.model.js";
import { hashToken } from "../utils/encryption.js";
import { logAudit } from "../services/audit.service.js";
import { createNotification } from "../services/notification.service.js";

const router = express.Router();

// Public read-only view for external client approval links (no login required, single opaque token)
router.get("/:token", async (req, res) => {
    try {
        const tokenHash = hashToken(String(req.params.token || ""));
        const link = await ReviewLink.findOne({ tokenHash, expiresAt: { $gt: new Date() } }).lean();
        if (!link) return res.status(404).json({ success: false, message: "Review link is invalid or expired." });

        const post = await ScheduledPost.findById(link.scheduledPostId)
            .select("platform postType title contentText mediaUrl mediaUrls linkUrl scheduledAt timezone status approvalStatus")
            .lean();
        if (!post) return res.status(404).json({ success: false, message: "Referenced post no longer exists." });

        res.json({
            success: true,
            review: {
                status: link.status,
                expiresAt: link.expiresAt,
                reviewerName: link.reviewerName,
                reviewerNote: link.reviewerNote,
                decidedAt: link.decidedAt,
            },
            post,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Client approval / rejection decision
router.post("/:token/decision", async (req, res) => {
    try {
        const tokenHash = hashToken(String(req.params.token || ""));
        const decision = String(req.body.decision || "").toLowerCase();
        const reviewerName = String(req.body.reviewerName || "External Reviewer").trim().slice(0, 120);
        const note = String(req.body.note || "").trim().slice(0, 1000);
        if (!["approved", "rejected"].includes(decision)) {
            return res.status(400).json({ success: false, message: "decision must be approved or rejected." });
        }

        const link = await ReviewLink.findOne({ tokenHash, status: "active", expiresAt: { $gt: new Date() } });
        if (!link) return res.status(404).json({ success: false, message: "Review link is invalid, expired, or already decided." });

        link.status = decision;
        link.reviewerName = reviewerName;
        link.reviewerNote = note || null;
        link.decidedAt = new Date();
        await link.save();

        const post = await ScheduledPost.findById(link.scheduledPostId);
        if (post) {
            post.approvalStatus = decision;
            if (decision === "approved" && post.status === "awaiting_approval") {
                post.status = post.scheduledAt && new Date(post.scheduledAt) > new Date() ? "scheduled" : "pending";
                post.approvedAt = new Date();
            } else if (decision === "rejected") {
                post.status = "draft";
            }
            post.publishLogs.push({ event: `client_${decision}`, detail: `${reviewerName}${note ? `: ${note}` : ""}` });
            await post.save();

            await createNotification({
                userId: post.userId,
                workspaceOwnerId: link.workspaceOwnerId,
                type: decision === "approved" ? "publish_success" : "approval_required",
                title: `Post ${decision} by ${reviewerName}`,
                message: note || (post.contentText || "").slice(0, 80),
                severity: decision === "approved" ? "success" : "warning",
                link: "/dashboard/queue",
            });
        }

        await logAudit({
            req,
            action: `review.${decision}`,
            resourceType: "scheduled_post",
            resourceId: link.scheduledPostId,
            workspaceOwnerId: link.workspaceOwnerId,
            metadata: { reviewerName, note },
        });

        res.json({ success: true, decision, postStatus: post?.status || null });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
