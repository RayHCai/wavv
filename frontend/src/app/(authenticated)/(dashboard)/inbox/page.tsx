'use client';

import { useState, useCallback } from 'react';
import { useKnockFeed } from '@knocklabs/react';
import type { FeedItem } from '@knocklabs/client';
import { Inbox, User, FolderOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { WorkspacePickerDialog } from '@/components/dialogs/WorkspacePickerDialog';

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

function formatTimestamp(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
    });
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
            <div className="border-b border-border px-6 py-4">
                <div className="flex items-center gap-3">
                    <Inbox className="h-5 w-5 text-muted-foreground" />
                    <div>
                        <h1 className="text-lg font-semibold tracking-tight">
                            Inbox
                        </h1>
                        <p className="text-xs text-muted-foreground">
                            Notifications for projects assigned to you.
                            {metadata.unread_count > 0 && (
                                <span className="ml-1 font-medium text-foreground">
                                    {metadata.unread_count} unread
                                </span>
                            )}
                        </p>
                    </div>
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-auto px-6 py-4">
                {loading ? (
                    <div className="space-y-3">
                        {[1, 2, 3, 4].map((i) => (
                            <div
                                key={i}
                                className="flex items-start gap-3 p-4 rounded-md border border-border"
                            >
                                <Skeleton className="h-9 w-9 rounded-full shrink-0" />
                                <div className="flex-1 space-y-2">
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
                        className="py-20"
                    />
                ) : (
                    <div className="space-y-2">
                        <p className="text-xs text-muted-foreground mb-3">
                            {visibleItems.length} notification
                            {visibleItems.length !== 1 ? 's' : ''}
                        </p>
                        {visibleItems.map((item: FeedItem) => {
                            const actorName = getActorName(item);
                            const projectName = getProjectName(item);
                            const projectId = getProjectId(item);
                            const isUnread = !item.read_at;

                            return (
                                <div
                                    key={item.id}
                                    className={`flex items-start gap-3 p-4 rounded-md border transition-colors ${
                                        isUnread
                                            ? 'border-primary/20 bg-primary/5'
                                            : 'border-border'
                                    }`}
                                >
                                    {/* Actor avatar placeholder */}
                                    <div className="flex-shrink-0 h-9 w-9 rounded-full bg-muted flex items-center justify-center">
                                        <User className="h-4 w-4 text-muted-foreground" />
                                    </div>

                                    {/* Content */}
                                    <div className="flex-1 min-w-0">
                                        <p className="text-sm">
                                            <span className="font-medium">
                                                {actorName}
                                            </span>{' '}
                                            assigned you to{' '}
                                            <span className="font-medium">
                                                {projectName}
                                            </span>
                                        </p>
                                        <p className="text-xs text-muted-foreground mt-0.5">
                                            {formatTimestamp(item.inserted_at)}
                                        </p>
                                    </div>

                                    {/* Actions */}
                                    <div className="flex items-center gap-2 shrink-0">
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
                                                Add to workspace
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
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
