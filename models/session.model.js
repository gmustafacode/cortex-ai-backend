import mongoose from "mongoose";

const sessionSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        tokenHash: { type: String, required: true, unique: true, index: true },
        revoked: { type: Boolean, default: false, index: true },
        revokedAt: { type: Date, default: null },
        userAgent: { type: String, default: null },
        ipAddress: { type: String, default: null },
        expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: true }
);

export default mongoose.model("Session", sessionSchema);
