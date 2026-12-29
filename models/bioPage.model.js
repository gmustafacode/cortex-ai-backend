import mongoose from "mongoose";

const bioLinkSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true, maxlength: 120 },
        url: { type: String, required: true, trim: true },
        icon: { type: String, default: "link" },
        clicks: { type: Number, default: 0 },
        active: { type: Boolean, default: true },
        order: { type: Number, default: 0 },
    },
    { _id: true }
);

const bioPageSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        slug: {
            type: String,
            required: true,
            unique: true,
            lowercase: true,
            trim: true,
            match: /^[a-z0-9][a-z0-9-]{1,48}[a-z0-9]$/,
            index: true,
        },
        title: { type: String, required: true, trim: true, maxlength: 100 },
        bio: { type: String, default: "", maxlength: 400 },
        avatarUrl: { type: String, default: null },
        themeColor: { type: String, default: "#6366f1" },
        backgroundColor: { type: String, default: "#0f172a" },
        published: { type: Boolean, default: true },
        views: { type: Number, default: 0 },
        links: [bioLinkSchema],
    },
    { timestamps: true }
);

export default mongoose.model("BioPage", bioPageSchema);
