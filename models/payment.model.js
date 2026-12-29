import mongoose from "mongoose";

const paymentSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, index: true },
        provider: { type: String, enum: ["paddle", "safepay", "stripe", "manual", "complimentary"], required: true, index: true },
        externalEventId: { type: String, default: null },
        externalTransactionId: { type: String, default: null, index: true },
        planId: { type: String, default: "free" },
        billingCycle: { type: String, enum: ["monthly", "yearly", "one_time"], default: "monthly" },
        amountCents: { type: Number, required: true, default: 0 },
        currency: { type: String, default: "usd" },
        status: {
            type: String,
            enum: ["pending", "paid", "failed", "refunded", "partially_refunded", "disputed"],
            default: "pending",
            index: true,
        },
        refundStatus: { type: String, enum: ["none", "requested", "refunded"], default: "none" },
        couponCode: { type: String, default: null },
        discountCents: { type: Number, default: 0 },
        invoiceNumber: { type: String, default: null },
        invoiceUrl: { type: String, default: null },
        failureReason: { type: String, default: null },
        metadata: { type: mongoose.Schema.Types.Mixed, default: {} },
        paidAt: { type: Date, default: null },
    },
    { timestamps: true }
);

paymentSchema.index({ provider: 1, externalEventId: 1 }, { unique: true, sparse: true });

export default mongoose.model("Payment", paymentSchema);
