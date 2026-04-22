'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth, useUser, SignUp } from '@clerk/nextjs';
import { motion } from 'framer-motion';
import { AlertCircle, CheckCircle2, Mail, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { accessLinkApi, AccessLink } from '@/lib/api';
import { toast } from 'sonner';
import { RetroWaterAnimation } from '@/components/landing/RetroWaterAnimation';
import { AppBar } from '@/components/AppBar';

const EASING = [0.22, 0.8, 0.26, 1] as const;

type InviteStatus =
    | 'loading'
    | 'valid'
    | 'invalid'
    | 'expired'
    | 'already_used'
    | 'error';

export default function InviteAcceptPage() {
    const params = useParams();
    const router = useRouter();
    const { isLoaded, isSignedIn, getToken, userId } = useAuth();
    const { user } = useUser();

    const accessLinkId = params.accessLinkId as string;

    const [status, setStatus] = useState<InviteStatus>('loading');
    const [accessLink, setAccessLink] = useState<AccessLink | null>(null);
    const [errorMessage, setErrorMessage] = useState<string>('');
    const [isAccepting, setIsAccepting] = useState(false);

    // Validate access link on mount
    useEffect(() => {
        const validateAccessLink = async () => {
            try {
                const response =
                    await accessLinkApi.getAccessLink(accessLinkId);

                if (!response.data) {
                    setStatus('invalid');
                    setErrorMessage('This invite link is invalid.');
                    return;
                }

                const link = response.data;
                setAccessLink(link);

                // Check if link is active
                if (!link.active) {
                    setStatus('already_used');
                    setErrorMessage('This invite link has already been used.');
                    return;
                }

                // Check if link has expired
                if (link.expiresAt && new Date(link.expiresAt) < new Date()) {
                    setStatus('expired');
                    setErrorMessage('This invite link has expired.');
                    return;
                }

                // Route guest links to the dedicated guest acceptance page
                if (link.type === 'GUEST') {
                    router.replace(`/invite/guest/${accessLinkId}`);
                    return;
                }

                setStatus('valid');

                // Store accessLinkId for the callback to use
                sessionStorage.setItem('pendingAccessLinkId', accessLinkId);
                sessionStorage.setItem('pendingAccessLinkEmail', link.email);
            } catch (err) {
                console.error('❌ GET /api/v1/access-links - Error:', err);
                setStatus('error');
                setErrorMessage(
                    err instanceof Error
                        ? err.message
                        : 'Failed to validate invite link.',
                );
            }
        };

        validateAccessLink();
    }, [accessLinkId]);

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

        // Check if the signed-in user's email matches the invite email
        const userEmail = user.primaryEmailAddress?.emailAddress?.toLowerCase();
        const inviteEmail = accessLink.email.toLowerCase();

        if (userEmail !== inviteEmail) {
            toast.error(
                `You must sign in with ${accessLink.email} to accept this invite.`,
            );
            return;
        }

        // Auto-accept the invite for already signed-in users
        const acceptInvite = async () => {
            setIsAccepting(true);
            try {
                const token = await getToken();
                if (!token) {
                    throw new Error('Failed to get authentication token');
                }

                const requestData = {
                    email: user.primaryEmailAddress?.emailAddress || '',
                    firstName: user.firstName || '',
                    lastName: user.lastName || '',
                    clerkId: userId!,
                };

                await accessLinkApi.acceptAccessLink(
                    token,
                    accessLinkId,
                    requestData,
                );

                // Clear the stored access link data
                sessionStorage.removeItem('pendingAccessLinkId');
                sessionStorage.removeItem('pendingAccessLinkEmail');

                toast.success('Invite accepted successfully!');
                router.push('/home');
            } catch (err) {
                console.error(
                    '❌ POST /api/v1/access-links/accept - Error:',
                    err,
                );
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
    ]);

    // Loading state
    if (status === 'loading' || (isSignedIn && isAccepting)) {
        return null;
    }

    const pageShell = (children: React.ReactNode) => (
        <div className="min-h-screen bg-[var(--paper-bg)] text-[color:var(--ink)] overflow-x-hidden">
            <div className="fixed inset-0 z-0 pointer-events-none">
                <RetroWaterAnimation intensity="subtle" />
            </div>
            <AppBar variant="simple" />
            <section className="relative z-10 pt-32 pb-20 min-h-screen flex items-center justify-center">
                <div className="max-w-xl mx-auto px-6 w-full">{children}</div>
            </section>
        </div>
    );

    // Error states
    if (status !== 'valid') {
        return pageShell(
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
            >
                <div className="bg-[var(--surface-raised)]/95 backdrop-blur-sm border border-[color:var(--border)] rounded-2xl p-10 md:p-12 text-center shadow-xl">
                    <div className="flex justify-center mb-8">
                        <div className="w-20 h-20 rounded-full bg-[var(--surface-subtle)] flex items-center justify-center">
                            <AlertCircle className="h-10 w-10 text-[color:var(--destructive)]" />
                        </div>
                    </div>
                    <h1 className="text-3xl font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)] mb-4">
                        {status === 'invalid' && 'Invalid Invite'}
                        {status === 'expired' && 'Invite Expired'}
                        {status === 'already_used' && 'Invite Already Used'}
                        {status === 'error' && 'Something Went Wrong'}
                    </h1>
                    <p className="text-[17px] leading-[1.7] text-[color:var(--ink-muted)] mb-10">
                        {errorMessage}
                    </p>
                    <Link href="/">
                        <Button className="h-11 px-8">Go to Homepage</Button>
                    </Link>
                </div>
            </motion.div>,
        );
    }

    // Email mismatch for signed-in users
    if (isSignedIn && user) {
        const userEmail = user.primaryEmailAddress?.emailAddress?.toLowerCase();
        const inviteEmail = accessLink?.email.toLowerCase();

        if (userEmail !== inviteEmail) {
            return pageShell(
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    <div className="bg-[var(--surface-raised)]/95 backdrop-blur-sm border border-[color:var(--border)] rounded-2xl p-10 md:p-12 text-center shadow-xl">
                        <div className="flex justify-center mb-8">
                            <div className="w-20 h-20 rounded-full bg-[var(--surface-subtle)] flex items-center justify-center">
                                <AlertCircle className="h-10 w-10 text-[color:var(--ink-muted)]" />
                            </div>
                        </div>
                        <h1 className="text-3xl font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)] mb-4">
                            Email Mismatch
                        </h1>
                        <p className="text-[17px] leading-[1.7] text-[color:var(--ink-muted)] mb-2">
                            You are currently signed in as
                        </p>
                        <p className="text-[17px] font-semibold text-[color:var(--ink)] tabular-nums mb-5">
                            {userEmail}
                        </p>
                        <p className="text-[17px] leading-[1.7] text-[color:var(--ink-muted)] mb-2">
                            This invite was sent to
                        </p>
                        <p className="text-[17px] font-semibold text-[color:var(--ink)] tabular-nums mb-6">
                            {accessLink?.email}
                        </p>
                        <p className="text-[15px] text-[color:var(--ink-muted)] mb-10">
                            Please sign out and sign in with the correct
                            account.
                        </p>
                        <Link href="/sign-in">
                            <Button className="h-11 px-8">
                                Sign In with Correct Account
                            </Button>
                        </Link>
                    </div>
                </motion.div>,
            );
        }
    }

    // Valid invite - show sign up form
    return pageShell(
        <>
            {/* Invite Info Card */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                className="mb-6"
            >
                <div className="bg-[var(--surface-raised)]/95 backdrop-blur-sm border border-[color:var(--border)] rounded-2xl p-8 md:p-10 shadow-lg">
                    <div className="flex items-center gap-4 mb-6">
                        <div className="w-12 h-12 rounded-full bg-[var(--surface-subtle)] flex items-center justify-center">
                            <CheckCircle2 className="h-6 w-6 text-[color:var(--accent-teal)]" />
                        </div>
                        <div>
                            <div className="section-label mb-1">
                                <Sparkles className="w-3 h-3 inline mr-1" />
                                Valid Invite
                            </div>
                            <h2 className="text-2xl font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                You&apos;re Invited!
                            </h2>
                        </div>
                    </div>

                    <div className="space-y-4 text-[15px]">
                        <div className="flex items-center gap-2 text-[color:var(--ink-muted)]">
                            <Mail className="h-4 w-4 shrink-0" />
                            <span>
                                Invite sent to:{' '}
                                <strong className="text-[color:var(--ink)] font-semibold">
                                    {accessLink?.email}
                                </strong>
                            </span>
                        </div>
                        {accessLink?.project && (
                            <div className="text-[color:var(--ink-muted)]">
                                Project:{' '}
                                <strong className="text-[color:var(--ink)] font-semibold">
                                    {accessLink.project.name}
                                </strong>
                            </div>
                        )}
                    </div>

                    <div className="mt-6 p-4 bg-[var(--surface-subtle)] border border-[color:var(--border)] rounded-lg">
                        <p className="text-[14px] text-[color:var(--ink-muted)] leading-[1.7]">
                            <strong className="text-[color:var(--ink-soft)]">
                                Important:
                            </strong>{' '}
                            You must sign up using a Microsoft account with the
                            email address{' '}
                            <strong className="text-[color:var(--ink-soft)]">
                                {accessLink?.email}
                            </strong>
                            .
                        </p>
                    </div>
                </div>
            </motion.div>

            {/* Sign Up Card */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
            >
                <div className="bg-[var(--surface-raised)]/95 backdrop-blur-sm border border-[color:var(--border)] rounded-2xl p-8 md:p-12 shadow-xl">
                    <div className="mb-8 text-center">
                        <h1 className="text-3xl md:text-4xl font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                            Accept Invitation
                        </h1>
                    </div>
                    <div className="flex justify-center">
                        <SignUp
                            routing="hash"
                            forceRedirectUrl="/invite/callback"
                            initialValues={{
                                emailAddress: accessLink?.email || '',
                            }}
                            appearance={{
                                elements: {
                                    rootBox: 'w-full flex justify-center',
                                    card: '!shadow-none !border-none !bg-transparent !w-full !max-w-none !p-0',
                                    cardBox:
                                        '!bg-transparent w-full flex justify-center',
                                    header: 'hidden',
                                    headerTitle: 'hidden',
                                    headerSubtitle: 'hidden',
                                    main: '!bg-transparent w-full flex justify-center',
                                    main__body:
                                        '!bg-transparent w-full flex flex-col items-center !mt-0',
                                    formButtonPrimary:
                                        '!bg-primary hover:!bg-primary/90 text-primary-foreground shadow-lg hover:shadow-xl transition-all !border-none w-full !rounded-lg !h-11',
                                    socialButtonsBlockButton:
                                        'border-border hover:bg-muted/30 transition-colors !bg-[var(--surface-raised)]/50 w-full !mt-0 !rounded-lg !h-11',
                                    socialButtonsBlockButton__google: '!hidden',
                                    socialButtonsBlockButton__apple: '!hidden',
                                    socialButtonsBlockButton__github: '!hidden',
                                    socialButtonsBlockButton__facebook:
                                        '!hidden',
                                    socialButtonsBlockButton__twitter:
                                        '!hidden',
                                    socialButtonsBlockButton__linkedin:
                                        '!hidden',
                                    socialButtons: '!mt-0 w-full',
                                    socialButtonsBlockButtonText:
                                        'text-foreground',
                                    formFieldInput:
                                        'border-border focus:border-primary focus:ring-primary !bg-[var(--surface-raised)]/50 w-full !rounded-lg',
                                    formFieldLabel:
                                        'text-foreground font-medium',
                                    formField: 'w-full',
                                    form: 'w-full flex flex-col items-center',
                                    identityPreview:
                                        '!bg-transparent border-border w-full',
                                    identityPreviewText: 'text-foreground',
                                    identityPreviewEditButton:
                                        'text-primary hover:text-primary/80',
                                    footerAction: 'hidden',
                                    footerActionLink: 'hidden',
                                    footerActionText: 'hidden',
                                    dividerLine: 'bg-border',
                                    dividerText:
                                        'text-muted-foreground text-xs',
                                    formResendCodeLink:
                                        'text-primary hover:text-primary/80',
                                    alertText: 'text-foreground',
                                    formHeaderTitle:
                                        'text-2xl font-bold text-foreground',
                                    formHeaderSubtitle:
                                        'text-sm text-muted-foreground',
                                    footer: 'hidden',
                                    footerPages: 'hidden',
                                    footerPagesLink: 'hidden',
                                    formFieldInputShowPasswordButton:
                                        'text-primary hover:text-primary/80',
                                },
                                layout: {
                                    socialButtonsPlacement: 'top',
                                    showOptionalFields: false,
                                },
                                variables: {
                                    colorPrimary: '#0c4a6e',
                                    colorText: '#1a1a1a',
                                    colorTextSecondary: '#6b7280',
                                    colorBackground: 'rgba(248, 247, 244, 0.5)',
                                    colorInputBackground:
                                        'rgba(250, 249, 246, 0.5)',
                                    colorInputText: '#1a1a1a',
                                    borderRadius: '0.5rem',
                                    fontFamily: 'inherit',
                                    fontSize: '0.875rem',
                                },
                            }}
                        />
                    </div>
                </div>
            </motion.div>
        </>,
    );
}
