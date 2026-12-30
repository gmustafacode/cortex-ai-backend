import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
    {
        invoiceNumber: { type: String, required: true, unique: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        subscriptionId: { type: String, default: null },
        paymentId: { type: String, default: null },
        provider: { type: String, default: "safepay" },
        planId: { type: String, required: true },
        planName: { type: String, required: true },
        billingCycle: { type: String, default: "monthly" },
        currency: { type: String, default: "PKR" },
        baseMonthlyPkr: { type: Number, default: 0 },
        originalTotalPkr: { type: Number, default: 0 },
        discountPercent: { type: Number, default: 0 },
        discountAmountPkr: { type: Number, default: 0 },
        couponCode: { type: String, default: null },
        couponDiscountPkr: { type: Number, default: 0 },
        taxRatePercent: { type: Number, default: 0 },
        taxAmountPkr: { type: Number, default: 0 },
        finalAmountPkr: { type: Number, required: true, default: 0 },
        status: { type: String, enum: ["open", "paid", "failed", "void", "refunded"], default: "open", index: true },
        periodStart: { type: Date, default: null },
        periodEnd: { type: Date, default: null },
        planSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
        issuedAt: { type: Date, default: Date.now },
        paidAt: { type: Date, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("Invoice", invoiceSchema);
