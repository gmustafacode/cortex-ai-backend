import mongoose from "mongoose";

const announcementSchema = new mongoose.Schema(
    {
        title: { type: String, required: true, trim: true },
        message: { type: String, required: true, trim: true },
        type: { type: String, enum: ["info", "warning", "success", "release"], default: "info" },
        linkUrl: { type: String, default: null },
        isActive: { type: Boolean, default: true, index: true },
        createdBy: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("Announcement", announcementSchema);
