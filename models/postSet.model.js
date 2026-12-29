import mongoose from "mongoose";

const postSetSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        description: { type: String, default: "" },
        content: { type: String, default: "" },
        tags: [{ type: String }],
        mediaUrls: [{ type: String }],
        platforms: [{ type: String }],
        isEvergreen: { type: Boolean, default: true },
    },
    { timestamps: true }
);

export default mongoose.model("PostSet", postSetSchema);
