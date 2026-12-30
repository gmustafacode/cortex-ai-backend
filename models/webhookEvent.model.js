import mongoose from "mongoose";

const webhookEventSchema = new mongoose.Schema(
    {
        provider: { type: String, required: true, index: true },
        eventId: { type: String, required: true },
        eventType: { type: String, default: "unknown" },
        signatureVerified: { type: Boolean, default: false },
        status: { type: String, enum: ["processed", "ignored", "failed"], default: "processed" },
        workspaceOwnerId: { type: String, default: null },
        errorMessage: { type: String, default: null },
        payloadSummary: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

webhookEventSchema.index({ provider: 1, eventId: 1 }, { unique: true });

export default mongoose.model("WebhookEvent", webhookEventSchema);
