import User from "../models/user.model.js";
import TeamMember from "../models/teamMember.model.js";
import { ROLES, WORKSPACE_ROLES, isPlatformRole, resolveWorkspaceOwnerId } from "../lib/rbac.js";
import { validateRoleAssignment } from "../middleware/rbac.js";
import { logAudit } from "../services/audit.service.js";
import { checkTeamSeatLimit } from "../services/quota.service.js";

function resolveWorkspaceRole(input) {
    const val = String(input || "").toUpperCase().trim();
    return Object.values(WORKSPACE_ROLES).includes(val) ? val : WORKSPACE_ROLES.EDITOR;
}

function resolveTargetWorkspace(req) {
    const me = req.user;
    if (isPlatformRole(me.role) && req.query.ownerId) {
        return String(req.query.ownerId);
    }
    return resolveWorkspaceOwnerId(me);
}

// GET /api/team/members
export const getTeamMembers = async (req, res) => {
    try {
        const ownerId = resolveTargetWorkspace(req);
        const members = [];

        const owner = await User.findById(ownerId).select("-password").lean();
        if (owner) {
            members.push({
                id: owner._id,
                name: owner.name,
                email: owner.email,
                image: owner.image,
                role: owner.role || ROLES.ADMIN,
                workspaceRole: owner.workspaceRole || WORKSPACE_ROLES.ORG_OWNER,
                maxCampaignBudgetApproval: null,
                isOwner: true,
                status: owner.status || "active",
            });
        }

        const rows = await TeamMember.find({ ownerId }).lean();
        for (const row of rows) {
            const user = /^[0-9a-fA-F]{24}$/.test(String(row.userId))
                ? await User.findById(row.userId).select("-password").lean().catch(() => null)
                : null;
            members.push({
                id: row.userId,
                name: user?.name || row.email || "Invited member",
                email: user?.email || row.email || null,
                image: user?.image || null,
                role: user?.role || row.role || ROLES.ADMIN,
                workspaceRole: user?.workspaceRole || row.workspaceRole || "VIEWER",
                maxCampaignBudgetApproval: row.maxCampaignBudgetApproval ?? null,
                isOwner: false,
                status: user ? "active" : row.status,
            });
        }

        const seatInfo = await checkTeamSeatLimit(ownerId).catch(() => ({ used: members.length, limit: null }));
        res.status(200).json({ success: true, workspaceOwner: ownerId, members, seatQuota: { used: seatInfo.used ?? members.length, limit: seatInfo.limit ?? null } });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// POST /api/team/invite { email, role }
export const inviteTeamMember = async (req, res) => {
    try {
        const ownerId = resolveTargetWorkspace(req);
        const email = String(req.body.email || "").trim().toLowerCase();
        const role = String(req.body.role || ROLES.ADMIN).toUpperCase();
        const workspaceRole = resolveWorkspaceRole(req.body.workspaceRole);
        const maxBudget = req.body.maxCampaignBudgetApproval != null && req.body.maxCampaignBudgetApproval !== ""
            ? Number(req.body.maxCampaignBudgetApproval)
            : null;
        if (!email) return res.status(400).json({ success: false, message: "email is required" });

        const check = validateRoleAssignment(req, role);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.message, code: check.code });

        const ownerUser = await User.findById(ownerId);
        if (!ownerUser) return res.status(404).json({ success: false, message: "Workspace not found" });
        if (email === ownerUser.email) {
            return res.status(400).json({ success: false, message: "The workspace owner is already a member." });
        }

        const seatCheck = await checkTeamSeatLimit(ownerId, { email });
        if (!seatCheck.allowed) {
            return res.status(402).json({
                success: false,
                code: seatCheck.code,
                used: seatCheck.used,
                limit: seatCheck.limit,
                message: seatCheck.message,
            });
        }

        const targetUser = await User.findOne({ email });
        if (targetUser) {
            if (isPlatformRole(targetUser.role) && !isPlatformRole(req.user.role)) {
                return res.status(403).json({
                    success: false,
                    message: "You cannot modify a Super Admin account.",
                    code: "FORBIDDEN_ROLE_ASSIGNMENT",
                });
            }
            targetUser.role = role;
            targetUser.workspaceRole = workspaceRole;
            targetUser.roleGrantedBy = String(req.user._id);
            targetUser.roleChangedAt = new Date();
            targetUser.workspace = { owner: ownerId, name: targetUser.workspace?.name || ownerUser.name };
            await targetUser.save();
        }

        const memberKey = targetUser ? String(targetUser._id) : email;
        await TeamMember.findOneAndUpdate(
            { ownerId, userId: memberKey },
            {
                $set: {
                    ownerId,
                    userId: memberKey,
                    email,
                    role,
                    workspaceRole,
                    maxCampaignBudgetApproval: maxBudget,
                    status: targetUser ? "active" : "invited",
                    invitedBy: String(req.user._id),
                },
            },
            { upsert: true, new: true, setDefaultsOnInsert: true }
        );

        await logAudit({
            req,
            action: "team.invite",
            resourceType: "team_member",
            resourceId: memberKey,
            workspaceOwnerId: ownerId,
            metadata: { email, role, workspaceRole },
        });

        res.status(200).json({
            success: true,
            message: targetUser ? "Member added to workspace" : "Invitation created",
            email,
            role,
            workspaceRole,
        });
    } catch (error) {
        if (error?.code === 11000) return res.status(409).json({ success: false, message: "That member is already in the workspace" });
        res.status(500).json({ success: false, message: error.message });
    }
};

// PATCH /api/team/members/:id/role { role }
export const updateMemberRole = async (req, res) => {
    try {
        const ownerId = resolveTargetWorkspace(req);
        const member = await User.findById(req.params.id).select("-password").lean();
        if (!member) return res.status(404).json({ success: false, message: "Member not found" });

        const memberOwner = resolveWorkspaceOwnerId(member);
        if (memberOwner !== ownerId && !isPlatformRole(req.user.role)) {
            return res.status(404).json({ success: false, message: "Member not found in this workspace", code: "WORKSPACE_NOT_FOUND" });
        }

        const role = String(req.body.role || ROLES.ADMIN).toUpperCase();
        const check = validateRoleAssignment(req, role);
        if (!check.ok) return res.status(check.status).json({ success: false, message: check.message, code: check.code });

        const workspaceRole = req.body.workspaceRole ? resolveWorkspaceRole(req.body.workspaceRole) : undefined;
        const maxBudget = req.body.maxCampaignBudgetApproval !== undefined
            ? (req.body.maxCampaignBudgetApproval === null || req.body.maxCampaignBudgetApproval === "" ? null : Number(req.body.maxCampaignBudgetApproval))
            : undefined;

        if (String(member._id) === ownerId && !isPlatformRole(req.user.role)) {
            return res.status(403).json({
                success: false,
                message: "Only a Super Admin may change the workspace owner's role.",
                code: "FORBIDDEN_ROLE_ASSIGNMENT",
            });
        }

        const userSet = { role, roleGrantedBy: String(req.user._id), roleChangedAt: new Date() };
        if (workspaceRole) userSet.workspaceRole = workspaceRole;
        const updated = await User.findByIdAndUpdate(
            member._id,
            { $set: userSet },
            { new: true }
        ).select("-password");

        const memberSet = { role };
        if (workspaceRole) memberSet.workspaceRole = workspaceRole;
        if (maxBudget !== undefined) memberSet.maxCampaignBudgetApproval = maxBudget;
        await TeamMember.updateOne({ ownerId, userId: String(member._id) }, { $set: memberSet });
        await logAudit({
            req,
            action: "team.role_update",
            resourceType: "user",
            resourceId: member._id,
            workspaceOwnerId: ownerId,
            metadata: { newRole: role, workspaceRole },
        });

        res.status(200).json({
            success: true,
            member: { id: updated._id, name: updated.name, email: updated.email, role: updated.role, workspaceRole: updated.workspaceRole },
        });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};

// DELETE /api/team/members/:id
export const removeTeamMember = async (req, res) => {
    try {
        const ownerId = resolveTargetWorkspace(req);
        const targetId = String(req.params.id);

        // Allow removing pending email invites directly
        if (!/^[0-9a-fA-F]{24}$/.test(targetId)) {
            const removed = await TeamMember.findOneAndDelete({ ownerId, userId: targetId });
            if (!removed) return res.status(404).json({ success: false, message: "Invitation not found" });
            return res.status(200).json({ success: true, message: "Invitation removed" });
        }

        const member = await User.findById(targetId).select("-password").lean();
        if (!member) return res.status(404).json({ success: false, message: "Member not found" });

        const memberOwner = resolveWorkspaceOwnerId(member);
        if (memberOwner !== ownerId && !isPlatformRole(req.user.role)) {
            return res.status(404).json({ success: false, message: "Member not found in this workspace", code: "WORKSPACE_NOT_FOUND" });
        }

        if (String(member._id) === ownerId) {
            return res.status(400).json({ success: false, message: "The workspace owner cannot be removed." });
        }

        if (!isPlatformRole(req.user.role) && isPlatformRole(member.role)) {
            return res.status(403).json({
                success: false,
                message: "You cannot remove a Super Admin.",
                code: "FORBIDDEN_ROLE_ASSIGNMENT",
            });
        }

        await TeamMember.deleteOne({ ownerId, userId: String(member._id) });
        // Restore removed user to their own isolated workspace with ADMIN role
        await User.updateOne(
            { _id: member._id, "workspace.owner": ownerId },
            {
                $set: {
                    workspace: { owner: String(member._id), name: member.name },
                    role: ROLES.ADMIN,
                    roleGrantedBy: String(req.user._id),
                    roleChangedAt: new Date(),
                },
            }
        );

        await logAudit({
            req,
            action: "team.remove",
            resourceType: "user",
            resourceId: member._id,
            workspaceOwnerId: ownerId,
        });

        res.status(200).json({ success: true, message: "Member removed from the workspace" });
    } catch (error) {
        res.status(500).json({ success: false, message: error.message });
    }
};
