'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import { workspaceApi, type Workspace } from '@/lib/api';
import { FormDialog } from './shared/FormDialog';
import { FormDialogActions } from './shared/FormDialogActions';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { FolderOpen } from 'lucide-react';
import { cn } from '@/lib/utils';

interface WorkspacePickerDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    projectName: string;
    onSuccess?: () => void;
}

export function WorkspacePickerDialog({
    open,
    onOpenChange,
    projectId,
    projectName,
    onSuccess,
}: WorkspacePickerDialogProps) {
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
    const [loading, setLoading] = useState(true);
    const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<
        string | null
    >(null);
    const [submitting, setSubmitting] = useState(false);

    const fetchWorkspaces = useCallback(async () => {
        setLoading(true);
        try {
            const token = await getTokenRef.current();
            if (!token) return;
            const res = await workspaceApi.getWorkspaces(token);
            setWorkspaces(res.data || []);
        } catch (err) {
            console.error('Failed to fetch workspaces', err);
            toast.error('Failed to load workspaces');
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (open) {
            setSelectedWorkspaceId(null);
            fetchWorkspaces();
        }
    }, [open, fetchWorkspaces]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!selectedWorkspaceId) return;

        setSubmitting(true);
        try {
            const token = await getTokenRef.current();
            if (!token) {
                toast.error('You must be logged in to perform this action');
                return;
            }

            const res = await workspaceApi.addProjectToWorkspace(
                token,
                selectedWorkspaceId,
                projectId,
            );

            if (!res.success) {
                throw new Error(
                    res.error?.message || 'Failed to add project to workspace',
                );
            }

            const workspace = workspaces.find(
                (w) => w.id === selectedWorkspaceId,
            );
            toast.success(
                `Added "${projectName}" to ${workspace?.name ?? 'workspace'}`,
            );
            onOpenChange(false);
            onSuccess?.();
        } catch (err) {
            const message =
                err instanceof Error
                    ? err.message
                    : 'Failed to add project to workspace';
            toast.error(message);
            console.error('Failed to add project to workspace', err);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Add to Workspace"
            description={`Choose a workspace for "${projectName}".`}
        >
            <form onSubmit={handleSubmit}>
                <div className="py-4">
                    {loading ? (
                        <div className="space-y-2">
                            {[1, 2, 3].map((i) => (
                                <div
                                    key={i}
                                    className="flex items-center gap-3 p-3 rounded-md border border-border"
                                >
                                    <Skeleton className="h-8 w-8 rounded" />
                                    <Skeleton className="h-4 w-40" />
                                </div>
                            ))}
                        </div>
                    ) : workspaces.length === 0 ? (
                        <Empty
                            icon={<FolderOpen className="h-8 w-8" />}
                            title="No workspaces found"
                            description="Create a workspace first to add projects to it."
                            className="py-8"
                        />
                    ) : (
                        <div className="space-y-1.5 max-h-64 overflow-y-auto">
                            {workspaces.map((workspace) => (
                                <button
                                    key={workspace.id}
                                    type="button"
                                    onClick={() =>
                                        setSelectedWorkspaceId(workspace.id)
                                    }
                                    className={cn(
                                        'w-full flex items-center gap-3 p-3 rounded-lg border transition-colors text-left cursor-pointer',
                                        selectedWorkspaceId === workspace.id
                                            ? 'border-[color:var(--primary)] bg-[var(--surface-subtle)]'
                                            : 'border-[color:var(--border)] hover:bg-[var(--surface-subtle)]',
                                    )}
                                >
                                    <div className="flex-shrink-0 h-8 w-8 rounded-md bg-[var(--surface-subtle)] flex items-center justify-center">
                                        <FolderOpen className="h-4 w-4 text-[color:var(--ink-muted)]" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <span className="text-[14px] font-medium text-[color:var(--ink)] truncate block">
                                            {workspace.name}
                                        </span>
                                        {workspace.description && (
                                            <span className="text-[12px] text-[color:var(--ink-muted)] truncate block">
                                                {workspace.description}
                                            </span>
                                        )}
                                    </div>
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <FormDialogActions
                    onCancel={() => onOpenChange(false)}
                    submitLabel="Add to Workspace"
                    isLoading={submitting}
                    loadingLabel="Adding..."
                    disabled={!selectedWorkspaceId || loading}
                />
            </form>
        </FormDialog>
    );
}
