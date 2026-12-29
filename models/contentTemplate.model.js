import mongoose from "mongoose";

const contentTemplateSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        category: {
            type: String,
            enum: ["post", "caption", "hashtags", "seo", "product", "campaign", "reply", "custom"],
            default: "post",
        },
        platform: { type: String, default: "all" },
        promptTemplate: { type: String, required: true },
        tone: { type: String, default: "Professional" },
        variables: [{ type: String }],
        usageCount: { type: Number, default: 0 },
        isGlobal: { type: Boolean, default: false },
    },
    { timestamps: true }
);

contentTemplateSchema.index({ workspaceOwnerId: 1, category: 1 });

export default mongoose.model("ContentTemplate", contentTemplateSchema);
