import mongoose from "mongoose";

const agentStepSchema = new mongoose.Schema(
    {
        agentName: { type: String, required: true },
        status: { type: String, enum: ["pending", "running", "completed", "failed", "skipped"], default: "pending" },
        providerId: { type: String, default: null },
        modelId: { type: String, default: null },
        latencyMs: { type: Number, default: 0 },
        summary: { type: String, default: "" },
        error: { type: String, default: null },
        startedAt: { type: Date, default: null },
        finishedAt: { type: Date, default: null },
    },
    { _id: false }
);

const aiAgentRunSchema = new mongoose.Schema(
    {
        runId: { type: String, required: true, unique: true, index: true },
        workspaceOwnerId: { type: String, required: true, index: true },
        userId: { type: String, default: null },
        workflowType: {
            type: String,
            enum: ["composer_multi_platform", "single_post_intelligence", "seo_optimization", "analytics_insights", "weekly_plan", "content_batch", "inbox_reply"],
            required: true,
            index: true,
        },
        status: {
            type: String,
            enum: ["running", "awaiting_approval", "completed", "partial", "failed", "cancelled"],
            default: "running",
            index: true,
        },
        platforms: [{ type: String }],
        steps: [agentStepSchema],
        inputSummary: { type: String, default: "" },
        outputsSummary: { type: String, default: "" },
        resumableState: { type: mongoose.Schema.Types.Mixed, default: {} },
        cancelledAt: { type: Date, default: null },
    },
    { timestamps: true }
);

export default mongoose.model("AiAgentRun", aiAgentRunSchema);
