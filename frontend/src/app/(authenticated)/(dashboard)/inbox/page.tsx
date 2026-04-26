'use client';

import { useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useKnockFeed } from '@knocklabs/react';
import type { FeedItem } from '@knocklabs/client';
import dynamic from 'next/dynamic';
import { Inbox, User, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { EASING } from '@/lib/animation';

const WorkspacePickerDialog = dynamic(
    () =>
        import('@/components/dialogs/WorkspacePickerDialog').then((mod) => ({
            default: mod.WorkspacePickerDialog,
        })),
    { ssr: false },
);
import { formatRelativeTime } from '@/lib/dateUtils';

interface ProjectAssignedData {
    projectId?: string;
    projectName?: string;
    actorName?: string;
    [key: string]: unknown;
}

function getActorName(item: FeedItem): string {
    if (item.actors && item.actors.length > 0) {
        const actor = item.actors[0];
        if ('name' in actor && actor.name) {
            return actor.name;
        }
        if ('email' in actor && actor.email) {
            return actor.email;
        }
    }
    const data = item.data as ProjectAssignedData | null;
    if (data?.actorName) {
        return data.actorName;
    }
    return 'Someone';
}

function getProjectName(item: FeedItem): string {
    const data = item.data as ProjectAssignedData | null;
    return data?.projectName ?? 'a project';
}

function getProjectId(item: FeedItem): string | null {
    const data = item.data as ProjectAssignedData | null;
    return data?.projectId ?? null;
}

export default function InboxPage() {
    const { feedClient, useFeedStore } = useKnockFeed();
    const { items, metadata, loading } = useFeedStore();

    const [pickerOpen, setPickerOpen] = useState(false);
    const [selectedItem, setSelectedItem] = useState<FeedItem | null>(null);

    const handleDismiss = useCallback(
        async (item: FeedItem) => {
            try {
                await feedClient.markAsArchived(item);
            } catch (err) {
                console.error('Failed to dismiss notification', err);
            }
        },
        [feedClient],
    );

    const handleAddToWorkspace = useCallback((item: FeedItem) => {
        setSelectedItem(item);
        setPickerOpen(true);
    }, []);

    const handlePickerSuccess = useCallback(() => {
        if (selectedItem) {
            feedClient.markAsArchived(selectedItem);
        }
        setSelectedItem(null);
    }, [selectedItem, feedClient]);

    // Filter for unarchived items only (archived_at is null)
    const visibleItems = items.filter((item: FeedItem) => !item.archived_at);

    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <motion.div
                className="border-b border-gray-200 px-3 sm:px-4 py-3 shrink-0"
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.15 }}
            >
                <div className="flex items-center gap-3">
                    <Inbox className="h-5 w-5 text-gray-500" />
                    <div>
                        <h1 className="font-semibold tracking-[-0.02em] text-gray-900">
                            Inbox
                        </h1>
                        <p className="text-[12px] text-gray-500">
                            Notifications for projects assigned to you.
                            {metadata.unread_count > 0 && (
                                <span className="ml-1 font-medium text-gray-900">
                                    {metadata.unread_count} unread
                                </span>
                            )}
                        </p>
                    </div>
                </div>
            </motion.div>

            {/* Content */}
            <div className="flex-1 overflow-auto px-3 sm:px-4 py-3">
                {loading ? (
                    <div className="space-y-1.5">
                        {[1, 2, 3, 4].map((i) => (
                            <div
                                key={i}
                                className="flex items-start gap-2 p-3 rounded-md border border-gray-200"
                            >
                                <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                                <div className="flex-1 space-y-1.5">
                                    <Skeleton className="h-4 w-64" />
                                    <Skeleton className="h-3 w-40" />
                                </div>
                                <div className="flex gap-2 shrink-0">
                                    <Skeleton className="h-8 w-20 rounded" />
                                    <Skeleton className="h-8 w-32 rounded" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : visibleItems.length === 0 ? (
                    <Empty
                        icon={<Inbox className="h-8 w-8" />}
                        title="Your inbox is empty"
                        description="When projects are assigned to you, they will appear here."
                        className="py-16"
                    />
                ) : (
                    <motion.div
                        className="space-y-1.5"
                        initial="hidden"
                        animate="visible"
                        variants={{
                            hidden: {},
                            visible: { transition: { staggerChildren: 0.06 } },
                        }}
                    >
                        <p className="text-[12px] text-gray-500 mb-3">
                            {visibleItems.length} notification
                            {visibleItems.length !== 1 ? 's' : ''}
                        </p>
                        {visibleItems.map((item: FeedItem) => {
                            const actorName = getActorName(item);
                            const projectName = getProjectName(item);
                            const projectId = getProjectId(item);
                            const isUnread = !item.read_at;

                            return (
                                <motion.div
                                    key={item.id}
                                    variants={{
                                        hidden: { opacity: 0, y: 8 },
                                        visible: {
                                            opacity: 1,
                                            y: 0,
                                            transition: {
                                                duration: 0.35,
                                                ease: EASING,
                                            },
                                        },
                                    }}
                                    className={`flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3 p-3 rounded-md border transition-colors ${
                                        isUnread
                                            ? 'border-primary/20 bg-primary/5'
                                            : 'border-gray-200'
                                    }`}
                                >
                                    <div className="flex items-start gap-2 flex-1 min-w-0">
                                        {/* Actor avatar placeholder */}
                                        <div className="flex-shrink-0 h-8 w-8 rounded-full bg-gray-50 flex items-center justify-center">
                                            <User className="h-4 w-4 text-gray-500" />
                                        </div>

                                        {/* Content */}
                                        <div className="flex-1 min-w-0">
                                            <p className="text-[14px] text-gray-900">
                                                <span className="font-medium">
                                                    {actorName}
                                                </span>{' '}
                                                assigned you to{' '}
                                                <span className="font-medium">
                                                    {projectName}
                                                </span>
                                            </p>
                                            <p className="text-[12px] text-gray-500 mt-0.5 tabular-nums">
                                                {formatRelativeTime(
                                                    new Date(item.inserted_at),
                                                )}
                                            </p>
                                        </div>
                                    </div>

                                    {/* Actions */}
                                    <div className="flex items-center gap-2 shrink-0 pl-10 sm:pl-0">
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() => handleDismiss(item)}
                                        >
                                            Dismiss
                                        </Button>
                                        {projectId && (
                                            <Button
                                                size="sm"
                                                onClick={() =>
                                                    handleAddToWorkspace(item)
                                                }
                                            >
                                                <FolderOpen className="h-3.5 w-3.5 mr-1.5" />
                                                <span className="hidden sm:inline">
                                                    Add to workspace
                                                </span>
                                                <span className="sm:hidden">
                                                    Add
                                                </span>
                                            </Button>
                                        )}
                                    </div>
                                </motion.div>
                            );
                        })}
                    </motion.div>
                )}
            </div>

            {/* Workspace Picker Dialog */}
            {selectedItem && (
                <WorkspacePickerDialog
                    open={pickerOpen}
                    onOpenChange={(open) => {
                        setPickerOpen(open);
                        if (!open) setSelectedItem(null);
                    }}
                    projectId={getProjectId(selectedItem) ?? ''}
                    projectName={getProjectName(selectedItem)}
                    onSuccess={handlePickerSuccess}
                />
            )}
        </div>
    );
}
