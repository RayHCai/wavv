'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useAuth, useUser } from '@clerk/nextjs';
import { Loader2 } from 'lucide-react';
import { accessLinkApi } from '@/lib/api';
import { toast } from 'sonner';

export default function GuestInviteCallbackPage() {
    const { isLoaded, isSignedIn, getToken, userId } = useAuth();
    const { user } = useUser();
    const [error, setError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string>(
        'Processing guest invitation...',
    );
    const hasCalledApi = useRef(false);
    const isRedirecting = useRef(false);

    const redirect = useCallback((path: string) => {
        if (isRedirecting.current) return;
        isRedirecting.current = true;
        window.location.href = path;
    }, []);

    useEffect(() => {
        if (!isLoaded || !isSignedIn || !userId || !user) {
            return;
        }

        if (hasCalledApi.current) {
            return;
        }

        hasCalledApi.current = true;

        const handleGuestAccept = async () => {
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
                    setError('No pending guest invitation found.');
                    toast.error('No pending guest invitation found.');
                    setTimeout(() => redirect('/home'), 3000);
                    return;
                }

                // Validate email matches
                if (pendingAccessLinkEmail) {
                    const userEmail =
                        user.primaryEmailAddress?.emailAddress?.toLowerCase();
                    const inviteEmail = pendingAccessLinkEmail.toLowerCase();

                    if (userEmail !== inviteEmail) {
                        sessionStorage.removeItem('pendingAccessLinkId');
                        sessionStorage.removeItem('pendingAccessLinkEmail');
                        sessionStorage.removeItem('pendingAccessLinkType');
                        sessionStorage.removeItem('pendingGuestProjectId');
                        sessionStorage.removeItem('pendingGuestProjectName');

                        const errorMsg = `You signed in with ${userEmail}, but the invite was sent to ${inviteEmail}. Please sign in with the correct email address.`;
                        setError(errorMsg);
                        toast.error(errorMsg);

                        setTimeout(() => redirect('/sign-in'), 5000);
                        return;
                    }
                }

                // Accept the guest invitation
                setStatusMessage('Accepting guest invitation...');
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

                // Clean up all session storage
                sessionStorage.removeItem('pendingAccessLinkId');
                sessionStorage.removeItem('pendingAccessLinkEmail');
                sessionStorage.removeItem('pendingAccessLinkType');
                sessionStorage.removeItem('pendingGuestProjectId');
                sessionStorage.removeItem('pendingGuestProjectName');

                toast.success('Guest access granted!');

                // Redirect to member setup if name is missing, otherwise to home
                if (!user.firstName || !user.lastName) {
                    redirect('/member-setup');
                    return;
                }

                redirect('/home');
            } catch (err) {
                console.error('Error accepting guest invitation:', err);
                const errorMessage =
                    err instanceof Error
                        ? err.message
                        : 'Failed to accept guest invitation';
                setError(errorMessage);
                toast.error(errorMessage);
                setTimeout(() => redirect('/home'), 3000);
            }
        };

        handleGuestAccept();
    }, [isLoaded, isSignedIn, userId, user, getToken, redirect]);

    return (
        <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3">
            {error ? (
                <div className="w-full max-w-sm px-4">
                    <div className="relative bg-card border border-border rounded-lg p-6 shadow-sm text-center">
                        <div className="text-destructive">
                            <p className="font-semibold">
                                Error accepting guest invitation
                            </p>
                            <p className="text-sm mt-1.5">{error}</p>
                        </div>
                        <p className="text-sm text-muted-foreground mt-3">
                            Redirecting...
                        </p>
                    </div>
                </div>
            ) : (
                <div className="w-full max-w-sm px-4">
                    <div className="relative bg-card border border-border rounded-lg p-6 shadow-sm text-center">
                        <Loader2 className="h-10 w-10 animate-spin text-primary mx-auto mb-4" />
                        <h2 className="text-xl font-semibold mb-2">
                            {statusMessage}
                        </h2>
                        <p className="text-muted-foreground text-sm">
                            Please wait while we set up your guest access
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}
