import mongoose from "mongoose";

const globalSettingSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true, index: true },
        value: { type: mongoose.Schema.Types.Mixed, required: true },
        description: { type: String, default: "" },
        updatedBy: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("GlobalSetting", globalSettingSchema);
