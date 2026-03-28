'use client';

import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Loader2,
    Mail,
    Send,
    XCircle,
    Clock,
    CheckCircle2,
    UserPlus,
} from 'lucide-react';
import {
    projectApi,
    guestRequestApi,
    AccessLinkListItem,
    type GuestRequest,
    type Project,
} from '@/lib/api';
import { toast } from 'sonner';

interface ProjectGuestsTabProps {
    project: Project;
}

export function ProjectGuestsTab({ project }: ProjectGuestsTabProps) {
    const { getToken } = useAuth();

    // Guest invites state
    const [invites, setInvites] = useState<AccessLinkListItem[]>([]);
    const [isLoadingInvites, setIsLoadingInvites] = useState(false);

    // Guest requests state
    const [guestRequests, setGuestRequests] = useState<GuestRequest[]>([]);
    const [_isLoadingRequests, setIsLoadingRequests] = useState(false);
    const [approvingRequestId, setApprovingRequestId] = useState<string | null>(
        null,
    );
    const [rejectingRequestId, setRejectingRequestId] = useState<string | null>(
        null,
    );

    // Invite form state
    const [inviteEmail, setInviteEmail] = useState('');
    const [inviteExpiry, setInviteExpiry] = useState('');
    const [isInviting, setIsInviting] = useState(false);

    const loadInvites = useCallback(async () => {
        try {
            setIsLoadingInvites(true);
            const token = await getToken();
            if (!token) return;
            const response = await projectApi.listAccessLinks(
                token,
                project.id,
            );
            setInvites(response.data || []);
        } catch (err) {
            console.error('Error loading guest invites:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load invites',
            );
        } finally {
            setIsLoadingInvites(false);
        }
    }, [project.id, getToken]);

    const loadGuestRequests = useCallback(async () => {
        try {
            setIsLoadingRequests(true);
            const token = await getToken();
            if (!token) return;
            const response = await guestRequestApi.list(token, 'PENDING');
            // Filter to only this project's requests
            const projectRequests = (response.data || []).filter(
                (r: GuestRequest) => r.projectId === project.id,
            );
            setGuestRequests(projectRequests);
        } catch (err) {
            console.error('Error loading guest requests:', err);
        } finally {
            setIsLoadingRequests(false);
        }
    }, [project.id, getToken]);

    useEffect(() => {
        loadInvites();
        loadGuestRequests();
    }, [loadInvites, loadGuestRequests]);

    const handleInviteGuest = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!inviteEmail.trim() || !inviteExpiry) return;

        try {
            setIsInviting(true);
            const token = await getToken();
            if (!token) return;

            // Use the existing guest request endpoint for approval-based flow
            await guestRequestApi.create(token, {
                email: inviteEmail.trim(),
                projectId: project.id,
                expiresAt: new Date(inviteExpiry).toISOString(),
            });
            toast.success(`Guest request created for ${inviteEmail}`);
            setInviteEmail('');
            setInviteExpiry('');
            await loadGuestRequests();
        } catch (err) {
            console.error('Error inviting guest:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to create guest request',
            );
        } finally {
            setIsInviting(false);
        }
    };

    const handleApproveRequest = async (requestId: string) => {
        try {
            setApprovingRequestId(requestId);
            const token = await getToken();
            if (!token) return;
            await guestRequestApi.approve(token, requestId);
            toast.success('Guest request approved');
            await loadGuestRequests();
            await loadInvites();
        } catch (err) {
            console.error('Error approving request:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to approve request',
            );
        } finally {
            setApprovingRequestId(null);
        }
    };

    const handleRejectRequest = async (requestId: string) => {
        try {
            setRejectingRequestId(requestId);
            const token = await getToken();
            if (!token) return;
            await guestRequestApi.reject(token, requestId);
            toast.success('Guest request rejected');
            await loadGuestRequests();
        } catch (err) {
            console.error('Error rejecting request:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to reject request',
            );
        } finally {
            setRejectingRequestId(null);
        }
    };

    const pendingInvites = invites.filter((i) => i.status === 'pending');
    const otherInvites = invites.filter((i) => i.status !== 'pending');

    const getStatusBadge = (status: string) => {
        switch (status) {
            case 'pending':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-amber-50 text-amber-600 dark:bg-amber-900/20 dark:text-amber-400">
                        <Clock className="h-2.5 w-2.5" />
                        Pending
                    </span>
                );
            case 'accepted':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-green-50 text-green-600 dark:bg-green-900/20 dark:text-green-400">
                        <CheckCircle2 className="h-2.5 w-2.5" />
                        Accepted
                    </span>
                );
            case 'expired':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-red-50 text-red-600 dark:bg-red-900/20 dark:text-red-400">
                        <XCircle className="h-2.5 w-2.5" />
                        Expired
                    </span>
                );
            case 'archived':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-medium bg-gray-50 text-gray-500 dark:bg-gray-800 dark:text-gray-400">
                        Revoked
                    </span>
                );
            default:
                return null;
        }
    };

    // Set default expiry to 3 months from now
    const defaultExpiry = new Date();
    defaultExpiry.setMonth(defaultExpiry.getMonth() + 3);
    const minDate = new Date().toISOString().split('T')[0];

    return (
        <>
            {/* Invite Guest Form */}
            <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden mb-4">
                <div className="p-5">
                    <div className="flex items-start gap-4">
                        <div className="w-12 h-12 rounded-xl bg-dashboard-bg dark:bg-gray-800 flex items-center justify-center shrink-0">
                            <UserPlus className="h-5 w-5 text-dashboard-text-muted dark:text-gray-400" />
                        </div>
                        <div className="flex-1 min-w-0">
                            <h3 className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100 mb-1">
                                Invite a Guest
                            </h3>
                            <p className="text-[11px] text-dashboard-text-muted dark:text-gray-400 mb-3">
                                Guests get limited access to this project only
                            </p>

                            <form onSubmit={handleInviteGuest}>
                                <div className="flex items-center gap-2 mb-2">
                                    <Input
                                        type="email"
                                        placeholder="guest@example.com"
                                        value={inviteEmail}
                                        onChange={(e) =>
                                            setInviteEmail(e.target.value)
                                        }
                                        className="flex-1 h-9 rounded-xl border-[1.5px] border-dashboard-border dark:border-gray-700 text-[11px]"
                                        required
                                    />
                                    <Input
                                        type="date"
                                        value={inviteExpiry}
                                        onChange={(e) =>
                                            setInviteExpiry(e.target.value)
                                        }
                                        min={minDate}
                                        className="w-40 h-9 rounded-xl border-[1.5px] border-dashboard-border dark:border-gray-700 text-[11px]"
                                        required
                                    />
                                </div>
                                <Button
                                    type="submit"
                                    variant="default"
                                    size="sm"
                                    disabled={
                                        isInviting ||
                                        !inviteEmail.trim() ||
                                        !inviteExpiry
                                    }
                                    className="rounded-xl h-8 text-[11px] cursor-pointer"
                                >
                                    {isInviting ? (
                                        <>
                                            <Loader2 className="mr-2 h-3.5 w-3.5 animate-spin" />
                                            Creating...
                                        </>
                                    ) : (
                                        'Create Guest Request'
                                    )}
                                </Button>
                            </form>
                        </div>
                    </div>
                </div>
            </div>

            {/* Pending Guest Requests */}
            {guestRequests.length > 0 && (
                <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden mb-4">
                    <div className="px-5 py-3 border-b border-dashboard-border-light dark:border-gray-800">
                        <h4 className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 uppercase tracking-wide">
                            Pending Requests ({guestRequests.length})
                        </h4>
                    </div>
                    <div className="p-4 space-y-2">
                        {guestRequests.map((request) => (
                            <div
                                key={request.id}
                                className="flex items-center justify-between p-4 rounded-xl hover:bg-accent-hover/50 dark:hover:bg-gray-800/30 transition-colors"
                            >
                                <div className="flex items-center gap-3 flex-1 min-w-0">
                                    <div className="h-10 w-10 rounded-full bg-amber-50 dark:bg-amber-900/20 flex items-center justify-center shrink-0">
                                        <Clock className="h-4 w-4 text-amber-600 dark:text-amber-400" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="text-[12px] font-semibold text-dashboard-text-primary dark:text-gray-100 truncate">
                                            {request.email}
                                        </div>
                                        {request.note && (
                                            <div className="text-[11px] text-dashboard-text-muted dark:text-gray-400 truncate mt-0.5">
                                                {request.note}
                                            </div>
                                        )}
                                        <div className="text-[10px] text-dashboard-text-muted dark:text-gray-400 mt-1">
                                            Requested{' '}
                                            {new Date(
                                                request.createdAt,
                                            ).toLocaleDateString()}
                                        </div>
                                    </div>
                                </div>

                                <div className="flex items-center gap-1.5 ml-4">
                                    <Button
                                        variant="default"
                                        size="sm"
                                        onClick={() =>
                                            handleApproveRequest(request.id)
                                        }
                                        disabled={
                                            approvingRequestId === request.id
                                        }
                                        className="rounded-lg h-7 text-[10px] cursor-pointer"
                                    >
                                        {approvingRequestId === request.id ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                            'Approve'
                                        )}
                                    </Button>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() =>
                                            handleRejectRequest(request.id)
                                        }
                                        disabled={
                                            rejectingRequestId === request.id
                                        }
                                        className="rounded-lg h-7 text-[10px] text-red-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 cursor-pointer"
                                    >
                                        {rejectingRequestId === request.id ? (
                                            <Loader2 className="h-3 w-3 animate-spin" />
                                        ) : (
                                            'Reject'
                                        )}
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Guest Access Links */}
            <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden">
                {isLoadingInvites ? (
                    <div className="flex items-center justify-center py-12">
                        <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
                    </div>
                ) : invites.length === 0 ? (
                    <div className="text-center py-12 text-dashboard-text-muted dark:text-gray-400">
                        <Mail className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                        <p className="text-[11px]">No guest invitations yet.</p>
                    </div>
                ) : (
                    <div className="divide-y divide-dashboard-border-light dark:divide-gray-800">
                        {pendingInvites.length > 0 && (
                            <div>
                                <div className="px-5 py-3 bg-amber-50/50 dark:bg-amber-900/10">
                                    <h4 className="text-[10px] font-semibold text-amber-700 dark:text-amber-400 uppercase tracking-wide">
                                        Active Invites ({pendingInvites.length})
                                    </h4>
                                </div>
                                <div className="p-4 space-y-2">
                                    {pendingInvites.map((invite) => (
                                        <GuestInviteRow
                                            key={invite.id}
                                            invite={invite}
                                            getStatusBadge={getStatusBadge}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}
                        {otherInvites.length > 0 && (
                            <div>
                                <div className="px-5 py-3 bg-dashboard-bg/50 dark:bg-gray-800/30">
                                    <h4 className="text-[10px] font-semibold text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wide">
                                        History ({otherInvites.length})
                                    </h4>
                                </div>
                                <div className="p-4 space-y-2">
                                    {otherInvites.map((invite) => (
                                        <GuestInviteRow
                                            key={invite.id}
                                            invite={invite}
                                            getStatusBadge={getStatusBadge}
                                        />
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </div>
        </>
    );
}

function GuestInviteRow({
    invite,
    getStatusBadge,
}: {
    invite: AccessLinkListItem;
    getStatusBadge: (status: string) => React.ReactNode;
}) {
    return (
        <div className="flex items-center justify-between p-4 rounded-xl hover:bg-accent-hover/50 dark:hover:bg-gray-800/30 transition-colors">
            <div className="flex items-center gap-3 flex-1 min-w-0">
                <div className="h-10 w-10 rounded-full bg-dashboard-bg dark:bg-gray-800 flex items-center justify-center shrink-0">
                    <Send className="h-4 w-4 text-dashboard-text-muted dark:text-gray-400" />
                </div>
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-1">
                        <div className="text-[12px] font-semibold text-dashboard-text-primary dark:text-gray-100 truncate">
                            {invite.email}
                        </div>
                        {getStatusBadge(invite.status)}
                    </div>
                    <div className="flex items-center gap-2 mt-1">
                        <span className="text-[10px] text-dashboard-text-muted dark:text-gray-400">
                            Sent{' '}
                            {new Date(invite.createdAt).toLocaleDateString()}
                        </span>
                        {invite.expiresAt && (
                            <>
                                <span className="text-dashboard-border dark:text-gray-700">
                                    &bull;
                                </span>
                                <span className="text-[10px] text-dashboard-text-muted dark:text-gray-400">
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
        </div>
    );
}
