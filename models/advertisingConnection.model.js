import mongoose from "mongoose";

export const AD_PROVIDERS = [
    "meta_ads",
    "google_ads",
    "tiktok_ads",
    "linkedin_ads",
    "x_ads",
    "pinterest_ads",
    "snapchat_ads",
    "microsoft_ads",
    "reddit_ads",
];

const advertisingConnectionSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        connectedByUserId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        provider: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            enum: AD_PROVIDERS,
            index: true,
        },
        externalUserId: { type: String, required: true },
        externalUserName: { type: String, default: null },
        externalEmail: { type: String, default: null },

        // AES-256-GCM encrypted OAuth credentials — NEVER serialized to frontend
        encryptedAccessToken: { type: String, default: null },
        encryptedRefreshToken: { type: String, default: null },
        tokenExpiresAt: { type: Date, default: null },

        grantedScopes: [{ type: String }],
        missingScopes: [{ type: String }],
        restrictions: [{ type: String }],

        status: {
            type: String,
            enum: ["active", "expired", "revoked", "needs_reauth", "disconnected"],
            default: "active",
            index: true,
        },
        connectionHealth: {
            type: String,
            enum: ["healthy", "degraded", "expired", "revoked", "needs_reauth", "unconfigured"],
            default: "healthy",
        },
        lastHealthCheckAt: { type: Date, default: null },
        lastSyncedAt: { type: Date, default: null },
        lastError: { type: String, default: null },

        // Provider-level authorized portfolios / organizations / MCCs
        providerMetadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

advertisingConnectionSchema.index({ workspaceOwnerId: 1, provider: 1, externalUserId: 1 }, { unique: true });

export default mongoose.model("AdvertisingConnection", advertisingConnectionSchema);
