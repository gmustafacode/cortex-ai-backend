import mongoose from "mongoose";

const workspaceSchema = new mongoose.Schema(
    {
        ownerId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
        name: { type: String, required: true, trim: true },
        slug: { type: String, trim: true, lowercase: true, default: null },
        plan: { type: String, enum: ["free", "starter", "pro", "business", "agency", "enterprise"], default: "free" },
        timezone: { type: String, default: "UTC" },
        settings: {
            requireApprovalForAI: { type: Boolean, default: true },
            defaultHashtags: [{ type: String }],
            brandVoice: { type: String, default: null },
            notificationsEnabled: { type: Boolean, default: true },
        },
        status: { type: String, enum: ["active", "suspended"], default: "active" },
    },
    { timestamps: true }
);

export default mongoose.model("Workspace", workspaceSchema);
