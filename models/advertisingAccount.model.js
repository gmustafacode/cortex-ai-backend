import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingAccountSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        connectionId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingConnection",
            required: true,
            index: true,
        },
        provider: {
            type: String,
            required: true,
            lowercase: true,
            trim: true,
            enum: AD_PROVIDERS,
            index: true,
        },
        externalAccountId: { type: String, required: true },
        accountName: { type: String, required: true, trim: true },
        currency: { type: String, default: "USD", uppercase: true },
        timezone: { type: String, default: "UTC" },

        status: {
            type: String,
            enum: ["active", "disabled", "pending_review", "restricted", "disconnected"],
            default: "active",
            index: true,
        },
        isSelected: { type: Boolean, default: true, index: true },
        isSandboxOrTest: { type: Boolean, default: false },

        permissionsGranted: [{ type: String }],
        permissionsMissing: [{ type: String }],
        restrictions: [{ type: String }],

        // Explicit provider capability & limitation matrix stored with account
        capabilities: {
            type: mongoose.Schema.Types.Mixed,
            default: {},
        },

        // Provider-specific authorized identities, pages, channels, pixels, MCCs
        assets: {
            // Meta assets
            businessPortfolios: [{ id: String, name: String }],
            facebookPages: [{ id: String, name: String, category: String }],
            instagramAccounts: [{ id: String, username: String, name: String }],
            whatsappBusinessAccounts: [{ id: String, name: String }],
            messengerEnabled: { type: Boolean, default: false },
            threadsPlacementEligible: { type: Boolean, default: false },
            // Google & YouTube assets
            managerCustomerId: { type: String, default: null },
            youtubeChannels: [{ id: String, title: String }],
            conversionActions: [{ id: String, name: String, category: String }],
            merchantCenterIds: [{ id: String, name: String }],
            // TikTok assets
            businessCenterIds: [{ id: String, name: String }],
            catalogIds: [{ id: String, name: String }],
            eventsApiConfigured: { type: Boolean, default: false },
            // Shared tracking pixels / tags / LinkedIn / Pinterest / Snapchat / Reddit assets
            pixels: [{ id: String, name: String, type: String }],
            organizationUrns: [{ id: String, name: String }],
        },

        selectedAssets: {
            defaultPageId: { type: String, default: null },
            defaultInstagramActorId: { type: String, default: null },
            defaultPixelId: { type: String, default: null },
            defaultYouTubeChannelId: { type: String, default: null },
            defaultOrganizationUrn: { type: String, default: null },
        },

        providerRawStatus: { type: String, default: null },
        lastSyncedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

advertisingAccountSchema.index({ workspaceOwnerId: 1, provider: 1, externalAccountId: 1 }, { unique: true });

export default mongoose.model("AdvertisingAccount", advertisingAccountSchema);
