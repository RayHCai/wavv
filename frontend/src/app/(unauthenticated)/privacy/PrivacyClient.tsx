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
import { EASING } from '@/lib/animation';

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
        content: `You have the right to access, correct, or delete your personal information at any time. You may also opt out of receiving marketing communications from us. To exercise these rights, please contact us through our contact page.`,
    },
    {
        icon: <Bell className="w-5 h-5" />,
        title: 'Updates to This Policy',
        content: `We may update this Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last Updated" date. We encourage you to review this Privacy Policy periodically.`,
    },
];

export default function PrivacyClient() {
    return (
        <div className="min-h-screen bg-background text-gray-900 overflow-x-hidden">
            <AppBar navItems={[]} />

            <main className="max-w-4xl mx-auto px-4 pt-24 pb-12">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING }}
                >
                    <Link
                        href="/"
                        className="inline-flex items-center gap-2 text-sm mb-8 transition-colors text-gray-500 hover:text-gray-900"
                    >
                        <ArrowLeft className="w-4 h-4" />
                        Back to home
                    </Link>

                    <div className="mb-10">
                        <h1 className="tracking-tight font-bold text-4xl md:text-5xl mb-4 text-gray-900">
                            Privacy Policy
                        </h1>
                        <p className="text-gray-500 text-[15px]">
                            Last updated: January 29, 2026
                        </p>
                    </div>

                    <div className="prose prose-neutral max-w-none">
                        <p className="text-[17px] leading-body mb-10 text-gray-500">
                            At WAVV, we take your privacy seriously. This
                            Privacy Policy describes how we collect, use, and
                            share information about you when you use our
                            services. By using WAVV, you agree to the collection
                            and use of information in accordance with this
                            policy.
                        </p>

                        <div className="space-y-4">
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
                                    className="rounded-md border p-6 shadow-sm hover:shadow-md transition-shadow bg-card border-gray-200"
                                >
                                    <div className="flex items-start gap-4">
                                        <div
                                            className="w-9 h-9 rounded-md flex items-center justify-center shrink-0 shadow-sm"
                                            style={{
                                                backgroundColor:
                                                    'var(--primary)',
                                            }}
                                        >
                                            <div className="text-white">
                                                {section.icon}
                                            </div>
                                        </div>
                                        <div>
                                            <h2 className="text-lg mb-2 text-gray-900">
                                                {section.title}
                                            </h2>
                                            <p className="text-[15px] leading-body text-gray-500">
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
                            className="mt-10 p-4 rounded-md border bg-card border-gray-200"
                        >
                            <h2 className="text-lg mb-2 text-gray-900">
                                Contact Us
                            </h2>
                            <p className="text-[15px] leading-body text-gray-500">
                                If you have any questions about this Privacy
                                Policy, please contact us through our{' '}
                                <a
                                    href="/contact"
                                    className="underline hover:no-underline text-accent-500"
                                >
                                    contact page
                                </a>
                                .
                            </p>
                        </motion.div>
                    </div>
                </motion.div>
            </main>

            <Footer />
        </div>
    );
}
