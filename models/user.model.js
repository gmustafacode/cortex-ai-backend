import mongoose from "mongoose";
import { ROLES, DEFAULT_ROLE } from "../lib/rbac.js";

const userSchema = new mongoose.Schema({
    name: { type: String, required: true },
    email: { type: String, required: true, unique: true },
    password: { type: String },
    emailVerified: { type: Date, default: null },
    image: { type: String, default: null },
    providers: [{
        provider: { type: String, enum: ['email', 'google', 'github'], required: true },
        providerId: { type: String, required: true },
        linkedAt: { type: Date, default: Date.now }
    }],
    googleId: { type: String, default: null },
    githubId: { type: String, default: null },
    // ---- RBAC fields ----
    role: {
        type: String,
        enum: Object.values(ROLES),
        default: DEFAULT_ROLE,
    },
    // Workspace/business association: each user belongs to exactly one
    // business workspace. The creator's user id owns the workspace.
    workspace: {
        owner: { type: String, default: null },   // user id that created the workspace
        name: { type: String, default: null },
    },
    // Account status: "active" | "suspended" | "blocked" + active toggle & brute-force lock
    status: { type: String, enum: ["active", "suspended", "blocked"], default: "active" },
    isActive: { type: Boolean, default: true },
    deactivatedAt: { type: Date, default: null },
    isBlocked: { type: Boolean, default: false },
    blockedReason: { type: String, default: null },
    blockedAt: { type: Date, default: null },
    suspendedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    lastSuperAdminLoginAt: { type: Date, default: null },
    failedLoginAttempts: { type: Number, default: 0 },
    lockUntil: { type: Date, default: null },
    // Granular workspace role & custom role support (does not weaken ROLES)
    workspaceRole: { type: String, default: "ORG_OWNER" },
    customRoleId: { type: mongoose.Schema.Types.ObjectId, ref: "Role", default: null },
    customPermissions: [{ type: String }],
    allowedPlatforms: [{ type: String }],
    disabledPlatforms: [{ type: String }],
    // Role assignment metadata
    roleGrantedBy: { type: String, default: null }, // user id that last changed the role
    roleChangedAt: { type: Date, default: null },
}, { timestamps: true });

userSchema.index({ 'providers.provider': 1, 'providers.providerId': 1 }, { unique: true, sparse: true });

// Existing users keep working: on creation the schema default assigns
// ADMIN when no role is supplied.
export default mongoose.model("User", userSchema);
