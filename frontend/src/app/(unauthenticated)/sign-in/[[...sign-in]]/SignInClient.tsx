'use client';

import Link from 'next/link';
import { SignIn } from '@clerk/nextjs';
import { motion } from 'framer-motion';
import { RetroWaterAnimation } from '@/components/landing/RetroWaterAnimation';
import { AppBar } from '@/components/AppBar';
import { Footer } from '@/components/Footer';

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function SignInClient() {
    return (
        <div className="min-h-screen bg-[var(--paper-bg)] text-[color:var(--ink)] overflow-x-hidden">
            <div className="fixed inset-0 z-0 pointer-events-none">
                <RetroWaterAnimation intensity="medium" />
            </div>

            <AppBar variant="simple" backLinkText="Back to Home" />

            <section className="relative flex items-center justify-center min-h-screen py-24 z-10">
                <div className="max-w-[480px] mx-auto px-6 w-full">
                    <motion.div
                        initial={{ opacity: 0, y: 30 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.5,
                            ease: EASING,
                            delay: 0.15,
                        }}
                        className="relative"
                    >
                        {/* Subtle glow behind card */}
                        <div
                            className="absolute -inset-8 rounded-3xl blur-3xl"
                            style={{
                                background:
                                    'radial-gradient(circle at center, rgba(12, 74, 110, 0.08), transparent 70%)',
                                opacity: 0.4,
                            }}
                        />

                        <div className="relative bg-[var(--surface-raised)]/90 backdrop-blur-md border border-[color:var(--border)] rounded-2xl shadow-2xl shadow-black/5 overflow-hidden">
                            {/* Header */}
                            <div className="px-8 pt-8 pb-6 text-center border-b border-[color:var(--border)]">
                                <motion.div
                                    initial={{ opacity: 0, y: 10 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        duration: 0.4,
                                        delay: 0.21,
                                        ease: EASING,
                                    }}
                                    className="mb-1"
                                >
                                    <h1 className="text-2xl font-serif font-semibold tracking-[-0.02em] mb-2 text-[color:var(--ink)]">
                                        Welcome Back
                                    </h1>
                                    <p className="text-[14px] leading-[1.7] text-[color:var(--ink-muted)]">
                                        Sign in to access your intelligent tax
                                        workspace
                                    </p>
                                </motion.div>
                            </div>

                            {/* Form Section */}
                            <motion.div
                                initial={{ opacity: 0 }}
                                animate={{ opacity: 1 }}
                                transition={{
                                    duration: 0.4,
                                    delay: 0.27,
                                    ease: EASING,
                                }}
                                className="px-8 py-6 flex flex-col items-center"
                            >
                                <div className="w-full">
                                    <SignIn
                                        forceRedirectUrl="/auth/callback"
                                        appearance={{
                                            elements: {
                                                rootBox:
                                                    'w-full flex flex-col items-center',
                                                card: '!shadow-none !border-none !bg-transparent !w-full !max-w-none !p-0 !flex !flex-col !items-center',
                                                cardBox:
                                                    '!bg-transparent w-full',
                                                header: 'hidden',
                                                headerTitle: 'hidden',
                                                headerSubtitle: 'hidden',
                                                main: '!bg-transparent w-full !flex !flex-col !items-center',
                                                main__body:
                                                    '!bg-transparent w-full !p-0 !flex !flex-col !items-center',

                                                socialButtonsBlockButton:
                                                    '!relative !overflow-visible !border !bg-[var(--surface-raised)]/50 !w-full !flex !items-center !justify-center !gap-2 !h-10 !rounded-lg !mb-0 !shadow-sm transition-all hover:!shadow-md hover:!scale-[1.01] !px-4',
                                                socialButtonsBlockButtonText:
                                                    '!font-medium !text-sm',
                                                socialButtons:
                                                    '!w-full !flex !flex-col !items-center !gap-3',
                                                socialButtonsProviderIcon:
                                                    '!mr-2 !h-5',

                                                dividerRow:
                                                    '!flex !items-center !justify-between !my-4 !w-full',
                                                dividerLine: '!h-px !flex-grow',
                                                dividerText:
                                                    '!text-xs !uppercase !tracking-wider !bg-transparent !px-4',

                                                form: '!w-full !gap-3 !mt-0 !flex !flex-col !items-center',
                                                formFieldRow: '!w-full',
                                                formField: '!w-full !mb-0',
                                                formFieldLabel:
                                                    '!text-sm !font-medium !mb-2 !text-left !block !w-full',
                                                formFieldInput:
                                                    '!w-full !h-10 !rounded-lg !border !bg-[var(--surface-raised)]/50 !px-4 !text-sm focus:!ring-2 transition-all !box-border',

                                                formButtonPrimary:
                                                    '!w-full !h-11 !rounded-lg !text-base !font-medium hover:!shadow-lg transition-all hover:!scale-[1.02] hover:!brightness-95 !shadow-sm !mt-2 !px-4',

                                                footerAction: 'hidden',
                                                footer: 'hidden',

                                                identityPreview:
                                                    '!border !rounded-lg !p-3 !mb-3 !w-full',
                                                identityPreviewText: '!text-sm',
                                                identityPreviewEditButton:
                                                    '!text-sm hover:!underline',
                                                formFieldInputShowPasswordButton:
                                                    'hover:!scale-105 transition-transform',
                                                alert: '!border !rounded-lg !mb-3 !text-sm !p-3 !w-full',
                                                alertText: '',
                                            },
                                            layout: {
                                                socialButtonsPlacement: 'top',
                                                showOptionalFields: false,
                                            },
                                            variables: {
                                                colorPrimary: '#0c4a6e',
                                                colorText: '#1a1a1a',
                                                colorTextSecondary: '#6b7280',
                                                colorBackground:
                                                    'rgba(248, 247, 244, 0.5)',
                                                colorInputBackground:
                                                    'rgba(250, 249, 246, 0.5)',
                                                colorInputText: '#1a1a1a',
                                                borderRadius: '0.5rem',
                                                fontFamily: 'inherit',
                                                fontSize: '0.875rem',
                                            },
                                        }}
                                    />

                                    <div className="mt-5 pt-4 border-t border-[color:var(--border)] w-full">
                                        <p className="text-[14px] text-center text-[color:var(--ink-muted)]">
                                            Don&apos;t have an account?{' '}
                                            <Link
                                                href="/contact"
                                                className="font-medium text-[color:var(--primary-light)] transition-colors hover:underline"
                                            >
                                                Request access
                                            </Link>
                                        </p>
                                    </div>
                                </div>
                            </motion.div>
                        </div>
                    </motion.div>
                </div>
            </section>

            <div className="relative z-10">
                <Footer />
            </div>
        </div>
    );
}
