import mongoose from "mongoose";

const savedReplySchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        title: { type: String, required: true, trim: true, maxlength: 100 },
        shortcut: { type: String, default: null, trim: true, maxlength: 30 },
        body: { type: String, required: true, trim: true, maxlength: 1500 },
        category: { type: String, default: "general", trim: true },
        usageCount: { type: Number, default: 0 },
    },
    { timestamps: true }
);

savedReplySchema.index({ workspaceOwnerId: 1, title: 1 });

export default mongoose.model("SavedReply", savedReplySchema);
