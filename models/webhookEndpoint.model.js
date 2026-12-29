import mongoose from "mongoose";

const webhookEndpointSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        url: { type: String, required: true, trim: true },
        secret: { type: String, required: true },
        events: [{ type: String }], // e.g., post.published, post.failed, post.scheduled, account.expired
        isActive: { type: Boolean, default: true, index: true },
        source: { type: String, enum: ["custom", "n8n", "zapier", "make"], default: "custom" },
        lastDeliveredAt: { type: Date, default: null },
        lastStatusCode: { type: Number, default: null },
        failureCount: { type: Number, default: 0 },
    },
    { timestamps: true }
);

export default mongoose.model("WebhookEndpoint", webhookEndpointSchema);
