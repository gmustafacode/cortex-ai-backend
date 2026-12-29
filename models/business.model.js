import mongoose from "mongoose";

const productSchema = new mongoose.Schema(
    {
        name: { type: String, required: true, trim: true },
        description: { type: String, default: "" },
        price: { type: Number, default: null },
        currency: { type: String, default: "USD" },
        url: { type: String, default: null },
        imageUrl: { type: String, default: null },
        category: { type: String, default: null },
        tags: [{ type: String }],
    },
    { _id: true, timestamps: true }
);

const businessSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        name: { type: String, required: true, trim: true },
        category: { type: String, default: "General" },
        description: { type: String, default: "" },
        website: { type: String, default: null },
        email: { type: String, default: null },
        phone: { type: String, default: null },
        location: { type: String, default: null },
        logoUrl: { type: String, default: null },
        brandIdentity: {
            primaryColor: { type: String, default: "#6366f1" },
            secondaryColor: { type: String, default: "#0f172a" },
            tone: { type: String, default: "Professional" },
            targetAudience: { type: String, default: "" },
            valueProposition: { type: String, default: "" },
            keywords: [{ type: String }],
            avoidTerms: [{ type: String }],
        },
        products: [productSchema],
        isDefault: { type: Boolean, default: false },
    },
    { timestamps: true }
);

businessSchema.index({ workspaceOwnerId: 1, name: 1 });

export default mongoose.model("Business", businessSchema);
