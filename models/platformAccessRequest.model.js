import mongoose from "mongoose";

const ACCESS_REQUEST_STATUSES = [
    "pending",
    "needs_info",
    "approved",
    "rejected",
    "invitation_sent",
    "awaiting_acceptance",
    "external_review_pending",
    "completed",
];

const documentSubSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 160 },
        url: { type: String, required: true },
        publicId: { type: String, default: null },
        mimeType: { type: String, default: null },
        bytes: { type: Number, default: 0 },
        resourceType: { type: String, default: "raw" },
        uploadedBy: { type: String, required: true },
        uploadedAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const historySubSchema = new mongoose.Schema(
    {
        eventType: { type: String, required: true },
        actorId: { type: String, required: true },
        actorRole: { type: String, default: null },
        actorEmail: { type: String, default: null },
        summary: { type: String, required: true },
        fromStatus: { type: String, default: null },
        toStatus: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        createdAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const internalNoteSubSchema = new mongoose.Schema(
    {
        authorId: { type: String, required: true },
        authorEmail: { type: String, default: null },
        note: { type: String, required: true, maxlength: 2000 },
        createdAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const invitationRecordSubSchema = new mongoose.Schema(
    {
        method: { type: String, enum: ["manual_verified", "provider_api_verified"], required: true },
        invitationId: { type: String, default: null },
        referenceCode: { type: String, default: null },
        targetPlatform: { type: String, required: true },
        externalRole: { type: String, default: "Tester" },
        note: { type: String, default: "" },
        sentByAdminId: { type: String, required: true },
        sentByAdminEmail: { type: String, default: null },
        sentAt: { type: Date, default: Date.now },
        acceptanceStatus: { type: String, enum: ["pending", "accepted", "declined"], default: "pending" },
        acceptanceVerified: { type: Boolean, default: false },
        acceptedAt: { type: Date, default: null },
        verifiedByAdminId: { type: String, default: null },
        verificationSource: { type: String, default: null },
        providerApiResponse: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    { _id: true }
);

const platformAccessRequestSchema = new mongoose.Schema(
    {
        requestCode: { type: String, required: true, unique: true, index: true },
        submissionBatchId: { type: String, required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        workspaceName: { type: String, default: null },
        requestedByUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        platform: { type: String, required: true, lowercase: true, trim: true, index: true },
        platformLabel: { type: String, required: true },
        company: { type: String, required: true },
        apiGroup: { type: String, required: true },

        status: {
            type: String,
            enum: ACCESS_REQUEST_STATUSES,
            default: "pending",
            index: true,
        },

        // Explicit 9-state lifecycle separation (testing invite != production approval)
        accessDimensions: {
            cortexInternalApproval: {
                type: String,
                enum: ["pending", "approved", "rejected", "needs_info"],
                default: "pending",
            },
            externalTesterInvitationSent: {
                type: String,
                enum: ["not_sent", "sent_manual_verified", "sent_api_verified"],
                default: "not_sent",
            },
            externalTesterInvitationAccepted: {
                type: String,
                enum: ["pending", "accepted", "declined", "unverified"],
                default: "pending",
            },
            developerAppAccess: {
                type: String,
                enum: ["not_granted", "tester", "developer", "admin"],
                default: "not_granted",
            },
            permissionApproval: {
                type: String,
                enum: ["not_requested", "pending", "approved", "rejected"],
                default: "not_requested",
            },
            businessVerification: {
                type: String,
                enum: ["not_started", "pending", "verified", "failed"],
                default: "not_started",
            },
            platformAppReview: {
                type: String,
                enum: ["not_submitted", "in_review", "approved", "rejected"],
                default: "not_submitted",
            },
            productionAccess: {
                type: String,
                enum: ["sandbox_only", "standard_access", "advanced_production"],
                default: "sandbox_only",
            },
            adAccountAuthorization: {
                type: String,
                enum: ["not_connected", "authorized", "revoked"],
                default: "not_connected",
            },
        },

        requestedRole: { type: String, default: "Tester" },
        requestedPermissions: [{ type: String }],

        applicant: {
            fullName: { type: String, required: true, trim: true },
            businessName: { type: String, required: true, trim: true },
            email: { type: String, required: true, lowercase: true, trim: true },
            platformUsername: { type: String, default: "" },
            publicProfileUrl: { type: String, default: "" },
        },

        platformDetails: {
            developerAccountId: { type: String, default: "" },
            developerAppId: { type: String, default: "" },
            businessManagerId: { type: String, default: "" },
            businessPortfolioId: { type: String, default: "" },
            adAccountId: { type: String, default: "" },
            pageId: { type: String, default: "" },
            youtubeChannelId: { type: String, default: "" },
            googleAdsCustomerId: { type: String, default: "" },
            tiktokBusinessCenterId: { type: String, default: "" },
            linkedinAdvertiserAccountId: { type: String, default: "" },
            xAdsAccountId: { type: String, default: "" },
        },

        testingPurpose: { type: String, required: true, maxlength: 1500 },
        businessJustification: { type: String, required: true, maxlength: 2000 },
        intendedFeatures: [{ type: String }],
        expectedTestingPeriod: { type: String, default: "30 days" },

        documents: [documentSubSchema],
        invitationRecords: [invitationRecordSubSchema],
        history: [historySubSchema],
        internalNotes: [internalNoteSubSchema],

        assignedReviewerId: { type: String, default: null, index: true },
        assignedReviewerEmail: { type: String, default: null },
        reviewedById: { type: String, default: null },
        reviewedByEmail: { type: String, default: null },
        userVisibleComment: { type: String, default: "" },
    },
    { timestamps: true }
);

platformAccessRequestSchema.index({ workspaceOwnerId: 1, platform: 1, status: 1 });
platformAccessRequestSchema.index({ createdAt: -1 });

export { ACCESS_REQUEST_STATUSES };
export default mongoose.model("PlatformAccessRequest", platformAccessRequestSchema);
