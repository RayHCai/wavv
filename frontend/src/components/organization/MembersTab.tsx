'use client';

import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Loader2,
    CheckCircle2,
    Mail,
    Search,
    Users,
    Trash2,
    RefreshCw,
    Clock,
    XCircle,
    Send,
} from 'lucide-react';
import {
    organizationApi,
    OrganizationMember,
    OrganizationRole,
    AccessLinkListItem,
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

interface MembersTabProps {
    organizationId?: string;
}

export function MembersTab({ organizationId }: MembersTabProps) {
    const { getToken } = useAuth();
    const { user } = useUser();

    // Members state
    const [members, setMembers] = useState<OrganizationMember[]>([]);
    const [isLoadingMembers, setIsLoadingMembers] = useState(false);
    const [memberSearch, setMemberSearch] = useState('');
    const [updatingRoleForUserId, setUpdatingRoleForUserId] = useState<
        string | null
    >(null);
    const [memberToRemove, setMemberToRemove] =
        useState<OrganizationMember | null>(null);
    const [isRemovingMember, setIsRemovingMember] = useState(false);

    // Invites state
    const [invites, setInvites] = useState<AccessLinkListItem[]>([]);
    const [isLoadingInvites, setIsLoadingInvites] = useState(false);
    const [resendingLinkId, setResendingLinkId] = useState<string | null>(null);
    const [revokingLinkId, setRevokingLinkId] = useState<string | null>(null);

    // Invite form state
    const [inviteEmail, setInviteEmail] = useState('');
    const [inviteFirstName, setInviteFirstName] = useState('');
    const [inviteLastName, setInviteLastName] = useState('');
    const [isInviting, setIsInviting] = useState(false);
    const [inviteSuccess, setInviteSuccess] = useState<string | null>(null);

    // Sub-tab state
    const [activeSubTab, setActiveSubTab] = useState<'members' | 'invites'>(
        'members',
    );

    const loadMembers = useCallback(async () => {
        if (!organizationId) return;
        try {
            setIsLoadingMembers(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.getMembers(
                token,
                organizationId,
            );
            setMembers(response.data || []);
        } catch (err) {
            console.error('Error loading members:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load members',
            );
        } finally {
            setIsLoadingMembers(false);
        }
    }, [organizationId, getToken]);

    const loadInvites = useCallback(async () => {
        if (!organizationId) return;
        try {
            setIsLoadingInvites(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.listAccessLinks(
                token,
                organizationId,
            );
            setInvites(response.data || []);
        } catch (err) {
            console.error('Error loading invites:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load invites',
            );
        } finally {
            setIsLoadingInvites(false);
        }
    }, [organizationId, getToken]);

    useEffect(() => {
        if (organizationId) {
            loadMembers();
            loadInvites();
        }
    }, [organizationId, loadMembers, loadInvites]);

    const handleInviteMember = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!inviteEmail.trim() || !organizationId) return;

        try {
            setIsInviting(true);
            setInviteSuccess(null);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await organizationApi.inviteMember(
                token,
                organizationId,
                inviteEmail.trim(),
                inviteFirstName.trim() || undefined,
                inviteLastName.trim() || undefined,
            );
            toast.success(`Invitation sent to ${inviteEmail}`);
            setInviteSuccess(`Invitation sent to ${inviteEmail}`);
            setInviteEmail('');
            setInviteFirstName('');
            setInviteLastName('');
            await loadInvites();
        } catch (err) {
            console.error('Error inviting member:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to send invitation',
            );
        } finally {
            setIsInviting(false);
        }
    };

    const handleRoleChange = async (userId: string, newRoleId: string) => {
        if (!organizationId) return;
        try {
            setUpdatingRoleForUserId(userId);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            await organizationApi.updateMemberRole(
                token,
                organizationId,
                userId,
                newRoleId as OrganizationRole,
            );
            toast.success('Member role updated successfully');
            await loadMembers();
        } catch (err) {
            console.error('Error updating member role:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to update member role',
            );
        } finally {
            setUpdatingRoleForUserId(null);
        }
    };

    const handleRemoveMember = async () => {
        if (!organizationId || !memberToRemove) return;
        try {
            setIsRemovingMember(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            await organizationApi.removeMember(
                token,
                organizationId,
                memberToRemove.id,
            );
            toast.success(
                `${memberToRemove.email} has been removed from the organization`,
            );
            setMemberToRemove(null);
            await loadMembers();
        } catch (err) {
            console.error('Error removing member:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to remove member',
            );
        } finally {
            setIsRemovingMember(false);
        }
    };

    const handleResendInvite = async (linkId: string) => {
        if (!organizationId) return;
        try {
            setResendingLinkId(linkId);
            const token = await getToken();
            if (!token) return;
            await organizationApi.resendInvite(token, organizationId, linkId);
            toast.success('Invitation resent successfully');
        } catch (err) {
            console.error('Error resending invite:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to resend invitation',
            );
        } finally {
            setResendingLinkId(null);
        }
    };

    const handleRevokeInvite = async (linkId: string) => {
        if (!organizationId) return;
        try {
            setRevokingLinkId(linkId);
            const token = await getToken();
            if (!token) return;
            await organizationApi.archiveInvite(token, organizationId, linkId);
            toast.success('Invitation revoked');
            await loadInvites();
        } catch (err) {
            console.error('Error revoking invite:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to revoke invitation',
            );
        } finally {
            setRevokingLinkId(null);
        }
    };

    const isCurrentUser = (member: OrganizationMember) =>
        member.id === user?.id;

    const filteredMembers = members.filter((member) => {
        if (!memberSearch) return true;
        const search = memberSearch.toLowerCase();
        return (
            member.email.toLowerCase().includes(search) ||
            (member.firstName &&
                member.firstName.toLowerCase().includes(search)) ||
            (member.lastName && member.lastName.toLowerCase().includes(search))
        );
    });

    const pendingInvites = invites.filter((i) => i.status === 'pending');
    const otherInvites = invites.filter((i) => i.status !== 'pending');

    const getStatusBadge = (status: string) => {
        switch (status) {
            case 'pending':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-amber-50 text-amber-600">
                        <Clock className="h-2.5 w-2.5" />
                        Pending
                    </span>
                );
            case 'accepted':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-gray-50 text-[color:var(--accent-teal)]">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        Accepted
                    </span>
                );
            case 'expired':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-gray-50 text-[color:var(--destructive)]">
                        <XCircle className="h-2.5 w-2.5" />
                        Expired
                    </span>
                );
            case 'archived':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-gray-50 text-gray-500">
                        Revoked
                    </span>
                );
            default:
                return null;
        }
    };

    return (
        <>
            {/* Sub-tabs: Members | Invites */}
            <div className="flex items-center gap-1 mb-1.5 bg-gray-50 rounded-sm p-1 shadow-sm">
                <button
                    onClick={() => setActiveSubTab('members')}
                    className={`flex-1 px-2 py-2 rounded-sm text-[8px] font-medium transition-colors cursor-pointer ${
                        activeSubTab === 'members'
                            ? 'bg-card text-gray-900 shadow-sm'
                            : 'text-gray-500 hover:text-gray-900'
                    }`}
                >
                    Members ({members.length})
                </button>
                <button
                    onClick={() => setActiveSubTab('invites')}
                    className={`flex-1 px-2 py-2 rounded-sm text-[8px] font-medium transition-colors cursor-pointer ${
                        activeSubTab === 'invites'
                            ? 'bg-card text-gray-900 shadow-sm'
                            : 'text-gray-500 hover:text-gray-900'
                    }`}
                >
                    Invites{' '}
                    {pendingInvites.length > 0 && (
                        <span className="ml-1 px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-700 text-[9px] font-bold">
                            {pendingInvites.length}
                        </span>
                    )}
                </button>
            </div>

            {activeSubTab === 'members' ? (
                <>
                    {/* Team Members Card */}
                    <div className="bg-card rounded-sm border border-gray-200 shadow-sm overflow-hidden">
                        {/* Search Bar */}
                        <div className="px-5 py-2 border-b border-[color:var(--gray-100)]">
                            <div className="relative">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-500" />
                                <Input
                                    placeholder="Search members..."
                                    value={memberSearch}
                                    onChange={(e) =>
                                        setMemberSearch(e.target.value)
                                    }
                                    className="pl-9 h-9 rounded-sm border-[1.5px] border-gray-200 text-[8px] focus:border-primary focus:ring-1 focus:ring-[rgba(0,0,0,0.1)]"
                                />
                            </div>
                        </div>

                        {/* Card Content */}
                        {!organizationId ? (
                            <div className="text-center py-12 text-gray-500 text-[8px]">
                                <p>Unable to load organization information.</p>
                            </div>
                        ) : isLoadingMembers ? null : filteredMembers.length ===
                          0 ? (
                            <div className="text-center py-12 text-gray-500">
                                <Users className="h-9 w-9 mx-auto mb-2 opacity-40" />
                                <p className="text-[8px]">
                                    {memberSearch
                                        ? 'No members match your search.'
                                        : 'No members found in your organization.'}
                                </p>
                            </div>
                        ) : (
                            <div className="p-2 space-y-1.5">
                                {filteredMembers.map((member) => {
                                    const memberRole = member.organizationRole;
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
                                            className="flex items-center justify-between p-2 rounded-sm hover:bg-gray-50 transition-colors"
                                        >
                                            <div className="flex items-center gap-1.5 flex-1 min-w-0">
                                                <div className="h-9 w-9 rounded-full bg-primary flex items-center justify-center shrink-0">
                                                    <span className="text-[8px] font-bold text-white">
                                                        {initials}
                                                    </span>
                                                </div>

                                                <div className="flex-1 min-w-0">
                                                    <div className="flex items-center gap-1.5 mb-1">
                                                        <div className="text-[9px] font-semibold text-gray-900 truncate">
                                                            {member.firstName &&
                                                            member.lastName
                                                                ? `${member.firstName} ${member.lastName}`
                                                                : member.email}
                                                        </div>
                                                        {isMe && (
                                                            <span className="inline-flex items-center px-2 py-0.5 rounded text-[9px] font-bold bg-gray-50 text-gray-500 uppercase">
                                                                YOU
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-[8px] text-gray-500 truncate">
                                                        {member.email}
                                                    </div>
                                                    <div className="flex items-center gap-1.5 mt-1.5">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent-teal)]"></span>
                                                            <span className="text-[10px] text-gray-500">
                                                                Active
                                                            </span>
                                                        </div>
                                                        <span className="text-gray-200">
                                                            &bull;
                                                        </span>
                                                        <span className="text-[10px] text-gray-500 tabular-nums">
                                                            {new Date(
                                                                member.createdAt,
                                                            ).toLocaleDateString()}
                                                        </span>
                                                    </div>
                                                </div>
                                            </div>

                                            <div className="flex items-center gap-1.5 ml-4">
                                                <Select
                                                    value={memberRole}
                                                    onValueChange={(newRole) =>
                                                        handleRoleChange(
                                                            member.id,
                                                            newRole,
                                                        )
                                                    }
                                                    disabled={
                                                        isMe || isUpdating
                                                    }
                                                >
                                                    <SelectTrigger className="w-[140px] h-8 rounded-sm border-gray-200 text-[8px]">
                                                        <SelectValue>
                                                            {isUpdating ? (
                                                                <div className="flex items-center gap-1.5">
                                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                                    <span className="text-[10px]">
                                                                        Updating...
                                                                    </span>
                                                                </div>
                                                            ) : (
                                                                <span className="text-[8px] font-medium text-gray-900">
                                                                    {memberRole ===
                                                                    'ADMIN'
                                                                        ? 'Admin'
                                                                        : memberRole ===
                                                                            'GUEST'
                                                                          ? 'Guest'
                                                                          : 'Member'}
                                                                </span>
                                                            )}
                                                        </SelectValue>
                                                    </SelectTrigger>
                                                    <SelectContent>
                                                        <SelectItem value="ADMIN">
                                                            Admin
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
                                                        setMemberToRemove(
                                                            member,
                                                        )
                                                    }
                                                    disabled={isMe}
                                                    title={
                                                        isMe
                                                            ? 'You cannot remove yourself'
                                                            : 'Remove member'
                                                    }
                                                    className="rounded-sm hover:bg-gray-50 h-7 w-7 cursor-pointer"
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

                    {/* Invite Members Card */}
                    <div className="bg-card rounded-sm border border-gray-200 shadow-sm overflow-hidden mt-4">
                        <div className="p-5">
                            {inviteSuccess && (
                                <div className="mb-1.5 p-2.5 rounded-sm bg-gray-50 text-[color:var(--accent-teal)] text-[8px] flex items-center gap-1.5">
                                    <CheckCircle2 className="h-3 w-3" />
                                    {inviteSuccess}
                                </div>
                            )}

                            {!organizationId ? (
                                <div className="text-center py-10 text-gray-500 text-[8px]">
                                    <p>
                                        Unable to load organization information.
                                    </p>
                                </div>
                            ) : (
                                <div className="flex items-start gap-1.5">
                                    <div className="w-12 h-12 rounded-sm bg-gray-50 flex items-center justify-center shrink-0">
                                        <Mail className="h-5 w-5 text-gray-500" />
                                    </div>

                                    <div className="flex-1 min-w-0">
                                        <h3 className="font-semibold tracking-[-0.02em] text-[10px] text-gray-900 mb-1">
                                            Invite a team member
                                        </h3>
                                        <p className="text-[8px] text-gray-500 mb-1.5">
                                            They&apos;ll receive a link to join
                                            your organization
                                        </p>

                                        <form onSubmit={handleInviteMember}>
                                            <div className="flex items-center gap-1.5 mb-1.5">
                                                <Input
                                                    type="text"
                                                    placeholder="First name"
                                                    value={inviteFirstName}
                                                    onChange={(e) =>
                                                        setInviteFirstName(
                                                            e.target.value,
                                                        )
                                                    }
                                                    className="flex-1 h-9 rounded-sm border-[1.5px] border-gray-200 text-[8px]"
                                                />
                                                <Input
                                                    type="text"
                                                    placeholder="Last name"
                                                    value={inviteLastName}
                                                    onChange={(e) =>
                                                        setInviteLastName(
                                                            e.target.value,
                                                        )
                                                    }
                                                    className="flex-1 h-9 rounded-sm border-[1.5px] border-gray-200 text-[8px]"
                                                />
                                            </div>
                                            <div className="flex items-center gap-1.5">
                                                <Input
                                                    type="email"
                                                    placeholder="email@example.com"
                                                    value={inviteEmail}
                                                    onChange={(e) =>
                                                        setInviteEmail(
                                                            e.target.value,
                                                        )
                                                    }
                                                    className="flex-1 h-9 rounded-sm border-[1.5px] border-gray-200 text-[8px]"
                                                    required
                                                />
                                                <Button
                                                    type="submit"
                                                    variant="default"
                                                    size="default"
                                                    disabled={
                                                        isInviting ||
                                                        !inviteEmail.trim()
                                                    }
                                                    className="rounded-sm h-9 text-[8px] px-2 cursor-pointer"
                                                >
                                                    {isInviting ? (
                                                        <>
                                                            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                                                            Sending...
                                                        </>
                                                    ) : (
                                                        'Send Invite'
                                                    )}
                                                </Button>
                                            </div>
                                        </form>
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </>
            ) : (
                /* Invites Tab */
                <div className="bg-card rounded-sm border border-gray-200 shadow-sm overflow-hidden">
                    {isLoadingInvites ? (
                        <div className="flex items-center justify-center py-12">
                            <Loader2 className="h-5 w-5 animate-spin text-gray-500" />
                        </div>
                    ) : invites.length === 0 ? (
                        <div className="text-center py-12 text-gray-500">
                            <Mail className="h-9 w-9 mx-auto mb-2 opacity-40" />
                            <p className="text-[8px]">
                                No invitations sent yet.
                            </p>
                        </div>
                    ) : (
                        <div className="divide-y divide-[color:var(--gray-100)]">
                            {/* Pending invites first */}
                            {pendingInvites.length > 0 && (
                                <div>
                                    <div className="px-5 py-2 bg-amber-50/50">
                                        <h4 className="text-[8px] font-semibold uppercase tracking-[0.2em] text-amber-700">
                                            Pending ({pendingInvites.length})
                                        </h4>
                                    </div>
                                    <div className="p-2 space-y-1.5">
                                        {pendingInvites.map((invite) => (
                                            <InviteRow
                                                key={invite.id}
                                                invite={invite}
                                                getStatusBadge={getStatusBadge}
                                                onResend={handleResendInvite}
                                                onRevoke={handleRevokeInvite}
                                                resendingLinkId={
                                                    resendingLinkId
                                                }
                                                revokingLinkId={revokingLinkId}
                                            />
                                        ))}
                                    </div>
                                </div>
                            )}

                            {/* Other invites */}
                            {otherInvites.length > 0 && (
                                <div>
                                    <div className="px-5 py-2 bg-gray-50/50">
                                        <h4 className="text-[8px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            History ({otherInvites.length})
                                        </h4>
                                    </div>
                                    <div className="p-2 space-y-1.5">
                                        {otherInvites.map((invite) => (
                                            <InviteRow
                                                key={invite.id}
                                                invite={invite}
                                                getStatusBadge={getStatusBadge}
                                                onResend={handleResendInvite}
                                                onRevoke={handleRevokeInvite}
                                                resendingLinkId={
                                                    resendingLinkId
                                                }
                                                revokingLinkId={revokingLinkId}
                                            />
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Confirmation Dialog for Member Removal */}
            <Dialog
                open={!!memberToRemove}
                onOpenChange={(open) => !open && setMemberToRemove(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Remove Member</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to remove{' '}
                            {memberToRemove?.email} from the organization? This
                            action will deactivate their account and remove all
                            their access.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setMemberToRemove(null)}
                            disabled={isRemovingMember}
                            className="cursor-pointer"
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleRemoveMember}
                            disabled={isRemovingMember}
                            className="cursor-pointer"
                        >
                            {isRemovingMember ? (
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

function InviteRow({
    invite,
    getStatusBadge,
    onResend,
    onRevoke,
    resendingLinkId,
    revokingLinkId,
}: {
    invite: AccessLinkListItem;
    getStatusBadge: (status: string) => React.ReactNode;
    onResend: (linkId: string) => void;
    onRevoke: (linkId: string) => void;
    resendingLinkId: string | null;
    revokingLinkId: string | null;
}) {
    const name =
        invite.firstName || invite.lastName
            ? `${invite.firstName || ''} ${invite.lastName || ''}`.trim()
            : null;

    const inviterName =
        invite.createdBy?.firstName || invite.createdBy?.lastName
            ? `${invite.createdBy.firstName || ''} ${invite.createdBy.lastName || ''}`.trim()
            : invite.createdBy?.email;

    return (
        <div className="flex items-center justify-between p-2 rounded-sm hover:bg-gray-50 transition-colors">
            <div className="flex items-center gap-1.5 flex-1 min-w-0">
                <div className="h-9 w-9 rounded-full bg-gray-50 flex items-center justify-center shrink-0">
                    <Send className="h-4 w-4 text-gray-500" />
                </div>

                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 mb-1">
                        <div className="text-[9px] font-semibold text-gray-900 truncate">
                            {invite.email}
                        </div>
                        {getStatusBadge(invite.status)}
                    </div>
                    {name && (
                        <div className="text-[8px] text-gray-500 truncate">
                            {name}
                        </div>
                    )}
                    <div className="flex items-center gap-1.5 mt-1">
                        <span className="text-[10px] text-gray-500 tabular-nums">
                            Sent{' '}
                            {new Date(invite.createdAt).toLocaleDateString()}
                        </span>
                        {inviterName && (
                            <>
                                <span className="text-gray-200">&bull;</span>
                                <span className="text-[10px] text-gray-500">
                                    by {inviterName}
                                </span>
                            </>
                        )}
                        {invite.expiresAt && (
                            <>
                                <span className="text-gray-200">&bull;</span>
                                <span className="text-[10px] text-gray-500 tabular-nums">
                                    Expires{' '}
                                    {new Date(
                                        invite.expiresAt,
                                    ).toLocaleDateString()}
                                </span>
                            </>
                        )}
                    </div>
                </div>
            </div>

            {invite.status === 'pending' && (
                <div className="flex items-center gap-1.5 ml-4">
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => onResend(invite.id)}
                        disabled={resendingLinkId === invite.id}
                        title="Resend invitation"
                        className="rounded-sm hover:bg-gray-50 h-7 w-7 cursor-pointer"
                    >
                        {resendingLinkId === invite.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <RefreshCw className="h-3.5 w-3.5" />
                        )}
                    </Button>
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => onRevoke(invite.id)}
                        disabled={revokingLinkId === invite.id}
                        title="Revoke invitation"
                        className="rounded-sm hover:bg-gray-50 text-[color:var(--destructive)] h-7 w-7 cursor-pointer"
                    >
                        {revokingLinkId === invite.id ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                            <XCircle className="h-3.5 w-3.5" />
                        )}
                    </Button>
                </div>
            )}
        </div>
    );
}
