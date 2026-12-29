import mongoose from "mongoose";

const signatureSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, required: true },
        name: { type: String, required: true, trim: true },
        content: { type: String, required: true },
        autoAdd: { type: Boolean, default: false },
        isDefault: { type: Boolean, default: false },
        platforms: [{ type: String }],
    },
    { timestamps: true }
);

export default mongoose.model("Signature", signatureSchema);
