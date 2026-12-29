import mongoose from "mongoose";

const couponSchema = new mongoose.Schema(
    {
        code: { type: String, required: true, unique: true, uppercase: true, trim: true, index: true },
        description: { type: String, default: "" },
        discountType: { type: String, enum: ["percent", "fixed_cents"], default: "percent" },
        discountValue: { type: Number, required: true, min: 0 },
        applicablePlans: [{ type: String }],
        maxRedemptions: { type: Number, default: null },
        redeemedCount: { type: Number, default: 0 },
        expiresAt: { type: Date, default: null },
        isActive: { type: Boolean, default: true, index: true },
        createdBy: { type: String, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("Coupon", couponSchema);
