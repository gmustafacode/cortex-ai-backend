import mongoose from "mongoose";

const oauthStateSchema = new mongoose.Schema(
    {
        state: { type: String, required: true, unique: true, index: true },
        provider: {
            type: String,
            required: true,
            enum: ["facebook", "instagram", "linkedin", "x", "tiktok", "youtube", "threads", "google", "github"],
        },
        userId: { type: String, required: true },
        codeVerifier: { type: String, default: null },
        redirectUri: { type: String, default: null },
        isMobileFlow: { type: Boolean, default: false },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
    },
    { timestamps: true }
);

export default mongoose.model("OAuthState", oauthStateSchema);
