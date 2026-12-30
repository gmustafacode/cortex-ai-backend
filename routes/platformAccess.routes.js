import crypto from "crypto";
import express from "express";
import multer from "multer";
import authMiddleware from "../middleware/auth.js";
import { authorizePermissions } from "../middleware/rbac.js";
import { PERMISSIONS, resolveWorkspaceOwnerId, ROLES } from "../lib/rbac.js";
import PlatformAccessRequest from "../models/platformAccessRequest.model.js";
import User from "../models/user.model.js";
import {
    getPlatformAccessDirectory,
    findPlatformDirectoryEntry,
    PLATFORM_FIELD_DEFINITIONS,
    findForbiddenSecretField,
} from "../integrations/platformDirectory.catalog.js";
import { uploadTemporaryMedia } from "../services/cloudinary.service.js";
import { createNotification } from "../services/notification.service.js";
import { logAudit } from "../services/audit.service.js";

const router = express.Router();
router.use(authMiddleware);

const ALLOWED_DOC_MIMES = new Set([
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/gif",
    "application/pdf",
    "text/plain",
]);

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        if (!ALLOWED_DOC_MIMES.has(file.mimetype)) {
            return cb(new Error(`Unsupported document type "${file.mimetype}". Allowed: PNG, JPG, WEBP, GIF, PDF, TXT.`));
        }
        cb(null, true);
    },
});

const sanitizeForWorkspace = (doc) => {
    if (!doc) return null;
    const obj = typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
    delete obj.internalNotes;
    if (Array.isArray(obj.invitationRecords)) {
        obj.invitationRecords = obj.invitationRecords.map((rec) => {
            const copy = { ...rec };
            delete copy.providerApiResponse;
            return copy;
        });
    }
    return obj;
};

const makeRequestCode = () => `PAR-${new Date().getUTCFullYear()}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;

// Searchable platform directory + official field metadata
router.get("/directory", authorizePermissions(PERMISSIONS.settings.read), (req, res) => {
    const q = String(req.query.q || "");
    const platforms = getPlatformAccessDirectory(q);
    res.json({
        success: true,
        platforms,
        fieldDefinitions: PLATFORM_FIELD_DEFINITIONS,
        importantDistinctions: {
            testerAccessVsProduction:
                "Adding 10, 15, or 50 developer testers or Business Portfolio sandbox users only enables internal/test-role testing. It NEVER automatically unlocks Business Verification, Platform App Review, or public commercial API production access.",
            sharedApisNotice:
                "Meta (Facebook, Instagram, Messenger, WhatsApp, Threads ads) share Meta Graph/Marketing APIs. Google Ads, YouTube Advertising, and Google Conversion Tracking run under Google Ads API — not YouTube Data API v3.",
        },
    });
});

// Upload screenshots / supporting compliance documents
router.post(
    "/upload",
    authorizePermissions(PERMISSIONS.settings.update),
    (req, res, next) => {
        upload.single("file")(req, res, (err) => {
            if (err) return res.status(400).json({ success: false, message: err.message });
            next();
        });
    },
    async (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({ success: false, message: "No file provided." });
            }
            if (
                !process.env.CLOUDINARY_CLOUD_NAME ||
                !process.env.CLOUDINARY_API_KEY ||
                !process.env.CLOUDINARY_API_SECRET
            ) {
                return res.status(503).json({
                    success: false,
                    code: "STORAGE_NOT_CONFIGURED",
                    message: "Cloudinary document storage is not configured on this server.",
                });
            }

            const uploaded = await uploadTemporaryMedia(req.file.buffer, {
                folder: "cortex_platform_access_docs",
                resourceType: req.file.mimetype.startsWith("image/") ? "image" : "raw",
                filename: req.file.originalname,
            });

            res.status(201).json({
                success: true,
                document: {
                    title: req.body?.title || req.file.originalname,
                    url: uploaded.secure_url,
                    publicId: uploaded.public_id,
                    mimeType: req.file.mimetype,
                    bytes: req.file.size,
                    resourceType: uploaded.resource_type,
                },
            });
        } catch (err) {
            res.status(500).json({ success: false, message: err.message || "Document upload failed." });
        }
    }
);

// List workspace's own requests
router.get("/requests", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const filter = { workspaceOwnerId: ownerId };
        if (req.query.platform && req.query.platform !== "all") {
            filter.platform = String(req.query.platform).toLowerCase().trim();
        }
        if (req.query.status && req.query.status !== "all") {
            filter.status = String(req.query.status).trim();
        }
        if (req.query.batchId) {
            filter.submissionBatchId = String(req.query.batchId).trim();
        }
        if (req.query.search) {
            const q = String(req.query.search).trim();
            filter.$or = [
                { requestCode: { $regex: q, $options: "i" } },
                { platformLabel: { $regex: q, $options: "i" } },
                { "applicant.businessName": { $regex: q, $options: "i" } },
            ];
        }

        const page = Math.max(1, Number(req.query.page) || 1);
        const limit = Math.min(100, Number(req.query.limit) || 50);

        const [rawRequests, total, statusCountsAgg] = await Promise.all([
            PlatformAccessRequest.find(filter)
                .select("-internalNotes -invitationRecords.providerApiResponse")
                .sort({ createdAt: -1 })
                .skip((page - 1) * limit)
                .limit(limit)
                .lean(),
            PlatformAccessRequest.countDocuments(filter),
            PlatformAccessRequest.aggregate([
                { $match: { workspaceOwnerId: ownerId } },
                { $group: { _id: "$status", count: { $sum: 1 } } },
            ]),
        ]);

        const counts = Object.fromEntries(statusCountsAgg.map((r) => [r._id, r.count]));
        res.json({
            success: true,
            requests: rawRequests.map(sanitizeForWorkspace),
            counts,
            pagination: { page, limit, total },
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Single request detail (workspace-isolated, internal notes stripped)
router.get("/requests/:id", authorizePermissions(PERMISSIONS.settings.read), async (req, res) => {
    try {
        const ownerId = resolveWorkspaceOwnerId(req.user);
        const doc = await PlatformAccessRequest.findOne({ _id: req.params.id, workspaceOwnerId: ownerId })
            .select("-internalNotes -invitationRecords.providerApiResponse")
            .lean();
        if (!doc) {
            return res.status(404).json({ success: false, message: "Platform access request not found." });
        }
        res.json({ success: true, request: sanitizeForWorkspace(doc) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Submit single or multi-platform request batch (creates 1 independent request per platform)
router.post("/requests", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    try {
        const forbidden = findForbiddenSecretField(req.body);
        if (forbidden) {
            return res.status(400).json({
                success: false,
                code: "SECRET_FIELD_FORBIDDEN",
                message: `Never submit passwords, OTPs, recovery codes, private keys, or OAuth tokens (rejected field: "${forbidden}").`,
            });
        }

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const sharedApplicant = req.body?.applicant || {};
        const fullName = String(sharedApplicant.fullName || req.user?.name || "").trim();
        const businessName = String(sharedApplicant.businessName || req.user?.workspace?.name || "").trim();
        const email = String(sharedApplicant.email || req.user?.email || "").trim().toLowerCase();

        if (!fullName || !businessName || !email) {
            return res.status(400).json({
                success: false,
                message: "Applicant fullName, businessName, and email are required.",
            });
        }

        const rawItems = Array.isArray(req.body?.items) && req.body.items.length > 0
            ? req.body.items
            : req.body?.platform
                ? [req.body]
                : [];

        if (rawItems.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Select at least one platform to submit an access request.",
            });
        }
        if (rawItems.length > 25) {
            return res.status(400).json({
                success: false,
                message: "Maximum 25 platforms per submission batch.",
            });
        }

        // Validate all items cleanly before creating documents
        const prepared = [];
        const seenPlatforms = new Set();
        for (const item of rawItems) {
            const pKey = String(item.platform || "").toLowerCase().trim();
            const entry = findPlatformDirectoryEntry(pKey);
            if (!entry) {
                return res.status(400).json({
                    success: false,
                    message: `Unsupported platform key "${item.platform}". Select platforms from the official directory.`,
                });
            }
            if (seenPlatforms.has(pKey)) {
                return res.status(400).json({
                    success: false,
                    message: `Duplicate platform "${entry.label}" in the same batch.`,
                });
            }
            seenPlatforms.add(pKey);

            const testingPurpose = String(item.testingPurpose || req.body?.testingPurpose || "").trim();
            const businessJustification = String(item.businessJustification || req.body?.businessJustification || "").trim();
            if (!testingPurpose || !businessJustification) {
                return res.status(400).json({
                    success: false,
                    message: `${entry.label}: testingPurpose and businessJustification are required.`,
                });
            }

            const details = item.platformDetails || {};
            for (const reqField of entry.requiredFields || []) {
                if (!String(details[reqField] || "").trim()) {
                    const label = PLATFORM_FIELD_DEFINITIONS[reqField]?.label || reqField;
                    return res.status(400).json({
                        success: false,
                        message: `${entry.label}: "${label}" is required by official platform requirements.`,
                    });
                }
            }

            const itemApplicant = item.applicant || {};
            const docs = Array.isArray(item.documents || req.body?.documents)
                ? (item.documents || req.body.documents)
                      .filter((d) => d && typeof d.url === "string" && /^https?:\/\//i.test(d.url))
                      .map((d) => ({
                          title: String(d.title || "Supporting Document").slice(0, 160),
                          url: d.url,
                          publicId: d.publicId || null,
                          mimeType: d.mimeType || null,
                          bytes: Number(d.bytes) || 0,
                          resourceType: d.resourceType || "raw",
                          uploadedBy: String(req.user._id),
                      }))
                : [];

            prepared.push({ entry, item, itemApplicant, details, testingPurpose, businessJustification, docs });
        }

        const submissionBatchId = `BATCH-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
        const createdRequests = [];

        for (const row of prepared) {
            const { entry, item, itemApplicant, details, testingPurpose, businessJustification, docs } = row;
            const requestCode = makeRequestCode();
            const perms = Array.isArray(item.requestedPermissions) && item.requestedPermissions.length
                ? item.requestedPermissions.map((p) => String(p).trim()).filter(Boolean)
                : entry.recommendedPermissions || [];

            const doc = await PlatformAccessRequest.create({
                requestCode,
                submissionBatchId,
                workspaceOwnerId: ownerId,
                workspaceName: businessName,
                requestedByUserId: req.user._id,
                platform: entry.key,
                platformLabel: entry.label,
                company: entry.company,
                apiGroup: entry.apiGroup,
                status: "pending",
                requestedRole: String(item.requestedRole || entry.availableRoles?.[0] || "Tester"),
                requestedPermissions: perms,
                applicant: {
                    fullName,
                    businessName,
                    email,
                    platformUsername: String(itemApplicant.platformUsername || sharedApplicant.platformUsername || "").trim(),
                    publicProfileUrl: String(itemApplicant.publicProfileUrl || sharedApplicant.publicProfileUrl || "").trim(),
                },
                platformDetails: {
                    developerAccountId: String(details.developerAccountId || "").trim(),
                    developerAppId: String(details.developerAppId || "").trim(),
                    businessManagerId: String(details.businessManagerId || "").trim(),
                    businessPortfolioId: String(details.businessPortfolioId || "").trim(),
                    adAccountId: String(details.adAccountId || "").trim(),
                    pageId: String(details.pageId || "").trim(),
                    youtubeChannelId: String(details.youtubeChannelId || "").trim(),
                    googleAdsCustomerId: String(details.googleAdsCustomerId || "").trim(),
                    tiktokBusinessCenterId: String(details.tiktokBusinessCenterId || "").trim(),
                    linkedinAdvertiserAccountId: String(details.linkedinAdvertiserAccountId || "").trim(),
                    xAdsAccountId: String(details.xAdsAccountId || "").trim(),
                },
                testingPurpose,
                businessJustification,
                intendedFeatures: Array.isArray(item.intendedFeatures)
                    ? item.intendedFeatures.map((x) => String(x).trim()).filter(Boolean)
                    : Array.isArray(req.body?.intendedFeatures)
                        ? req.body.intendedFeatures.map((x) => String(x).trim()).filter(Boolean)
                        : [],
                expectedTestingPeriod: String(item.expectedTestingPeriod || req.body?.expectedTestingPeriod || "30 days"),
                documents: docs,
                accessDimensions: {
                    cortexInternalApproval: "pending",
                    externalTesterInvitationSent: "not_sent",
                    externalTesterInvitationAccepted: "pending",
                    developerAppAccess: "not_granted",
                    permissionApproval: "pending",
                    businessVerification: "not_started",
                    platformAppReview: "not_submitted",
                    productionAccess: "sandbox_only",
                    adAccountAuthorization: "not_connected",
                },
                history: [
                    {
                        eventType: "submitted",
                        actorId: String(req.user._id),
                        actorRole: req.user.role,
                        actorEmail: req.user.email,
                        summary: `Access request submitted for ${entry.label} (${requestCode})`,
                        fromStatus: null,
                        toStatus: "pending",
                    },
                ],
            });
            createdRequests.push(sanitizeForWorkspace(doc));
        }

        // Notify all Super Admins cleanly
        const superAdmins = await User.find({ role: ROLES.SUPER_ADMIN, isActive: { $ne: false } }).select("_id").lean();
        for (const admin of superAdmins) {
            await createNotification({
                userId: admin._id,
                workspaceOwnerId: String(admin._id),
                type: "platform_access_update",
                title: `New Platform Access Request (${createdRequests.length} platform${createdRequests.length > 1 ? "s" : ""})`,
                message: `${businessName} (${email}) requested access for ${createdRequests.map((r) => r.platformLabel).join(", ")}.`,
                severity: "info",
                link: "/super-admin",
                metadata: { submissionBatchId, requestCodes: createdRequests.map((r) => r.requestCode) },
            });
        }

        await logAudit({
            req,
            action: "platform_access.submitted",
            resourceType: "PlatformAccessRequest",
            resourceId: submissionBatchId,
            metadata: { count: createdRequests.length, platforms: createdRequests.map((r) => r.platform) },
        });

        res.status(201).json({
            success: true,
            submissionBatchId,
            requests: createdRequests,
            message: `Submitted ${createdRequests.length} independent platform request(s). Each platform is tracked and reviewed separately.`,
        });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

// Workspace admin supplies additional requested info / documents
router.post("/requests/:id/respond", authorizePermissions(PERMISSIONS.settings.update), async (req, res) => {
    try {
        const forbidden = findForbiddenSecretField(req.body);
        if (forbidden) {
            return res.status(400).json({
                success: false,
                code: "SECRET_FIELD_FORBIDDEN",
                message: `Secrets must never be uploaded or submitted (rejected field: "${forbidden}").`,
            });
        }

        const ownerId = resolveWorkspaceOwnerId(req.user);
        const doc = await PlatformAccessRequest.findOne({ _id: req.params.id, workspaceOwnerId: ownerId });
        if (!doc) return res.status(404).json({ success: false, message: "Platform access request not found." });

        const responseMessage = String(req.body?.message || "").trim();
        if (!responseMessage) {
            return res.status(400).json({ success: false, message: "Response message is required." });
        }

        if (req.body?.platformDetails && typeof req.body.platformDetails === "object") {
            for (const [k, v] of Object.entries(req.body.platformDetails)) {
                if (k in doc.platformDetails && typeof v === "string" && v.trim()) {
                    doc.platformDetails[k] = v.trim();
                }
            }
        }

        if (Array.isArray(req.body?.documents)) {
            for (const d of req.body.documents) {
                if (d && typeof d.url === "string" && /^https?:\/\//i.test(d.url)) {
                    doc.documents.push({
                        title: String(d.title || "Supplemental Document").slice(0, 160),
                        url: d.url,
                        publicId: d.publicId || null,
                        mimeType: d.mimeType || null,
                        bytes: Number(d.bytes) || 0,
                        resourceType: d.resourceType || "raw",
                        uploadedBy: String(req.user._id),
                    });
                }
            }
        }

        const prevStatus = doc.status;
        if (doc.status === "needs_info") {
            doc.status = "pending";
            doc.accessDimensions.cortexInternalApproval = "pending";
        }
        doc.history.push({
            eventType: "applicant_response",
            actorId: String(req.user._id),
            actorRole: req.user.role,
            actorEmail: req.user.email,
            summary: responseMessage,
            fromStatus: prevStatus,
            toStatus: doc.status,
        });
        await doc.save();

        await logAudit({
            req,
            action: "platform_access.applicant_responded",
            resourceType: "PlatformAccessRequest",
            resourceId: doc.requestCode,
        });

        res.json({ success: true, request: sanitizeForWorkspace(doc) });
    } catch (err) {
        res.status(500).json({ success: false, message: err.message });
    }
});

export default router;
