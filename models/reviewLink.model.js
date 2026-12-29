import mongoose from "mongoose";

const reviewLinkSchema = new mongoose.Schema(
    {
        tokenHash: { type: String, required: true, unique: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        scheduledPostId: { type: mongoose.Schema.Types.ObjectId, ref: "ScheduledPost", required: true, index: true },
        status: { type: String, enum: ["active", "approved", "rejected", "expired", "revoked"], default: "active" },
        reviewerNote: { type: String, default: null, maxlength: 1000 },
        reviewerName: { type: String, default: null, maxlength: 120 },
        decidedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: true }
);

export default mongoose.model("ReviewLink", reviewLinkSchema);
