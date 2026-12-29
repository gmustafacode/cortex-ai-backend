import mongoose from "mongoose";

const socialAccountSchema = new mongoose.Schema(
    {
        userId: { type: String, required: true, index: true },
        workspaceOwnerId: { type: String, default: null, index: true },
        platform: {
            type: String,
            required: true,
            lowercase: true,
            enum: ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads"],
            index: true,
        },
        status: {
            type: String,
            enum: ["active", "inactive", "expired", "revoked", "needs_reauth"],
            default: "active",
            index: true,
        },
        isConnected: { type: Boolean, default: true, index: true },
        platformUserId: { type: String, required: true },
        platformUsername: { type: String, default: null },
        name: { type: String, default: null },
        username: { type: String, default: null },
        profileImage: { type: String, default: null },
        // Encrypted tokens (AES-256-GCM). Legacy plaintext fields retained only for migration compatibility.
        encryptedAccessToken: { type: String, default: null },
        encryptedRefreshToken: { type: String, default: null },
        accessToken: { type: String, default: null },
        refreshToken: { type: String, default: null },
        tokenExpiresAt: { type: Date, default: null },
        scopes: [{ type: String }],
        lastHealthCheckAt: { type: Date, default: null },
        lastHealthStatus: { type: String, enum: ["healthy", "degraded", "expired", "unknown"], default: "unknown" },
        lastError: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

// Supports multiple connected accounts/channels/pages per user per platform
socialAccountSchema.index({ userId: 1, platform: 1, platformUserId: 1 }, { unique: true });

export default mongoose.model("SocialAccount", socialAccountSchema);
