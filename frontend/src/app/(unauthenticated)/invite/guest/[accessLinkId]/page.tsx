'use client';

import { useParams } from 'next/navigation';
import { SignUp } from '@clerk/nextjs';
import { motion } from 'framer-motion';
import {
    AlertCircle,
    CheckCircle2,
    Mail,
    Shield,
    Calendar,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import { RetroWaterAnimation } from '@/components/landing/RetroWaterAnimation';
import { AppBar } from '@/components/AppBar';
import { EASING } from '@/lib/animation';
import { CLERK_INVITE_APPEARANCE } from '@/lib/clerk-theme';
import { useInviteValidation } from '@/hooks/useInviteValidation';

export default function GuestInviteAcceptPage() {
    const params = useParams();
    const accessLinkId = params.accessLinkId as string;

    const { status, accessLink, errorMessage, isAccepting, isSignedIn, user } =
        useInviteValidation({ accessLinkId, type: 'guest' });

    if (status === 'loading' || (isSignedIn && isAccepting)) {
        return null;
    }

    const pageShell = (children: React.ReactNode) => (
        <div className="min-h-screen bg-background text-gray-900 overflow-x-hidden">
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
                <div className="bg-card/95 backdrop-blur-sm border border-gray-200 rounded-2xl p-10 md:p-12 text-center shadow-xl">
                    <div className="flex justify-center mb-8">
                        <div className="w-20 h-20 rounded-full bg-gray-50 flex items-center justify-center">
                            <AlertCircle className="h-10 w-10 text-[color:var(--destructive)]" />
                        </div>
                    </div>
                    <h1 className="text-3xl font-semibold tracking-[-0.02em] text-gray-900 mb-4">
                        {status === 'invalid' && 'Invalid Invite'}
                        {status === 'expired' && 'Invite Expired'}
                        {status === 'already_used' && 'Invite Already Used'}
                        {status === 'error' && 'Something Went Wrong'}
                    </h1>
                    <p className="text-[17px] leading-[1.7] text-gray-500 mb-10">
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
                    <div className="bg-card/95 backdrop-blur-sm border border-gray-200 rounded-2xl p-10 md:p-12 text-center shadow-xl">
                        <div className="flex justify-center mb-8">
                            <div className="w-20 h-20 rounded-full bg-gray-50 flex items-center justify-center">
                                <AlertCircle className="h-10 w-10 text-gray-500" />
                            </div>
                        </div>
                        <h1 className="text-3xl font-semibold tracking-[-0.02em] text-gray-900 mb-4">
                            Email Mismatch
                        </h1>
                        <p className="text-[17px] leading-[1.7] text-gray-500 mb-2">
                            You are currently signed in as
                        </p>
                        <p className="text-[17px] font-semibold text-gray-900 tabular-nums mb-5">
                            {userEmail}
                        </p>
                        <p className="text-[17px] leading-[1.7] text-gray-500 mb-2">
                            This guest invite was sent to
                        </p>
                        <p className="text-[17px] font-semibold text-gray-900 tabular-nums mb-6">
                            {accessLink?.email}
                        </p>
                        <p className="text-[15px] text-gray-500 mb-10">
                            Please sign out and sign in with the correct
                            Microsoft account.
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

    // Valid guest invite - show sign up form
    return pageShell(
        <>
            {/* Guest Invite Info Card */}
            <motion.div
                initial={{ opacity: 0, y: 20 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                className="mb-6"
            >
                <div className="bg-card/95 backdrop-blur-sm border border-gray-200 rounded-2xl p-8 md:p-10 shadow-lg">
                    <div className="flex items-center gap-4 mb-6">
                        <div className="w-12 h-12 rounded-full bg-gray-50 flex items-center justify-center">
                            <Shield className="h-6 w-6 text-[color:var(--accent-teal)]" />
                        </div>
                        <div>
                            <div className="text-xs font-medium text-gray-400 mb-1">
                                <CheckCircle2 className="w-3 h-3 inline mr-1" />
                                Guest Access
                            </div>
                            <h2 className="text-2xl font-semibold tracking-[-0.02em] text-gray-900">
                                You&apos;re Invited as a Guest
                            </h2>
                        </div>
                    </div>

                    <div className="space-y-3 text-[15px]">
                        <div className="flex items-center gap-2 text-gray-500">
                            <Mail className="h-4 w-4 shrink-0" />
                            <span>
                                Invite sent to:{' '}
                                <strong className="text-gray-900 font-semibold">
                                    {accessLink?.email}
                                </strong>
                            </span>
                        </div>
                        {accessLink?.project && (
                            <div className="flex items-center gap-2 text-gray-500">
                                <CheckCircle2 className="h-4 w-4 shrink-0" />
                                <span>
                                    Project:{' '}
                                    <strong className="text-gray-900 font-semibold">
                                        {accessLink.project.name}
                                    </strong>
                                </span>
                            </div>
                        )}
                        {accessLink?.expiresAt && (
                            <div className="flex items-center gap-2 text-gray-500">
                                <Calendar className="h-4 w-4 shrink-0" />
                                <span>
                                    Access expires:{' '}
                                    <strong className="text-gray-900 font-semibold tabular-nums">
                                        {new Date(
                                            accessLink.expiresAt,
                                        ).toLocaleDateString()}
                                    </strong>
                                </span>
                            </div>
                        )}
                    </div>

                    <div className="mt-6 p-4 bg-gray-50 border border-gray-200 rounded-lg">
                        <p className="text-[14px] text-gray-500 leading-[1.7]">
                            <strong className="text-gray-800">
                                Guest access
                            </strong>{' '}
                            gives you limited access to the specified project.
                            You must sign up using a Microsoft account with the
                            email{' '}
                            <strong className="text-gray-800">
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
                <div className="bg-card/95 backdrop-blur-sm border border-gray-200 rounded-2xl p-8 md:p-12 shadow-xl">
                    <div className="mb-8 text-center">
                        <h1 className="text-3xl md:text-4xl font-semibold tracking-[-0.02em] text-gray-900">
                            Accept Guest Invitation
                        </h1>
                    </div>
                    <div className="flex justify-center">
                        <SignUp
                            routing="hash"
                            forceRedirectUrl="/invite/guest/callback"
                            initialValues={{
                                emailAddress: accessLink?.email || '',
                            }}
                            appearance={CLERK_INVITE_APPEARANCE}
                        />
                    </div>
                </div>
            </motion.div>
        </>,
    );
}
