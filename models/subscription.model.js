import mongoose from "mongoose";

const invoiceSchema = new mongoose.Schema(
    {
        invoiceNumber: { type: String, required: true },
        amountCents: { type: Number, required: true },
        currency: { type: String, default: "usd" },
        status: { type: String, enum: ["paid", "open", "void", "failed"], default: "paid" },
        externalId: { type: String, default: null },
        hostedUrl: { type: String, default: null },
        issuedAt: { type: Date, default: Date.now },
    },
    { _id: true }
);

const subscriptionSchema = new mongoose.Schema(
    {
        workspaceOwnerId: { type: String, required: true, unique: true, index: true },
        plan: { type: String, enum: ["free", "pro", "agency", "enterprise"], default: "free", index: true },
        status: {
            type: String,
            enum: ["active", "trialing", "past_due", "canceled", "incomplete"],
            default: "active",
            index: true,
        },
        billingCycle: { type: String, enum: ["monthly", "yearly"], default: "monthly" },
        stripeCustomerId: { type: String, default: null, index: true },
        stripeSubscriptionId: { type: String, default: null, index: true },
        currentPeriodStart: { type: Date, default: Date.now },
        currentPeriodEnd: { type: Date, default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) },
        cancelAtPeriodEnd: { type: Boolean, default: false },
        limits: {
            postsPerMonth: { type: Number, default: 30 },
            aiCallsPerMonth: { type: Number, default: 100 },
            socialAccounts: { type: Number, default: 4 },
            teamMembers: { type: Number, default: 2 },
            storageMb: { type: Number, default: 500 },
        },
        invoices: [invoiceSchema],
        lastSyncedAt: { type: Date, default: Date.now },
    },
    { timestamps: true }
);

export default mongoose.model("Subscription", subscriptionSchema);
