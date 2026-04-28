'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import { accessLinkApi, type AccessLink } from '@/lib/api';
import { toast } from 'sonner';

export type InviteStatus =
    | 'loading'
    | 'valid'
    | 'invalid'
    | 'expired'
    | 'already_used'
    | 'error';

interface UseInviteValidationOptions {
    accessLinkId: string;
    type: 'member' | 'guest';
}

export function useInviteValidation({
    accessLinkId,
    type,
}: UseInviteValidationOptions) {
    const router = useRouter();
    const { isLoaded, isSignedIn, getToken, userId } = useAuth();
    const { user } = useUser();

    const [status, setStatus] = useState<InviteStatus>('loading');
    const [accessLink, setAccessLink] = useState<AccessLink | null>(null);
    const [errorMessage, setErrorMessage] = useState<string>('');
    const [isAccepting, setIsAccepting] = useState(false);

    const label = type === 'guest' ? 'guest invite' : 'invite';

    // Validate access link on mount
    useEffect(() => {
        const validateAccessLink = async () => {
            try {
                const response =
                    await accessLinkApi.getAccessLink(accessLinkId);

                if (!response.data) {
                    setStatus('invalid');
                    setErrorMessage(`This ${label} link is invalid.`);
                    return;
                }

                const link = response.data;
                setAccessLink(link);

                if (!link.active) {
                    setStatus('already_used');
                    setErrorMessage(
                        `This ${label} link has already been used.`,
                    );
                    return;
                }

                if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
                    setStatus('expired');
                    setErrorMessage(`This ${label} link has expired.`);
                    return;
                }

                // Route member links away from guest page and vice versa
                if (type === 'member' && link.type === 'GUEST') {
                    router.replace(`/invite/guest/${accessLinkId}`);
                    return;
                }

                setStatus('valid');

                // Store for callback
                sessionStorage.setItem('pendingAccessLinkId', accessLinkId);
                sessionStorage.setItem('pendingAccessLinkEmail', link.email);
                if (type === 'guest') {
                    sessionStorage.setItem('pendingAccessLinkType', 'GUEST');
                    if (link.project) {
                        sessionStorage.setItem(
                            'pendingGuestProjectId',
                            link.project.id,
                        );
                        sessionStorage.setItem(
                            'pendingGuestProjectName',
                            link.project.name,
                        );
                    }
                }
            } catch (err) {
                console.error(`Error validating ${label} link:`, err);
                setStatus('error');
                setErrorMessage(
                    err instanceof Error
                        ? err.message
                        : 'Failed to validate invite link.',
                );
            }
        };

        validateAccessLink();
    }, [accessLinkId, type, label, router]);

    // Handle case where user is already signed in
    useEffect(() => {
        if (
            !isLoaded ||
            !isSignedIn ||
            !user ||
            status !== 'valid' ||
            !accessLink
        ) {
            return;
        }

        const userEmail = user.primaryEmailAddress?.emailAddress?.toLowerCase();
        const inviteEmail = accessLink.email.toLowerCase();

        if (userEmail !== inviteEmail) {
            toast.error(
                `You must sign in with ${accessLink.email} to accept this invite.`,
            );
            return;
        }

        // Auto-accept for signed-in users
        const acceptInvite = async () => {
            setIsAccepting(true);
            try {
                const token = await getToken();
                if (!token)
                    throw new Error('Failed to get authentication token');

                await accessLinkApi.acceptAccessLink(token, accessLinkId, {
                    email: user.primaryEmailAddress?.emailAddress || '',
                    firstName: user.firstName || '',
                    lastName: user.lastName || '',
                    clerkId: userId!,
                });

                // Clear stored data
                sessionStorage.removeItem('pendingAccessLinkId');
                sessionStorage.removeItem('pendingAccessLinkEmail');
                if (type === 'guest') {
                    sessionStorage.removeItem('pendingAccessLinkType');
                    sessionStorage.removeItem('pendingGuestProjectId');
                    sessionStorage.removeItem('pendingGuestProjectName');
                }

                toast.success(
                    type === 'guest'
                        ? 'Guest access granted!'
                        : 'Invite accepted successfully!',
                );
                router.push('/home');
            } catch (err) {
                console.error(`Error accepting ${label}:`, err);
                toast.error(
                    err instanceof Error
                        ? err.message
                        : 'Failed to accept invite',
                );
                setIsAccepting(false);
            }
        };

        acceptInvite();
    }, [
        isLoaded,
        isSignedIn,
        user,
        status,
        accessLink,
        accessLinkId,
        getToken,
        router,
        userId,
        type,
        label,
    ]);

    return {
        status,
        accessLink,
        errorMessage,
        isAccepting,
        isSignedIn,
        user,
    };
}
