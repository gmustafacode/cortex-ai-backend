import mongoose from "mongoose";
import { AD_PROVIDERS } from "./advertisingConnection.model.js";

const advertisingAdSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        campaignId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingCampaign",
            required: true,
            index: true,
        },
        adGroupId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingAdGroup",
            required: true,
            index: true,
        },
        advertisingAccountId: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "AdvertisingAccount",
            required: true,
        },
        provider: {
            type: String,
            required: true,
            lowercase: true,
            enum: AD_PROVIDERS,
            index: true,
        },
        externalAdId: { type: String, default: null, index: true },
        externalCreativeId: { type: String, default: null },

        name: { type: String, required: true, trim: true, maxlength: 200 },
        format: { type: String, required: true }, // e.g., single_image, video, carousel, responsive_search_ad
        status: {
            type: String,
            enum: ["draft", "in_review", "active", "paused", "rejected", "archived", "error"],
            default: "draft",
        },
        reviewStatus: {
            type: String,
            enum: ["not_submitted", "pending", "approved", "disapproved"],
            default: "not_submitted",
        },
        reviewFeedback: { type: String, default: null },

        creative: {
            primaryText: { type: String, default: "", maxlength: 3000 },
            headline: { type: String, default: "", maxlength: 300 },
            headlines: [{ type: String, maxlength: 150 }], // Used for Responsive Search / Display ads
            description: { type: String, default: "", maxlength: 1000 },
            descriptions: [{ type: String, maxlength: 300 }],
            callToAction: { type: String, default: "LEARN_MORE" },
            destinationUrl: { type: String, default: "" },
            displayUrl: { type: String, default: "" },
            utmParameters: { type: String, default: "" },

            mediaAssetIds: [{ type: mongoose.Schema.Types.ObjectId, ref: "MediaAsset" }],
            mediaUrls: [{ url: String, resourceType: { type: String, default: "image" }, width: Number, height: Number, duration: Number }],
            carouselCards: [
                {
                    headline: String,
                    description: String,
                    destinationUrl: String,
                    mediaUrl: String,
                },
            ],

            // Authorized identity selection (Meta Page, IG Actor, YT Channel, LinkedIn Org, Spark Post ID)
            identityPageId: { type: String, default: null },
            identityInstagramActorId: { type: String, default: null },
            identityYouTubeChannelId: { type: String, default: null },
            identityOrganizationUrn: { type: String, default: null },
            sparkAdPostId: { type: String, default: null },
            productCatalogId: { type: String, default: null },
            leadFormId: { type: String, default: null },

            aiGenerated: { type: Boolean, default: false },
            version: { type: Number, default: 1 },
        },
    },
    { timestamps: true }
);

advertisingAdSchema.index({ workspaceOwnerId: 1, campaignId: 1 });

export default mongoose.model("AdvertisingAd", advertisingAdSchema);
