'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import {
    Loader2,
    CheckCircle2,
    Mail,
    Search,
    Users,
    RefreshCw,
    XCircle,
    Send,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
} from 'lucide-react';
import { InviteStatusBadge } from '@/components/shared/InviteStatusBadge';
import {
    organizationApi,
    OrganizationMember,
    OrganizationRole,
    PaginatedMembersResponse,
    AccessLinkListItem,
} from '@/lib/api';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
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

// ─── Constants ───────────────────────────────────────────────────────────────

const ITEMS_PER_PAGE = 10;

const AVATAR_COLORS = [
    'bg-emerald-700',
    'bg-teal-600',
    'bg-sky-700',
    'bg-violet-700',
    'bg-rose-700',
    'bg-amber-700',
    'bg-stone-700',
    'bg-slate-700',
    'bg-cyan-700',
    'bg-indigo-700',
];

// ─── Helpers ─────────────────────────────────────────────────────────────────

function getAvatarColor(id: string): string {
    let hash = 0;
    for (let i = 0; i < id.length; i++) {
        hash = id.charCodeAt(i) + ((hash << 5) - hash);
    }
    return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

function getInitials(member: OrganizationMember): string {
    if (member.firstName && member.lastName) {
        return `${member.firstName[0]}${member.lastName[0]}`.toUpperCase();
    }
    return member.email.substring(0, 2).toUpperCase();
}

function getDisplayName(member: OrganizationMember): string {
    if (member.firstName && member.lastName) {
        return `${member.firstName} ${member.lastName}`;
    }
    return member.email;
}

function formatRoleLabel(role: OrganizationRole): string {
    if (role === 'ADMIN') return 'Admin';
    if (role === 'GUEST') return 'Guest';
    return 'Member';
}

function getMemberStatus(member: OrganizationMember): 'active' | 'inactive' {
    if (
        member.organizationRole === 'GUEST' &&
        member.guestExpiresAt &&
        new Date(member.guestExpiresAt) < new Date()
    ) {
        return 'inactive';
    }
    return 'active';
}

function formatRelativeTime(dateStr: string | undefined): string {
    if (!dateStr) return '-';
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHr = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHr / 24);

    if (diffSec < 60) return 'just now';
    if (diffMin < 60) return `${diffMin}m ago`;
    if (diffHr < 24) return `${diffHr}h ago`;
    if (diffDays === 1) return 'yesterday';
    if (diffDays < 30) return `${diffDays} days ago`;
    if (diffDays < 365) return `${Math.floor(diffDays / 30)} months ago`;
    return date.toLocaleDateString();
}

// ─── Component ───────────────────────────────────────────────────────────────

interface MembersTabProps {
    organizationId?: string;
}

export function MembersTab({ organizationId }: MembersTabProps) {
    const { getToken } = useAuth();
    const { user } = useUser();

    // Members state
    const [members, setMembers] = useState<OrganizationMember[]>([]);
    const [total, setTotal] = useState(0);
    const [totalPages, setTotalPages] = useState(1);
    const [page, setPage] = useState(1);
    const [isLoadingMembers, setIsLoadingMembers] = useState(false);
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [roleFilter, setRoleFilter] = useState<string | undefined>();
    const [updatingRoleForUserId, setUpdatingRoleForUserId] = useState<
        string | null
    >(null);
    const [memberToRemove, setMemberToRemove] =
        useState<OrganizationMember | null>(null);
    const [isRemovingMember, setIsRemovingMember] = useState(false);
    const searchTimerRef = useRef<ReturnType<typeof setTimeout>>(null);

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
            const response = await organizationApi.getMembersPaginated(
                token,
                organizationId,
                {
                    page,
                    limit: ITEMS_PER_PAGE,
                    search: search || undefined,
                    role: roleFilter,
                },
            );
            if (response.data) {
                const data = response.data as PaginatedMembersResponse;
                setMembers(data.items);
                setTotal(data.total);
                setTotalPages(data.totalPages);
            }
        } catch (err) {
            console.error('Error loading members:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load members',
            );
        } finally {
            setIsLoadingMembers(false);
        }
    }, [organizationId, getToken, page, search, roleFilter]);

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

    // Debounce search input
    const handleSearchChange = (value: string) => {
        setSearchInput(value);
        if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
        searchTimerRef.current = setTimeout(() => {
            setSearch(value);
            setPage(1);
        }, 300);
    };

    const handleRoleFilterChange = (value: string) => {
        setRoleFilter(value === 'all' ? undefined : value);
        setPage(1);
    };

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

    const pendingInvites = invites.filter((i) => i.status === 'pending');
    const otherInvites = invites.filter((i) => i.status !== 'pending');

    const getStatusBadge = (status: string) => (
        <InviteStatusBadge status={status} />
    );

    return (
        <>
            {/* Sub-tabs: Members | Invites */}
            <div className="flex items-center gap-1 mb-1.5 bg-gray-50 rounded-sm p-1 shadow-sm">
                <button
                    onClick={() => setActiveSubTab('members')}
                    className={`flex items-center gap-1.5 flex-1 justify-center px-2 py-2 rounded-sm text-[8px] font-medium transition-colors cursor-pointer ${
                        activeSubTab === 'members'
                            ? 'bg-card text-gray-900 shadow-sm'
                            : 'text-gray-500 hover:text-gray-900'
                    }`}
                >
                    Members
                    <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[9px] font-semibold">
                        {total}
                    </span>
                </button>
                <button
                    onClick={() => setActiveSubTab('invites')}
                    className={`flex items-center gap-1.5 flex-1 justify-center px-2 py-2 rounded-sm text-[8px] font-medium transition-colors cursor-pointer ${
                        activeSubTab === 'invites'
                            ? 'bg-card text-gray-900 shadow-sm'
                            : 'text-gray-500 hover:text-gray-900'
                    }`}
                >
                    Invites
                    <span className="px-1.5 py-0.5 rounded-full bg-gray-100 text-gray-600 text-[9px] font-semibold">
                        {pendingInvites.length}
                    </span>
                </button>
            </div>

            {activeSubTab === 'members' ? (
                <>
                    {/* Team Members Table Card */}
                    <div className="bg-card rounded-sm border border-gray-200 shadow-sm overflow-hidden">
                        {/* Search + Filters Bar */}
                        <div className="px-4 py-3 border-b border-gray-100 flex items-center gap-2">
                            <div className="relative flex-1">
                                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
                                <Input
                                    placeholder="Search by name or email..."
                                    value={searchInput}
                                    onChange={(e) =>
                                        handleSearchChange(e.target.value)
                                    }
                                    className="pl-9 h-9 rounded-md border-gray-200 text-xs focus:border-primary focus:ring-1 focus:ring-[rgba(0,0,0,0.1)]"
                                />
                            </div>

                            {/* Role Filter */}
                            <Popover>
                                <PopoverTrigger asChild>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-9 px-3 rounded-md border-gray-200 text-xs font-medium text-gray-600 gap-1.5 cursor-pointer"
                                    >
                                        <Users className="h-3.5 w-3.5" />
                                        Role
                                        <ChevronDown className="h-3 w-3 opacity-50" />
                                    </Button>
                                </PopoverTrigger>
                                <PopoverContent
                                    className="w-36 p-1"
                                    align="end"
                                >
                                    {[
                                        {
                                            value: 'all',
                                            label: 'All Roles',
                                        },
                                        {
                                            value: 'ADMIN',
                                            label: 'Admin',
                                        },
                                        {
                                            value: 'MEMBER',
                                            label: 'Member',
                                        },
                                        {
                                            value: 'GUEST',
                                            label: 'Guest',
                                        },
                                    ].map((opt) => (
                                        <button
                                            key={opt.value}
                                            onClick={() =>
                                                handleRoleFilterChange(
                                                    opt.value,
                                                )
                                            }
                                            className={`w-full text-left px-3 py-1.5 rounded text-xs cursor-pointer transition-colors ${
                                                (roleFilter || 'all') ===
                                                opt.value
                                                    ? 'bg-gray-100 text-gray-900 font-medium'
                                                    : 'text-gray-600 hover:bg-gray-50'
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </PopoverContent>
                            </Popover>
                        </div>

                        {/* Table */}
                        {!organizationId ? (
                            <div className="text-center py-12 text-gray-500 text-xs">
                                <p>Unable to load organization information.</p>
                            </div>
                        ) : isLoadingMembers && members.length === 0 ? (
                            <div className="flex items-center justify-center py-12">
                                <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                            </div>
                        ) : members.length === 0 ? (
                            <div className="text-center py-12 text-gray-500">
                                <Users className="h-9 w-9 mx-auto mb-2 opacity-40" />
                                <p className="text-xs">
                                    {search || roleFilter
                                        ? 'No members match your filters.'
                                        : 'No members found in your organization.'}
                                </p>
                            </div>
                        ) : (
                            <Table>
                                <TableHeader>
                                    <TableRow className="border-b border-gray-100 hover:bg-transparent">
                                        <TableHead className="pl-4 text-[10px] uppercase tracking-wider font-semibold text-gray-500">
                                            <div className="flex items-center gap-1">
                                                Member
                                                <ChevronDown className="h-3 w-3" />
                                            </div>
                                        </TableHead>
                                        <TableHead className="text-[10px] uppercase tracking-wider font-semibold text-gray-500">
                                            Status
                                        </TableHead>
                                        <TableHead className="text-[10px] uppercase tracking-wider font-semibold text-gray-500">
                                            Last Active
                                        </TableHead>
                                        <TableHead className="text-[10px] uppercase tracking-wider font-semibold text-gray-500">
                                            Role
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {members.map((member) => {
                                        const isMe = isCurrentUser(member);
                                        const isUpdating =
                                            updatingRoleForUserId === member.id;
                                        const status = getMemberStatus(member);

                                        return (
                                            <TableRow
                                                key={member.id}
                                                className="group"
                                            >
                                                {/* Member */}
                                                <TableCell className="pl-4 py-3">
                                                    <div className="flex items-center gap-3">
                                                        <div
                                                            className={`h-9 w-9 rounded-full ${getAvatarColor(member.id)} flex items-center justify-center shrink-0`}
                                                        >
                                                            <span className="text-xs font-bold text-white">
                                                                {getInitials(
                                                                    member,
                                                                )}
                                                            </span>
                                                        </div>
                                                        <div className="min-w-0">
                                                            <div className="flex items-center gap-2">
                                                                <span className="text-sm font-semibold text-gray-900 truncate">
                                                                    {getDisplayName(
                                                                        member,
                                                                    )}
                                                                </span>
                                                                {isMe && (
                                                                    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-gray-100 text-gray-500 uppercase tracking-wider">
                                                                        you
                                                                    </span>
                                                                )}
                                                            </div>
                                                            <p className="text-xs text-gray-500 truncate">
                                                                {member.email}
                                                            </p>
                                                        </div>
                                                    </div>
                                                </TableCell>

                                                {/* Status */}
                                                <TableCell className="py-3">
                                                    <div className="flex items-center gap-1.5">
                                                        <span
                                                            className={`w-2 h-2 rounded-full ${
                                                                status ===
                                                                'active'
                                                                    ? 'bg-emerald-500'
                                                                    : 'bg-gray-300'
                                                            }`}
                                                        />
                                                        <span
                                                            className={`text-xs font-medium ${
                                                                status ===
                                                                'active'
                                                                    ? 'text-emerald-600'
                                                                    : 'text-gray-400'
                                                            }`}
                                                        >
                                                            {status === 'active'
                                                                ? 'Active'
                                                                : 'Inactive'}
                                                        </span>
                                                    </div>
                                                </TableCell>

                                                {/* Last Active */}
                                                <TableCell className="py-3">
                                                    <span className="text-xs text-gray-500 tabular-nums">
                                                        {formatRelativeTime(
                                                            member.updatedAt ??
                                                                member.createdAt,
                                                        )}
                                                    </span>
                                                </TableCell>

                                                {/* Role */}
                                                <TableCell className="py-3">
                                                    <Select
                                                        value={
                                                            member.organizationRole
                                                        }
                                                        onValueChange={(
                                                            newRole,
                                                        ) =>
                                                            handleRoleChange(
                                                                member.id,
                                                                newRole,
                                                            )
                                                        }
                                                        disabled={
                                                            isMe || isUpdating
                                                        }
                                                    >
                                                        <SelectTrigger className="w-[110px] h-8 rounded-md border-gray-200 text-xs">
                                                            <SelectValue>
                                                                {isUpdating ? (
                                                                    <div className="flex items-center gap-1.5">
                                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                                        <span className="text-xs">
                                                                            Updating...
                                                                        </span>
                                                                    </div>
                                                                ) : (
                                                                    <span className="text-xs font-medium text-gray-700">
                                                                        {formatRoleLabel(
                                                                            member.organizationRole,
                                                                        )}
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
                                                </TableCell>
                                            </TableRow>
                                        );
                                    })}
                                </TableBody>
                            </Table>
                        )}

                        {/* Pagination */}
                        {totalPages > 1 && (
                            <div className="flex items-center justify-between px-4 py-3 border-t border-gray-100">
                                <p className="text-xs text-gray-500">
                                    Showing{' '}
                                    {Math.min(
                                        (page - 1) * ITEMS_PER_PAGE + 1,
                                        total,
                                    )}
                                    {' - '}
                                    {Math.min(
                                        page * ITEMS_PER_PAGE,
                                        total,
                                    )} of {total} members
                                </p>
                                <div className="flex items-center gap-1">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setPage(1)}
                                        disabled={
                                            page === 1 || isLoadingMembers
                                        }
                                        className="h-8 w-8 p-0 rounded-md border-gray-200"
                                    >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                        <ChevronLeft className="h-3.5 w-3.5 -ml-2" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            setPage((p) => Math.max(1, p - 1))
                                        }
                                        disabled={
                                            page === 1 || isLoadingMembers
                                        }
                                        className="h-8 w-8 p-0 rounded-md border-gray-200"
                                    >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                    </Button>

                                    {/* Page numbers */}
                                    {(() => {
                                        const pages: number[] = [];
                                        const start = Math.max(1, page - 2);
                                        const end = Math.min(
                                            totalPages,
                                            page + 2,
                                        );
                                        for (let i = start; i <= end; i++)
                                            pages.push(i);
                                        return pages.map((p) => (
                                            <Button
                                                key={p}
                                                variant={
                                                    p === page
                                                        ? 'default'
                                                        : 'outline'
                                                }
                                                size="sm"
                                                onClick={() => setPage(p)}
                                                disabled={isLoadingMembers}
                                                className={`h-8 w-8 p-0 rounded-md text-xs font-medium ${
                                                    p === page
                                                        ? 'bg-gray-900 text-white border-gray-900'
                                                        : 'border-gray-200'
                                                }`}
                                            >
                                                {p}
                                            </Button>
                                        ));
                                    })()}

                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() =>
                                            setPage((p) =>
                                                Math.min(totalPages, p + 1),
                                            )
                                        }
                                        disabled={
                                            page === totalPages ||
                                            isLoadingMembers
                                        }
                                        className="h-8 w-8 p-0 rounded-md border-gray-200"
                                    >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={() => setPage(totalPages)}
                                        disabled={
                                            page === totalPages ||
                                            isLoadingMembers
                                        }
                                        className="h-8 w-8 p-0 rounded-md border-gray-200"
                                    >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                        <ChevronRight className="h-3.5 w-3.5 -ml-2" />
                                    </Button>
                                </div>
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
