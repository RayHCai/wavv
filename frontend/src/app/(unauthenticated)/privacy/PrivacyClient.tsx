'use client';

import Link from 'next/link';
import { motion } from 'framer-motion';
import {
    ArrowLeft,
    Shield,
    Eye,
    Lock,
    Server,
    UserCheck,
    Bell,
} from 'lucide-react';
import { AppBar } from '@/components/AppBar';
import { Footer } from '@/components/Footer';

const EASING = [0.22, 0.8, 0.26, 1] as const;

const sections = [
    {
        icon: <Eye className="w-5 h-5" />,
        title: 'Information We Collect',
        content: `We collect information you provide directly to us, including your name, email address, company name, and any other information you choose to provide. When you use our services, we automatically collect certain information about your device, including your IP address, browser type, operating system, and usage patterns.`,
    },
    {
        icon: <Server className="w-5 h-5" />,
        title: 'How We Use Your Information',
        content: `We use the information we collect to provide, maintain, and improve our services, process transactions, send you technical notices and support messages, and respond to your comments and questions. We may also use the information to send you marketing communications, in accordance with your preferences.`,
    },
    {
        icon: <Shield className="w-5 h-5" />,
        title: 'Data Security',
        content: `We implement appropriate technical and organizational security measures designed to protect your personal information against unauthorized access, alteration, disclosure, or destruction. All data is encrypted in transit and at rest using industry-standard encryption protocols.`,
    },
    {
        icon: <UserCheck className="w-5 h-5" />,
        title: 'Data Sharing',
        content: `We do not sell your personal information. We may share your information with third-party service providers who perform services on our behalf, such as hosting, analytics, and customer service. These providers are bound by contractual obligations to keep your information confidential.`,
    },
    {
        icon: <Lock className="w-5 h-5" />,
        title: 'Your Rights',
        content: `You have the right to access, correct, or delete your personal information at any time. You may also opt out of receiving marketing communications from us. To exercise these rights, please contact us at privacy@wavv.ai.`,
    },
    {
        icon: <Bell className="w-5 h-5" />,
        title: 'Updates to This Policy',
        content: `We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last Updated" date. We encourage you to review this Privacy Policy periodically.`,
    },
];

export default function PrivacyClient() {
    return (
        <div className="min-h-screen bg-[var(--paper-bg)] text-[var(--ink)] overflow-x-hidden">
            <AppBar navItems={[]} />

            <main className="max-w-4xl mx-auto px-6 pt-32 pb-16">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING }}
                >
                    <Link
                        href="/"
                        className="inline-flex items-center gap-2 text-sm mb-8 transition-colors text-[var(--ink-muted)] hover:text-[var(--ink)]"
                    >
                        <ArrowLeft className="w-4 h-4" />
                        Back to home
                    </Link>

                    <div className="mb-12">
                        <h1 className="font-serif tracking-heading text-4xl md:text-5xl mb-4 text-[var(--ink)]">
                            Privacy Policy
                        </h1>
                        <p className="text-[var(--ink-muted)] text-[15px]">
                            Last updated: January 29, 2026
                        </p>
                    </div>

                    <div className="prose prose-neutral max-w-none">
                        <p className="text-[17px] leading-body mb-12 text-[var(--ink-muted)]">
                            At Wavv, we take your privacy seriously. This
                            Privacy Policy describes how we collect, use, and
                            share information about you when you use our
                            services. By using Wavv, you agree to the collection
                            and use of information in accordance with this
                            policy.
                        </p>

                        <div className="space-y-6">
                            {sections.map((section, index) => (
                                <motion.div
                                    key={section.title}
                                    initial={{ opacity: 0, y: 20 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        duration: 0.5,
                                        delay: 0.15 + index * 0.06,
                                        ease: EASING,
                                    }}
                                    className="rounded-lg border p-6 shadow-sm hover:shadow-md transition-shadow bg-[var(--surface-raised)] border-[var(--border)]"
                                >
                                    <div className="flex items-start gap-4">
                                        <div
                                            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0 shadow-sm"
                                            style={{
                                                backgroundColor:
                                                    'var(--primary)',
                                            }}
                                        >
                                            <div className="text-[#faf9f6]">
                                                {section.icon}
                                            </div>
                                        </div>
                                        <div>
                                            <h2 className="font-serif text-xl mb-3 text-[var(--ink)]">
                                                {section.title}
                                            </h2>
                                            <p className="text-[15px] leading-body text-[var(--ink-muted)]">
                                                {section.content}
                                            </p>
                                        </div>
                                    </div>
                                </motion.div>
                            ))}
                        </div>

                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{
                                duration: 0.5,
                                delay: 0.15 + sections.length * 0.06,
                                ease: EASING,
                            }}
                            className="mt-12 p-6 rounded-lg border bg-[var(--surface)] border-[var(--border)]"
                        >
                            <h2 className="font-serif text-xl mb-3 text-[var(--ink)]">
                                Contact Us
                            </h2>
                            <p className="text-[15px] leading-body text-[var(--ink-muted)]">
                                If you have any questions about this Privacy
                                Policy, please contact us at{' '}
                                <a
                                    href="mailto:privacy@wavv.ai"
                                    className="underline hover:no-underline text-[var(--primary-light)]"
                                >
                                    privacy@wavv.ai
                                </a>
                            </p>
                        </motion.div>
                    </div>
                </motion.div>
            </main>

            <Footer />
        </div>
    );
}
