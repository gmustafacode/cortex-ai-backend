import mongoose from "mongoose";

const apiKeySchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        keyHash: { type: String, required: true, unique: true, index: true },
        keyPrefix: { type: String, required: true },
        scopes: [{ type: String }],
        isActive: { type: Boolean, default: true },
        lastUsedAt: { type: Date, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("ApiKey", apiKeySchema);
