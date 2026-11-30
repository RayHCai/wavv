'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { chatApi, type ChatConversation } from '@/lib/api';
import { getCached, setCached } from '@/lib/pageCache';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { Button } from '@/components/ui/button';
import {
    MessageSquare,
    Search,
    Clock,
    ChevronLeft,
    ChevronRight,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { formatShortDate } from '@/lib/dateUtils';
import { EASING } from '@/lib/animation';

const PAGE_SIZE = 10;
const CACHE_KEY = 'all-chats';

export default function AllChatsPage() {
    const router = useRouter();
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [allConversations, setAllConversations] = useState<
        ChatConversation[]
    >(() => getCached<ChatConversation[]>(CACHE_KEY) ?? []);
    const [loading, setLoading] = useState(allConversations.length === 0);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [page, setPage] = useState(1);

    // Debounce search
    useEffect(() => {
        const timer = setTimeout(() => {
            setDebouncedSearch(search);
            setPage(1);
        }, 300);
        return () => clearTimeout(timer);
    }, [search]);

    const fetchConversations = useCallback(async () => {
        const token = await getTokenRef.current();
        if (!token) return;
        try {
            const res = await chatApi.listConversations(token);
            const data = res.data ?? [];
            setAllConversations(data);
            setCached(CACHE_KEY, data);
        } catch (err) {
            console.error('Failed to fetch conversations', err);
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        fetchConversations();
    }, [fetchConversations]);

    const conversationLabel = useCallback((conv: ChatConversation) => {
        if (conv.title) return conv.title;
        return conv.agentTasks?.[0]?.prompt ?? 'Untitled conversation';
    }, []);

    // Filter by search
    const filtered = useMemo(() => {
        if (!debouncedSearch) return allConversations;
        const q = debouncedSearch.toLowerCase();
        return allConversations.filter((conv) =>
            conversationLabel(conv).toLowerCase().includes(q),
        );
    }, [allConversations, debouncedSearch, conversationLabel]);

    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const safePage = Math.min(page, totalPages);

    // Pre-load next 2 pages worth of data (already in memory — just compute slices)
    const visibleStart = (safePage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(visibleStart, visibleStart + PAGE_SIZE);

    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <motion.div
                className="border-b border-gray-200 px-3 sm:px-4 py-3 shrink-0"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.15 }}
            >
                <div className="flex items-center gap-2 mb-3">
                    <MessageSquare className="h-5 w-5 text-gray-500" />
                    <h1 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900">
                        Conversations
                    </h1>
                </div>

                <div className="relative w-full sm:max-w-xs">
                    <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-500" />
                    <Input
                        placeholder="Search conversations..."
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        className="pl-9 h-7 text-[13px]"
                    />
                </div>
            </motion.div>

            {/* Content */}
            <motion.div
                className="flex-1 overflow-auto px-3 sm:px-4 py-3"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.21 }}
            >
                {loading ? (
                    <div className="space-y-1.5">
                        {Array.from({ length: PAGE_SIZE }).map((_, i) => (
                            <div
                                key={i}
                                className="flex items-center gap-2 p-2 rounded-sm border border-gray-200"
                            >
                                <Skeleton className="h-7 w-7 rounded-sm shrink-0" />
                                <div className="flex-1 space-y-1.5">
                                    <Skeleton className="h-3.5 w-48" />
                                    <Skeleton className="h-3 w-28" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : filtered.length === 0 ? (
                    <Empty
                        icon={<MessageSquare className="h-8 w-8" />}
                        title={
                            debouncedSearch
                                ? 'No conversations match your search'
                                : 'No conversations yet'
                        }
                        description={
                            debouncedSearch
                                ? 'Try a different search term'
                                : 'Start a new chat to get going'
                        }
                        className="py-16"
                    />
                ) : (
                    <>
                        <p className="text-[12px] text-gray-500 mb-2 tabular-nums">
                            {filtered.length} conversation
                            {filtered.length !== 1 ? 's' : ''}
                            {debouncedSearch
                                ? ` matching "${debouncedSearch}"`
                                : ''}
                        </p>

                        <div className="space-y-1.5">
                            {pageItems.map((conv, index) => {
                                const label = conversationLabel(conv);
                                return (
                                    <motion.button
                                        key={conv.id}
                                        onClick={() =>
                                            router.push(`/chats/${conv.id}`)
                                        }
                                        className="w-full flex items-center gap-2 p-2 rounded-sm border border-gray-200 hover:bg-gray-50 transition-colors text-left group cursor-pointer"
                                        initial={{ opacity: 0, y: 6 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        transition={{
                                            duration: 0.35,
                                            ease: EASING,
                                            delay: 0.15 + index * 0.04,
                                        }}
                                    >
                                        <div className="flex-shrink-0 h-7 w-7 rounded-sm bg-gray-50 flex items-center justify-center">
                                            <MessageSquare className="h-4 w-4 text-gray-500" />
                                        </div>
                                        <div className="flex-1 min-w-0">
                                            <span className="text-[14px] font-medium text-gray-900 truncate block">
                                                {label}
                                            </span>
                                            <span className="flex items-center gap-1 text-[12px] text-gray-500 mt-0.5">
                                                <Clock className="h-3 w-3 shrink-0" />
                                                <span className="tabular-nums">
                                                    {formatShortDate(
                                                        conv.updatedAt,
                                                    )}
                                                </span>
                                            </span>
                                        </div>
                                    </motion.button>
                                );
                            })}
                        </div>

                        {/* Pagination */}
                        {totalPages > 1 && (
                            <div className="flex items-center justify-between mt-4 pt-3 border-t border-gray-100">
                                <span className="text-[12px] text-gray-500 tabular-nums">
                                    Page {safePage} of {totalPages}
                                </span>
                                <div className="flex items-center gap-1">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2"
                                        onClick={() =>
                                            setPage((p) => Math.max(1, p - 1))
                                        }
                                        disabled={safePage <= 1}
                                    >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                    </Button>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 px-2"
                                        onClick={() =>
                                            setPage((p) =>
                                                Math.min(totalPages, p + 1),
                                            )
                                        }
                                        disabled={safePage >= totalPages}
                                    >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </div>
                        )}
                    </>
                )}
            </motion.div>
        </div>
    );
}
