import mongoose from "mongoose";

const auditLogSchema = new mongoose.Schema(
    {
        actorId: { type: String, default: null, index: true },
        actorRole: { type: String, default: null },
        actorEmail: { type: String, default: null },
        workspaceOwnerId: { type: String, default: null, index: true },
        action: { type: String, required: true, index: true },
        resourceType: { type: String, default: null },
        resourceId: { type: String, default: null },
        outcome: { type: String, enum: ["success", "failure", "denied"], default: "success" },
        ipAddress: { type: String, default: null },
        userAgent: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
    },
    { timestamps: true }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ workspaceOwnerId: 1, createdAt: -1 });

export default mongoose.model("AuditLog", auditLogSchema);
