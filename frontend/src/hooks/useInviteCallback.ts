'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useAuth, useUser } from '@clerk/nextjs';
import { accessLinkApi } from '@/lib/api';
import { toast } from 'sonner';

const GUEST_SESSION_KEYS = [
    'pendingAccessLinkType',
    'pendingGuestProjectId',
    'pendingGuestProjectName',
] as const;

const BASE_SESSION_KEYS = [
    'pendingAccessLinkId',
    'pendingAccessLinkEmail',
] as const;

interface UseInviteCallbackOptions {
    type: 'member' | 'guest';
}

export function useInviteCallback({ type }: UseInviteCallbackOptions) {
    const { isLoaded, isSignedIn, getToken, userId } = useAuth();
    const { user } = useUser();
    const [error, setError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string>(
        type === 'guest'
            ? 'Processing guest invitation...'
            : 'Processing invitation...',
    );
    const hasCalledApi = useRef(false);
    const isRedirecting = useRef(false);

    const redirect = useCallback((path: string) => {
        if (isRedirecting.current) return;
        isRedirecting.current = true;
        window.location.href = path;
    }, []);

    const cleanupSessionStorage = useCallback(() => {
        for (const key of BASE_SESSION_KEYS) {
            sessionStorage.removeItem(key);
        }
        if (type === 'guest') {
            for (const key of GUEST_SESSION_KEYS) {
                sessionStorage.removeItem(key);
            }
        }
    }, [type]);

    useEffect(() => {
        if (!isLoaded || !isSignedIn || !userId || !user) return;
        if (hasCalledApi.current) return;
        hasCalledApi.current = true;

        const handleAccept = async () => {
            try {
                const token = await getToken();
                if (!token) {
                    throw new Error('Failed to get authentication token');
                }

                const pendingAccessLinkId = sessionStorage.getItem(
                    'pendingAccessLinkId',
                );
                const pendingAccessLinkEmail = sessionStorage.getItem(
                    'pendingAccessLinkEmail',
                );

                if (!pendingAccessLinkId) {
                    const label =
                        type === 'guest' ? 'guest invitation' : 'invitation';
                    setError(`No pending ${label} found.`);
                    toast.error(`No pending ${label} found.`);
                    setTimeout(() => redirect('/home'), 3000);
                    return;
                }

                // Validate email matches
                if (pendingAccessLinkEmail) {
                    const userEmail =
                        user.primaryEmailAddress?.emailAddress?.toLowerCase();
                    const inviteEmail = pendingAccessLinkEmail.toLowerCase();

                    if (userEmail !== inviteEmail) {
                        cleanupSessionStorage();

                        const errorMsg = `You signed in with ${userEmail}, but the invite was sent to ${inviteEmail}. Please sign in with the correct email address.`;
                        setError(errorMsg);
                        toast.error(errorMsg);

                        setTimeout(() => redirect('/sign-in'), 5000);
                        return;
                    }
                }

                setStatusMessage(
                    type === 'guest'
                        ? 'Accepting guest invitation...'
                        : 'Accepting invitation...',
                );

                await accessLinkApi.acceptAccessLink(
                    token,
                    pendingAccessLinkId,
                    {
                        email: user.primaryEmailAddress?.emailAddress || '',
                        firstName: user.firstName || '',
                        lastName: user.lastName || '',
                        clerkId: userId,
                    },
                );

                cleanupSessionStorage();

                toast.success(
                    type === 'guest'
                        ? 'Guest access granted!'
                        : 'Invitation accepted successfully!',
                );

                if (!user.firstName || !user.lastName) {
                    redirect('/member-setup');
                    return;
                }

                redirect('/home');
            } catch (err) {
                console.error(`Error accepting ${type} invitation:`, err);
                const errorMessage =
                    err instanceof Error
                        ? err.message
                        : `Failed to accept ${type === 'guest' ? 'guest ' : ''}invitation`;
                setError(errorMessage);
                toast.error(errorMessage);
                setTimeout(() => redirect('/home'), 3000);
            }
        };

        handleAccept();
    }, [
        isLoaded,
        isSignedIn,
        userId,
        user,
        getToken,
        redirect,
        type,
        cleanupSessionStorage,
    ]);

    return { error, statusMessage };
}
