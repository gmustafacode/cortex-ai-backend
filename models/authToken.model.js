import mongoose from "mongoose";

const authTokenSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        type: { type: String, enum: ["password_reset", "email_verification"], required: true, index: true },
        tokenHash: { type: String, required: true, unique: true, index: true },
        usedAt: { type: Date, default: null },
        expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: true }
);

export default mongoose.model("AuthToken", authTokenSchema);
