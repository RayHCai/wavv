'use client';

import { useAuth } from '@clerk/nextjs';
import { useUser } from '@/contexts/UserContext';
import { TaxLibraryTab } from '@/components/tax-library/TaxLibraryTab';
import { Loader2 } from 'lucide-react';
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
            <div className="flex items-center justify-center h-full bg-[var(--paper-bg)]">
                <Loader2 className="h-6 w-6 animate-spin text-[color:var(--ink-muted)]" />
            </div>
        );
    }

    return (
        <div className="flex-1 overflow-auto bg-[var(--paper-bg)]">
            <div className="max-w-[1080px] mx-auto px-6 py-8">
                <motion.div
                    className="mb-6"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    <h1 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)]">
                        Tax Library
                    </h1>
                    <p className="text-[13px] text-[color:var(--ink-muted)] mt-1">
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
