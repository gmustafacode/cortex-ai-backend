import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        provider: { type: String, enum: ["safepay", "paddle", "stripe", "manual", "complimentary"], required: true, index: true },
        externalEventId: { type: String, default: null },
        externalTransactionId: { type: String, default: null, index: true },
        planId: { type: String, default: "free" },
        billingCycle: { type: String, enum: ["monthly", "quarterly", "half_yearly", "yearly", "one_time"], default: "monthly" },
        amountPkr: { type: Number, default: 0 },
        amountCents: { type: Number, required: true, default: 0 },
        currency: { type: String, default: "PKR" },
        status: {
            type: String,
            enum: ["pending", "paid", "failed", "refunded", "partially_refunded", "disputed"],
            default: "pending",
            index: true,
        },
        refundStatus: { type: String, enum: ["none", "requested", "refunded"], default: "none" },
        refundAmountPkr: { type: Number, default: 0 },
        refundReason: { type: String, default: null },
        refundedAt: { type: Date, default: null },
        couponCode: { type: String, default: null },
        discountPkr: { type: Number, default: 0 },
        discountCents: { type: Number, default: 0 },
        taxPkr: { type: Number, default: 0 },
        invoiceNumber: { type: String, default: null },
        invoiceUrl: { type: String, default: null },
        failureReason: { type: String, default: null },
        planSnapshot: { type: mongoose.Schema.Types.Mixed, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        paidAt: { type: Date, default: null },
    },
    { timestamps: true }
);

paymentSchema.index({ provider: 1, externalEventId: 1 }, { unique: true, sparse: true });

export default mongoose.model("Payment", paymentSchema);
