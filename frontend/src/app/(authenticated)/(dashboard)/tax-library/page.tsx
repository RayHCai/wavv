'use client';

import { useAuth } from '@clerk/nextjs';
import { useUser } from '@/contexts/UserContext';
import dynamic from 'next/dynamic';
import { Loader2 } from 'lucide-react';

const TaxLibraryTab = dynamic(
    () =>
        import('@/components/tax-library/TaxLibraryTab').then((mod) => ({
            default: mod.TaxLibraryTab,
        })),
    { ssr: false },
);
import { usePageChatContext } from '@/hooks/usePageChatContext';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function TaxLibraryPage() {
    const { isLoaded, getToken } = useAuth();
    const { user, isLoading: isUserLoading } = useUser();

    usePageChatContext({ type: 'tax-library', label: 'Tax Library' });

    const organizationId = user?.organization?.id;

    if (!isLoaded || isUserLoading) {
        return (
            <div className="flex items-center justify-center h-full bg-background">
                <Loader2 className="h-6 w-6 animate-spin text-gray-500" />
            </div>
        );
    }

    return (
        <div className="flex-1 overflow-auto bg-background">
            <div className="max-w-[810px] mx-auto px-4 py-6">
                <motion.div
                    className="mb-4"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    <h1 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900">
                        Tax Library
                    </h1>
                    <p className="text-[13px] text-gray-500 mt-1">
                        Upload and manage your organization&apos;s tax reference
                        documents
                    </p>
                </motion.div>
                <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
                >
                    <TaxLibraryTab
                        organizationId={organizationId}
                        getToken={getToken}
                    />
                </motion.div>
            </div>
        </div>
    );
}
