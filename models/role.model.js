import mongoose from "mongoose";

const roleSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        slug: { type: String, required: true, trim: true, lowercase: true },
        description: { type: String, default: "" },
        scope: { type: String, enum: ["system", "organization"], default: "organization", index: true },
        workspaceOwnerId: { type: String, default: null, index: true },
        baseRole: { type: String, default: "ADMIN" },
        permissions: [{ type: String }],
        restrictedFeatures: [{ type: String }],
        isSystem: { type: Boolean, default: false },
        isActive: { type: Boolean, default: true },
        createdBy: { type: String, default: null },
    },
    { timestamps: true }
);

roleSchema.index({ slug: 1, workspaceOwnerId: 1 }, { unique: true });

export default mongoose.model("Role", roleSchema);
