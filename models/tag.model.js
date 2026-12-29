import mongoose from "mongoose";

const tagSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        color: { type: String, default: "#612bd3" },
    },
    { timestamps: true }
);

tagSchema.index({ workspaceOwnerId: 1, name: 1 }, { unique: true });

export default mongoose.model("Tag", tagSchema);
