import mongoose from "mongoose";

// PlatformConfiguration — single source of truth for per-platform activation,
// connection control, publishing control, plan gating, and maintenance mode.
const platformConfigurationSchema = new mongoose.Schema(
    {
        platform: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
            index: true,
        },
        status: {
            type: String,
            enum: ["ACTIVE", "MAINTENANCE"],
            default: "ACTIVE",
            required: true,
        },
        isEnabled: {
            type: Boolean,
            default: true,
            required: true,
        },
        allowNewConnections: {
            type: Boolean,
            default: true,
            required: true,
        },
        allowPublishing: {
            type: Boolean,
            default: true,
            required: true,
        },
        allowedPlans: {
            type: [String],
            default: [],
        },
        scheduledPolicy: {
            type: String,
            enum: ["pause", "block"],
            default: "pause",
        },
        maintenanceMessage: {
            type: String,
            default: null,
        },
        pausedReason: {
            type: String,
            default: null,
        },
        // Encrypted platform developer credentials managed by Super Admin (AES-256-GCM ciphertext only)
        encryptedCredentials: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
            select: false,
        },
        credentialHints: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },
        oauthScopes: {
            type: String,
            default: null,
        },
        apiVersion: {
            type: String,
            default: null,
        },
        lastTestedAt: {
            type: Date,
            default: null,
        },
        lastTestResult: {
            type: mongoose.Schema.Types.Mixed,
            default: null,
        },
        updatedBy: {
            type: String,
            default: null,
        },
        updatedAt: {
            type: Date,
            default: Date.now,
        },
    },
    { timestamps: true }
);

export default mongoose.model("PlatformConfiguration", platformConfigurationSchema);
