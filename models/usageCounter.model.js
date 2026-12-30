import mongoose from "mongoose";

const usageCounterSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        periodKey: { type: String, required: true }, // e.g. "2026-12-30", "2026-W53", "cycle:2026-12-01", "year:2026"
        metric: {
            type: String,
            required: true,
            index: true,
        },
        count: { type: Number, default: 0, min: 0 },
        reserved: { type: Number, default: 0, min: 0 },
    },
    { timestamps: true }
);

usageCounterSchema.index({ workspaceOwnerId: 1, periodKey: 1, metric: 1 }, { unique: true });

export default mongoose.model("UsageCounter", usageCounterSchema);
