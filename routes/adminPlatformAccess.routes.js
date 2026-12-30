import crypto from "crypto";
import express from "express";
import axios from "axios";
import authMiddleware from "../middleware/auth.js";
import { authorizeRoles } from "../middleware/rbac.js";
import { ROLES } from "../lib/rbac.js";
import PlatformAccessRequest from "../models/platformAccessRequest.model.js";
import User from "../models/user.model.js";
import { createNotification } from "../services/notification.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware, authorizeRoles(ROLES.SUPER_ADMIN));

const REVIEWABLE_STATUSES = new Set([
    "pending",
    "needs_info",
    "approved",
    "rejected",
    "invitation_sent",
    "awaiting_acceptance",
    "external_review_pending",
    "completed",
]);

const ACCESS_DIMENSION_VALUES = Object.freeze({
    cortexInternalApproval: new Set(["pending", "approved", "rejected", "needs_info"]),
    externalTesterInvitationSent: new Set(["not_sent", "sent_manual_verified", "sent_api_verified"]),
    externalTesterInvitationAccepted: new Set(["pending", "accepted", "declined", "unverified"]),
    developerAppAccess: new Set(["not_granted", "tester", "developer", "admin"]),
    permissionApproval: new Set(["not_requested", "pending", "approved", "rejected"]),
    businessVerification: new Set(["not_started", "pending", "verified", "failed"]),
    platformAppReview: new Set(["not_submitted", "in_review", "approved", "rejected"]),
    productionAccess: new Set(["sandbox_only", "standard_access", "advanced_production"]),
    adAccountAuthorization: new Set(["not_connected", "authorized", "revoked"]),
});

// List all workspace platform access requests with filters + Super Admin reviewers
router.get("/requests", async (req, res) => {
    try {
        const filter = {};
        if (req.query.platform && req.query.platform !== "all") {
            filter.platform = String(req.query.platform).toLowerCase().trim();
        }
        if (req.query.status && req.query.status !== "all") {
            filter.status = String(req.query.status).trim();
        }
        if (req.query.assignedReviewerId) {
            filter.assignedReviewerId = String(req.query.assignedReviewerId).trim();
        }
        if (req.query.search) {
            const q = String(req.query.search).trim();
            filter.$or = [
                { requestCode: { $regex: q, $options: "i" } },
                { platformLabel: { $regex: q, $options: "i" } },
                { workspaceName: { $regex: q, $options: "i" } },
                { "applicant.fullName": { $regex: q, $options: "i" } },
                { "applicant.email": { $regex: q, $options: "i" } },
                { "applicant.businessName": { $regex: q, $options: "i" } },
            ];
        }

        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 50);

        const [requests, total, reviewers, countsAgg] = await Promise.all([
            PlatformAccessRequest.find(filter)
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
            PlatformAccessRequest.countDocuments(filter),
            User.find({ role: ROLES.SUPER_ADMIN, isActive: { $ne: false } })
                .select("_id name email")
                .lean(),
            PlatformAccessRequest.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]),
        ]);

        const counts = Object.fromEntries(countsAgg.map((r) => [r._id, r.count]));
        res.json({
            success: true,
            requests,
            reviewers,
            counts,
            pagination: { page, limit, total },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

router.get("/requests/:id", async (req, res) => {
    try {
        const request = await PlatformAccessRequest.findById(req.params.id).lean();
        if (!request) return res.status(404).json({ success: false, message: "Request not found." });
        res.json({ success: true, request });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Assign request to another Super Admin reviewer
router.patch("/requests/:id/assign", async (req, res) => {
    try {
        const reviewerId = String(req.body?.reviewerId || "").trim();
        if (!reviewerId) return res.status(400).json({ success: false, message: "reviewerId is required." });

        const reviewer = await User.findOne({ _id: reviewerId, role: ROLES.SUPER_ADMIN }).select("_id name email").lean();
        if (!reviewer) {
            return res.status(404).json({ success: false, message: "Target Super Admin reviewer not found." });
        }

        const doc = await PlatformAccessRequest.findById(req.params.id);
        if (!doc) return res.status(404).json({ success: false, message: "Request not found." });

        doc.assignedReviewerId = String(reviewer._id);
        doc.assignedReviewerEmail = reviewer.email;
        doc.history.push({
            eventType: "assigned",
            actorId: String(req.user._id),
            actorRole: req.user.role,
            actorEmail: req.user.email,
            summary: `Assigned reviewer: ${reviewer.name} (${reviewer.email})`,
            fromStatus: doc.status,
            toStatus: doc.status,
        });
        await doc.save();

        await createNotification({
            userId: reviewer._id,
            workspaceOwnerId: String(reviewer._id),
            type: "platform_access_update",
            title: `Assigned Access Request ${doc.requestCode}`,
            message: `You were assigned to review ${doc.platformLabel} for ${doc.applicant?.businessName}.`,
            severity: "info",
            link: "/super-admin",
        });

        await logAudit({
            req,
            action: "admin.platform_access.assign",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
            metadata: { assignedTo: reviewer.email },
        });

        res.json({ success: true, request: doc });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Independent single-platform review (supports partial approval across batch submissions)
router.patch("/requests/:id/review", async (req, res) => {
    try {
        const doc = await PlatformAccessRequest.findById(req.params.id);
        if (!doc) return res.status(404).json({ success: false, message: "Request not found." });

        const decision = String(req.body?.status || "").trim();
        if (!REVIEWABLE_STATUSES.has(decision)) {
            return res.status(400).json({
                success: false,
                message: `Invalid review status "${decision}".`,
            });
        }

        const prevStatus = doc.status;
        doc.status = decision;
        doc.reviewedById = String(req.user._id);
        doc.reviewedByEmail = req.user.email;

        if (decision === "approved" || decision === "completed") {
            doc.accessDimensions.cortexInternalApproval = "approved";
        } else if (decision === "rejected") {
            doc.accessDimensions.cortexInternalApproval = "rejected";
        } else if (decision === "needs_info") {
            doc.accessDimensions.cortexInternalApproval = "needs_info";
        } else if (decision === "pending") {
            doc.accessDimensions.cortexInternalApproval = "pending";
        }

        if (req.body?.accessDimensions && typeof req.body.accessDimensions === "object") {
            for (const [dim, val] of Object.entries(req.body.accessDimensions)) {
                const allowedSet = ACCESS_DIMENSION_VALUES[dim];
                if (allowedSet && allowedSet.has(val)) {
                    doc.accessDimensions[dim] = val;
                }
            }
        }

        const userVisibleComment = req.body?.userVisibleComment !== undefined
            ? String(req.body.userVisibleComment).trim()
            : "";
        if (userVisibleComment) {
            doc.userVisibleComment = userVisibleComment;
        }

        const internalNote = req.body?.internalNote ? String(req.body.internalNote).trim() : "";
        if (internalNote) {
            doc.internalNotes.push({
                authorId: String(req.user._id),
                authorEmail: req.user.email,
                note: internalNote,
            });
        }

        doc.history.push({
            eventType: `review_${decision}`,
            actorId: String(req.user._id),
            actorRole: req.user.role,
            actorEmail: req.user.email,
            summary:
                userVisibleComment ||
                `Super Admin updated ${doc.platformLabel} request status from "${prevStatus}" to "${decision}".`,
            fromStatus: prevStatus,
            toStatus: decision,
            metadata: { accessDimensions: doc.accessDimensions },
        });

        await doc.save();

        await createNotification({
            userId: doc.requestedByUserId,
            workspaceOwnerId: doc.workspaceOwnerId,
            type: "platform_access_update",
            title: `${doc.platformLabel} (${doc.requestCode}) — ${decision.replace(/_/g, " ").toUpperCase()}`,
            message: userVisibleComment || `Status updated to ${decision.replace(/_/g, " ")}.`,
            severity: decision === "rejected" ? "error" : decision === "needs_info" ? "warning" : "success",
            link: "/dashboard/platform-access",
            metadata: { requestId: String(doc._id), requestCode: doc.requestCode, platform: doc.platform, status: decision },
        });

        await logAudit({
            req,
            action: "admin.platform_access.review",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
            metadata: { platform: doc.platform, fromStatus: prevStatus, toStatus: decision },
        });

        res.json({ success: true, request: doc });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Internal-only Super Admin note (never exposed to workspace users)
router.post("/requests/:id/internal-notes", async (req, res) => {
    try {
        const note = String(req.body?.note || "").trim();
        if (!note) return res.status(400).json({ success: false, message: "Internal note text is required." });

        const doc = await PlatformAccessRequest.findById(req.params.id);
        if (!doc) return res.status(404).json({ success: false, message: "Request not found." });

        doc.internalNotes.push({
            authorId: String(req.user._id),
            authorEmail: req.user.email,
            note: note.slice(0, 2000),
        });
        await doc.save();

        await logAudit({
            req,
            action: "admin.platform_access.internal_note",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
        });

        res.status(201).json({ success: true, request: doc });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Record verified external tester invitation OR invoke authorized Meta App Roles API when configured
router.post("/requests/:id/external-invitation", async (req, res) => {
    try {
        const doc = await PlatformAccessRequest.findById(req.params.id);
        if (!doc) return res.status(404).json({ success: false, message: "Request not found." });

        const mode = String(req.body?.mode || "manual_verified");
        const externalRole = String(req.body?.externalRole || doc.requestedRole || "Tester").trim();
        const note = String(req.body?.note || "").trim();
        let invitationId = req.body?.invitationId ? String(req.body.invitationId).trim() : null;
        const referenceCode = req.body?.referenceCode ? String(req.body.referenceCode).trim() : null;
        let method = "manual_verified";
        let providerApiResponse = null;

        if (mode === "provider_api") {
            const isMetaFamily = ["facebook", "instagram", "messenger", "whatsapp_business", "threads"].includes(doc.platform);
            const appId = (req.body?.appId || doc.platformDetails?.developerAppId || process.env.FACEBOOK_APP_ID || "").trim();
            const appSecret = process.env.FACEBOOK_APP_SECRET?.trim();
            const metaUserId = String(req.body?.metaUserId || "").trim();

            if (!isMetaFamily || !appId || !appSecret || !metaUserId) {
                return res.status(400).json({
                    success: false,
                    code: "PROVIDER_API_INVITE_UNAVAILABLE",
                    message: isMetaFamily
                        ? "Authorized Meta App Roles API call requires configured FACEBOOK_APP_ID, FACEBOOK_APP_SECRET, and target metaUserId. Otherwise record a verified manual Business Portfolio/Developer invitation."
                        : `${doc.platformLabel} does not provide an automated external tester invitation API. Perform the invitation in the official developer portal and record a manual_verified reference.`,
                });
            }

            const roleMap = {
                Tester: "testers",
                Developer: "developers",
                "Ad Account Advertiser": "testers",
                "Ad Account Analyst": "insights users",
            };
            const fbRole = roleMap[externalRole] || "testers";
            const appAccessToken = `${appId}|${appSecret}`;
            const version = process.env.FACEBOOK_API_VERSION || "v22.0";

            const apiRes = await axios.post(
                `https://graph.facebook.com/${version}/${encodeURIComponent(appId)}/roles`,
                null,
                {
                    params: {
                        user: metaUserId,
                        role: fbRole,
                        access_token: appAccessToken,
                    },
                    timeout: 15000,
                }
            );

            if (!apiRes.data?.success) {
                return res.status(502).json({
                    success: false,
                    code: "PROVIDER_API_INVITE_FAILED",
                    message: "Meta Graph API did not confirm tester role invitation.",
                });
            }

            method = "provider_api_verified";
            providerApiResponse = apiRes.data;
            invitationId = invitationId || `meta-role-${appId}-${metaUserId}`;
        } else {
            // Manual verified requires real reference / confirmation note
            if (!invitationId && !referenceCode && !note) {
                return res.status(400).json({
                    success: false,
                    code: "VERIFICATION_REFERENCE_REQUIRED",
                    message:
                        "Cannot mark external invitation sent without an invitationId, referenceCode, or verification note confirming the action performed in the external portal.",
                });
            }
        }

        const prevStatus = doc.status;
        doc.invitationRecords.push({
            method,
            invitationId: invitationId || referenceCode || `MAN-${crypto.randomBytes(3).toString("hex").toUpperCase()}`,
            referenceCode,
            targetPlatform: doc.platform,
            externalRole,
            note,
            sentByAdminId: String(req.user._id),
            sentByAdminEmail: req.user.email,
            sentAt: new Date(),
            acceptanceStatus: "pending",
            acceptanceVerified: false,
            providerApiResponse,
        });

        doc.status = "awaiting_acceptance";
        doc.accessDimensions.cortexInternalApproval = "approved";
        doc.accessDimensions.externalTesterInvitationSent =
            method === "provider_api_verified" ? "sent_api_verified" : "sent_manual_verified";
        doc.accessDimensions.externalTesterInvitationAccepted = "pending";

        doc.history.push({
            eventType: "external_invitation_sent",
            actorId: String(req.user._id),
            actorRole: req.user.role,
            actorEmail: req.user.email,
            summary: `External ${externalRole} invitation recorded (${method}) ${invitationId || referenceCode || ""}`.trim(),
            fromStatus: prevStatus,
            toStatus: "awaiting_acceptance",
        });

        await doc.save();

        await createNotification({
            userId: doc.requestedByUserId,
            workspaceOwnerId: doc.workspaceOwnerId,
            type: "platform_access_update",
            title: `${doc.platformLabel} Invitation Sent — Action Needed`,
            message: `An external ${externalRole} invitation (${invitationId || referenceCode || "recorded by admin"}) has been issued. Accept it in ${doc.company}'s portal.`,
            severity: "info",
            link: "/dashboard/platform-access",
            metadata: { requestCode: doc.requestCode, method },
        });

        await logAudit({
            req,
            action: "admin.platform_access.invitation_sent",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
            metadata: { method, invitationId, referenceCode, externalRole },
        });

        res.status(201).json({ success: true, request: doc });
    } catch (err) {
        const providerMsg = err?.response?.data?.error?.message;
        res.status(err?.response?.status || 500).json({
            success: false,
            message: providerMsg || err.message || "Failed to process external invitation.",
        });
    }
});

// Verify or update invitation acceptance
router.patch("/requests/:id/external-invitation/:recordId", async (req, res) => {
    try {
        const doc = await PlatformAccessRequest.findById(req.params.id);
        if (!doc) return res.status(404).json({ success: false, message: "Request not found." });

        const rec = doc.invitationRecords.id(req.params.recordId);
        if (!rec) return res.status(404).json({ success: false, message: "Invitation record not found." });

        const acceptanceStatus = String(req.body?.acceptanceStatus || "").trim();
        if (!["pending", "accepted", "declined"].includes(acceptanceStatus)) {
            return res.status(400).json({ success: false, message: "acceptanceStatus must be pending, accepted, or declined." });
        }

        rec.acceptanceStatus = acceptanceStatus;
        rec.acceptanceVerified = Boolean(req.body?.acceptanceVerified);
        rec.acceptedAt = acceptanceStatus === "accepted" ? new Date() : null;
        rec.verifiedByAdminId = String(req.user._id);
        rec.verificationSource = String(req.body?.verificationSource || "Super Admin Portal Verification").trim();

        const prevStatus = doc.status;
        if (acceptanceStatus === "accepted") {
            doc.accessDimensions.externalTesterInvitationAccepted = rec.acceptanceVerified ? "accepted" : "unverified";
            doc.accessDimensions.developerAppAccess = "tester";
            if (doc.status === "awaiting_acceptance" || doc.status === "invitation_sent") {
                doc.status = req.body?.markCompleted ? "completed" : "external_review_pending";
            }
        } else if (acceptanceStatus === "declined") {
            doc.accessDimensions.externalTesterInvitationAccepted = "declined";
        }

        doc.history.push({
            eventType: `invitation_${acceptanceStatus}`,
            actorId: String(req.user._id),
            actorRole: req.user.role,
            actorEmail: req.user.email,
            summary: `External invitation marked ${acceptanceStatus}${rec.acceptanceVerified ? " (verified)" : ""}: ${rec.verificationSource}`,
            fromStatus: prevStatus,
            toStatus: doc.status,
        });

        await doc.save();

        await createNotification({
            userId: doc.requestedByUserId,
            workspaceOwnerId: doc.workspaceOwnerId,
            type: "platform_access_update",
            title: `${doc.platformLabel} (${doc.requestCode}) Invitation ${acceptanceStatus}`,
            message: `Invitation status updated to ${acceptanceStatus}. Note: Developer tester access remains sandbox-only unless Business Verification & App Review are approved.`,
            severity: acceptanceStatus === "accepted" ? "success" : "warning",
            link: "/dashboard/platform-access",
        });

        await logAudit({
            req,
            action: "admin.platform_access.invitation_verified",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
            metadata: { acceptanceStatus, verified: rec.acceptanceVerified },
        });

        res.json({ success: true, request: doc });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
