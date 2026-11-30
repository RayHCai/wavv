'use client';

import Link from 'next/link';
import { motion } from 'framer-motion';
import {
    ArrowLeft,
    FileText,
    Scale,
    AlertCircle,
    CreditCard,
    Ban,
    RefreshCw,
    Gavel,
} from 'lucide-react';
import { AppBar } from '@/components/AppBar';
import { Footer } from '@/components/Footer';
import { EASING } from '@/lib/animation';

const sections = [
    {
        icon: <FileText className="w-5 h-5" />,
        title: 'Acceptance of Terms',
        content: `By accessing or using WAVV's services, you agree to be bound by these Terms of Service and all applicable laws and regulations. If you do not agree with any of these terms, you are prohibited from using or accessing our services. These terms apply to all visitors, users, and others who access or use the service.`,
    },
    {
        icon: <Scale className="w-5 h-5" />,
        title: 'Use License',
        content: `We grant you a limited, non-exclusive, non-transferable, and revocable license to use our services for your personal or internal business purposes. This license does not include the right to modify, copy, distribute, or create derivative works based on our services without our prior written consent. You may not use our services for any illegal or unauthorized purpose.`,
    },
    {
        icon: <AlertCircle className="w-5 h-5" />,
        title: 'User Responsibilities',
        content: `You are responsible for maintaining the confidentiality of your account credentials and for all activities that occur under your account. You agree to notify us immediately of any unauthorized use of your account. You must not use the service in any way that could damage, disable, or impair our servers or networks. You are solely responsible for the content you upload or share through our services.`,
    },
    {
        icon: <CreditCard className="w-5 h-5" />,
        title: 'Payment Terms',
        content: `Certain features of our services may require payment. You agree to provide accurate billing information and authorize us to charge your payment method for all fees incurred. Subscription fees are billed in advance on a monthly or annual basis and are non-refundable except as required by law. We reserve the right to change our pricing at any time with reasonable notice.`,
    },
    {
        icon: <Ban className="w-5 h-5" />,
        title: 'Limitation of Liability',
        content: `To the maximum extent permitted by law, WAVV shall not be liable for any indirect, incidental, special, consequential, or punitive damages, including loss of profits, data, or goodwill, arising out of or in connection with your use of our services. Our total liability shall not exceed the amount you paid us in the twelve months preceding the claim.`,
    },
    {
        icon: <RefreshCw className="w-5 h-5" />,
        title: 'Service Modifications',
        content: `We reserve the right to modify, suspend, or discontinue any part of our services at any time without prior notice. We may also impose limits on certain features or restrict your access to parts or all of the services without liability. We will make reasonable efforts to notify you of significant changes to our services.`,
    },
    {
        icon: <Gavel className="w-5 h-5" />,
        title: 'Governing Law',
        content: `These Terms shall be governed by and construed in accordance with the laws of the State of Delaware, without regard to its conflict of law provisions. Any disputes arising under these terms shall be resolved exclusively in the state or federal courts located in Delaware. You consent to the personal jurisdiction of such courts.`,
    },
];

export default function TermsClient() {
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
                            Terms of Service
                        </h1>
                        <p className="text-gray-500 text-[15px]">
                            Last updated: January 29, 2026
                        </p>
                    </div>

                    <div className="prose prose-neutral max-w-none">
                        <p className="text-[17px] leading-body mb-10 text-gray-500">
                            Welcome to WAVV. These Terms of Service govern your
                            use of our platform and services. Please read these
                            terms carefully before using our services. By using
                            WAVV, you acknowledge that you have read,
                            understood, and agree to be bound by these terms.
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
                            className="mt-12 p-6 rounded-md border bg-card border-gray-200"
                        >
                            <h2 className="text-lg mb-2 text-gray-900">
                                Questions?
                            </h2>
                            <p className="text-[15px] leading-body text-gray-500">
                                If you have any questions about these Terms of
                                Service, please contact us through our{' '}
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
