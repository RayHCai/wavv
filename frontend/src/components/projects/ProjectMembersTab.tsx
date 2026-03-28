'use client';

import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Loader2, Users, Trash2, UserPlus } from 'lucide-react';
import {
    projectApi,
    ProjectMember,
    MembershipRole,
    type Project,
} from '@/lib/api';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useUser } from '@/contexts/UserContext';
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { MemberPickerDialog } from '@/components/dialogs/MemberPickerDialog';

interface ProjectMembersTabProps {
    project: Project;
}

export function ProjectMembersTab({ project }: ProjectMembersTabProps) {
    const { getToken } = useAuth();
    const { user } = useUser();

    const [members, setMembers] = useState<ProjectMember[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [updatingRoleForUserId, setUpdatingRoleForUserId] = useState<
        string | null
    >(null);
    const [memberToRemove, setMemberToRemove] = useState<ProjectMember | null>(
        null,
    );
    const [isRemoving, setIsRemoving] = useState(false);
    const [memberPickerOpen, setMemberPickerOpen] = useState(false);

    const loadMembers = useCallback(async () => {
        try {
            setIsLoading(true);
            const token = await getToken();
            if (!token) return;
            const response = await projectApi.getMembers(token, project.id);
            setMembers(response.data || []);
        } catch (err) {
            console.error('Error loading project members:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load members',
            );
        } finally {
            setIsLoading(false);
        }
    }, [project.id, getToken]);

    useEffect(() => {
        loadMembers();
    }, [loadMembers]);

    const handleRoleChange = async (userId: string, newRole: string) => {
        try {
            setUpdatingRoleForUserId(userId);
            const token = await getToken();
            if (!token) return;
            await projectApi.updateMemberRole(
                token,
                project.id,
                userId,
                newRole as MembershipRole,
            );
            toast.success('Member role updated');
            await loadMembers();
        } catch (err) {
            console.error('Error updating role:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to update role',
            );
        } finally {
            setUpdatingRoleForUserId(null);
        }
    };

    const handleRemoveMember = async () => {
        if (!memberToRemove) return;
        try {
            setIsRemoving(true);
            const token = await getToken();
            if (!token) return;
            await projectApi.removeMember(token, project.id, memberToRemove.id);
            toast.success(`${memberToRemove.email} removed from project`);
            setMemberToRemove(null);
            await loadMembers();
        } catch (err) {
            console.error('Error removing member:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to remove member',
            );
        } finally {
            setIsRemoving(false);
        }
    };

    const isCurrentUser = (member: ProjectMember) => member.id === user?.id;

    const getRoleLabel = (role: MembershipRole) => {
        switch (role) {
            case 'OWNER':
                return 'Owner';
            case 'MEMBER':
                return 'Member';
            case 'GUEST':
                return 'Guest';
            default:
                return role;
        }
    };

    return (
        <>
            {/* Header with add button */}
            <div className="flex items-center justify-between mb-4">
                <div>
                    <h3 className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100">
                        Project Members
                    </h3>
                    <p className="text-[11px] text-dashboard-text-muted dark:text-gray-400 mt-0.5">
                        Manage who has access to this project
                    </p>
                </div>
                <Button
                    variant="default"
                    size="sm"
                    onClick={() => setMemberPickerOpen(true)}
                    className="rounded-xl text-[11px] h-8 cursor-pointer"
                >
                    <UserPlus className="h-3.5 w-3.5 mr-1.5" />
                    Add Members
                </Button>
            </div>

            {/* Members list */}
            <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden">
                {isLoading ? (
                    <div className="flex items-center justify-center py-12">
                        <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
                    </div>
                ) : members.length === 0 ? (
                    <div className="text-center py-12 text-dashboard-text-muted dark:text-gray-400">
                        <Users className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                        <p className="text-[11px]">
                            No members in this project yet.
                        </p>
                    </div>
                ) : (
                    <div className="p-4 space-y-2">
                        {members.map((member) => {
                            const isMe = isCurrentUser(member);
                            const isUpdating =
                                updatingRoleForUserId === member.id;

                            const initials =
                                member.firstName && member.lastName
                                    ? `${member.firstName[0]}${member.lastName[0]}`.toUpperCase()
                                    : member.email
                                          .substring(0, 2)
                                          .toUpperCase();

                            return (
                                <div
                                    key={member.id}
                                    className="flex items-center justify-between p-4 rounded-xl hover:bg-accent-hover/50 dark:hover:bg-gray-800/30 transition-colors"
                                >
                                    <div className="flex items-center gap-3 flex-1 min-w-0">
                                        <div className="h-10 w-10 rounded-full bg-dashboard-text-primary dark:bg-gray-700 flex items-center justify-center shrink-0">
                                            <span className="text-[11px] font-bold text-white dark:text-gray-200">
                                                {initials}
                                            </span>
                                        </div>

                                        <div className="flex-1 min-w-0">
                                            <div className="flex items-center gap-2 mb-1">
                                                <div className="text-[12px] font-semibold text-dashboard-text-primary dark:text-gray-100 truncate">
                                                    {member.firstName &&
                                                    member.lastName
                                                        ? `${member.firstName} ${member.lastName}`
                                                        : member.email}
                                                </div>
                                                {isMe && (
                                                    <span className="inline-flex items-center px-2 py-0.5 rounded text-[9px] font-bold bg-accent-subtle text-dashboard-text-muted dark:bg-gray-800 dark:text-gray-400 uppercase">
                                                        YOU
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-[11px] text-dashboard-text-muted dark:text-gray-400 truncate">
                                                {member.email}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-2 ml-4">
                                        <Select
                                            value={member.projectRole}
                                            onValueChange={(newRole) =>
                                                handleRoleChange(
                                                    member.id,
                                                    newRole,
                                                )
                                            }
                                            disabled={isUpdating}
                                        >
                                            <SelectTrigger className="w-[120px] h-8 rounded-lg border-dashboard-border dark:border-gray-700 text-[11px]">
                                                <SelectValue>
                                                    {isUpdating ? (
                                                        <div className="flex items-center gap-1.5">
                                                            <Loader2 className="h-3 w-3 animate-spin" />
                                                            <span className="text-[10px]">
                                                                Updating...
                                                            </span>
                                                        </div>
                                                    ) : (
                                                        <span className="text-[11px] font-medium text-dashboard-text-primary dark:text-gray-100">
                                                            {getRoleLabel(
                                                                member.projectRole,
                                                            )}
                                                        </span>
                                                    )}
                                                </SelectValue>
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="OWNER">
                                                    Owner
                                                </SelectItem>
                                                <SelectItem value="MEMBER">
                                                    Member
                                                </SelectItem>
                                                <SelectItem value="GUEST">
                                                    Guest
                                                </SelectItem>
                                            </SelectContent>
                                        </Select>

                                        <Button
                                            variant="ghost"
                                            size="icon-sm"
                                            onClick={() =>
                                                setMemberToRemove(member)
                                            }
                                            title="Remove member"
                                            className="rounded-lg hover:bg-accent-subtle dark:hover:bg-gray-800 h-8 w-8 cursor-pointer"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Member Picker Dialog */}
            <MemberPickerDialog
                type="project"
                targetId={project.id}
                targetName={project.name}
                existingMembers={members.map((m) => ({
                    id: m.id,
                    email: m.email,
                    firstName: m.firstName ?? undefined,
                    lastName: m.lastName ?? undefined,
                }))}
                onSuccess={loadMembers}
                open={memberPickerOpen}
                onOpenChange={setMemberPickerOpen}
            />

            {/* Remove Confirmation Dialog */}
            <Dialog
                open={!!memberToRemove}
                onOpenChange={(open) => !open && setMemberToRemove(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Remove Member</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to remove{' '}
                            {memberToRemove?.email} from this project? They will
                            lose access to all project tasks and documents.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setMemberToRemove(null)}
                            disabled={isRemoving}
                            className="cursor-pointer"
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleRemoveMember}
                            disabled={isRemoving}
                            className="cursor-pointer"
                        >
                            {isRemoving ? (
                                <>
                                    <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                    Removing...
                                </>
                            ) : (
                                'Remove Member'
                            )}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
