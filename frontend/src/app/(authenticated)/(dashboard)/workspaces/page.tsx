'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@clerk/nextjs';
import {
    Folder,
    FolderOpen,
    Plus,
    MoreVertical,
    Trash2,
    Search,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import Link from 'next/link';
import {
    workspaceApi,
    workspaceUrlSegment,
    getOwnerDisplayName,
    type Workspace,
} from '@/lib/api';
import { getCached, setCached, invalidateCached } from '@/lib/pageCache';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { CreateWorkspaceDialog } from '@/components/dialogs/CreateWorkspaceDialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Progress } from '@/components/ui/progress';
import { motion } from 'framer-motion';

const CACHE_KEY = 'workspaces';
const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function WorkspacesPage() {
    const { getToken } = useAuth();
    const { user: _dbUser } = useDbUser();
    const [workspaces, setWorkspaces] = useState<Workspace[]>(
        () => getCached<Workspace[]>(CACHE_KEY) ?? [],
    );
    const [isLoading, setIsLoading] = useState(() => !getCached(CACHE_KEY));
    const [searchQuery, setSearchQuery] = useState('');
    const [showCreateDialog, setShowCreateDialog] = useState(false);
    const [workspaceToDelete, setWorkspaceToDelete] =
        useState<Workspace | null>(null);
    const [deleteConfirmation, setDeleteConfirmation] = useState('');
    const [isDeleting, setIsDeleting] = useState(false);

    const fetchWorkspaces = async () => {
        try {
            const token = await getToken();
            if (!token) {
                toast.error('You must be logged in to view workspaces');
                return;
            }
            const response = await workspaceApi.getWorkspaces(token);
            const fetched = response.data || [];
            setCached(CACHE_KEY, fetched);
            setWorkspaces(fetched);
        } catch (error) {
            console.error('Failed to fetch workspaces:', error);
            toast.error('Failed to load workspaces');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        fetchWorkspaces();
    }, []);

    const handleCreateSuccess = () => {
        fetchWorkspaces();
    };

    const handleDeleteClick = (workspace: Workspace, e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        if (workspace.name === 'My Workspace') {
            toast.error("Cannot delete 'My Workspace'");
            return;
        }
        setDeleteConfirmation('');
        setWorkspaceToDelete(workspace);
    };

    const handleConfirmDelete = async () => {
        if (!workspaceToDelete) return;
        if (workspaceToDelete.name === 'My Workspace') {
            toast.error("Cannot delete 'My Workspace'");
            return;
        }
        if (deleteConfirmation !== workspaceToDelete.name) {
            toast.error('Please type the workspace name exactly to confirm');
            return;
        }

        try {
            setIsDeleting(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            await workspaceApi.deleteWorkspace(token, workspaceToDelete.id);
            toast.success('Workspace deleted successfully');
            invalidateCached(CACHE_KEY);
            setWorkspaceToDelete(null);
            fetchWorkspaces();
        } catch (error) {
            console.error('Failed to delete workspace:', error);
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'Failed to delete workspace',
            );
        } finally {
            setIsDeleting(false);
            setDeleteConfirmation('');
        }
    };

    const filteredWorkspaces = workspaces.filter(
        (w) =>
            w.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
            w.description?.toLowerCase().includes(searchQuery.toLowerCase()),
    );

    const ownedWorkspaces = filteredWorkspaces.filter(
        (w) => w.accessType === 'owned' || !w.accessType,
    );
    const memberWorkspaces = filteredWorkspaces.filter(
        (w) => w.accessType === 'member',
    );
    const shellWorkspaces = filteredWorkspaces.filter(
        (w) => w.accessType === 'shell',
    );

    const renderWorkspaceRow = (workspace: Workspace, i: number) => {
        const isOwned =
            workspace.accessType === 'owned' || !workspace.accessType;
        const isShell = workspace.accessType === 'shell';
        return (
            <motion.div
                key={workspace.id}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{
                    duration: 0.3,
                    ease: EASING,
                    delay: 0.15 + i * 0.06,
                }}
            >
                <Link
                    href={`/workspaces/${workspaceUrlSegment(workspace)}`}
                    className="block"
                >
                    <div className="flex items-center gap-3 px-6 py-3.5 border-b border-gray-200 hover:bg-gray-50 transition-colors group cursor-pointer">
                        {/* Icon */}
                        <div className="h-8 w-8 rounded-md bg-gray-50 border border-gray-200 flex items-center justify-center shrink-0 shadow-none">
                            {isShell ? (
                                <FolderOpen className="h-4 w-4 text-gray-500" />
                            ) : (
                                <Folder className="h-4 w-4 text-primary" />
                            )}
                        </div>

                        {/* Name + description */}
                        <div className="flex-1 min-w-0">
                            <p className="text-[15px] font-medium text-gray-900 group-hover:underline decoration-[color:var(--gray-500)]/40 underline-offset-2 truncate">
                                {workspace.name}
                            </p>
                            <p className="text-[12px] text-gray-500 truncate mt-0.5">
                                {!isOwned && workspace.owner
                                    ? `Owned by ${getOwnerDisplayName(workspace.owner)}`
                                    : workspace.description || 'No description'}
                            </p>
                        </div>

                        {/* Progress — hide for shell */}
                        <div className="w-36 flex items-center gap-2 shrink-0">
                            {!isShell && (
                                <>
                                    <Progress
                                        value={workspace.progress || 0}
                                        className="h-1.5 flex-1"
                                    />
                                    <span className="text-[11px] text-gray-500 w-8 text-right tabular-nums">
                                        {workspace.progress || 0}%
                                    </span>
                                </>
                            )}
                        </div>

                        {/* Projects */}
                        <div className="w-20 flex items-center gap-1.5 text-[12px] text-gray-500 shrink-0">
                            <Folder className="h-3.5 w-3.5" />
                            <span>
                                {workspace.workspaceProjects?.length ?? 0}
                            </span>
                        </div>

                        {/* Created date */}
                        <div className="w-24 text-[12px] text-gray-500 tabular-nums shrink-0">
                            {new Date(workspace.createdAt).toLocaleDateString(
                                'en-US',
                                {
                                    month: 'short',
                                    day: 'numeric',
                                    year: 'numeric',
                                },
                            )}
                        </div>

                        {/* More menu — only for owned */}
                        <div className="w-8 shrink-0 flex justify-end">
                            {isOwned && (
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-6 w-6 opacity-0 group-hover:opacity-100 transition-opacity text-gray-500 hover:text-gray-900 cursor-pointer"
                                            onClick={(e) => {
                                                e.preventDefault();
                                                e.stopPropagation();
                                            }}
                                        >
                                            <MoreVertical className="h-4 w-4" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent
                                        align="end"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <DropdownMenuItem
                                            className="text-destructive focus:text-destructive"
                                            onClick={(e) =>
                                                handleDeleteClick(workspace, e)
                                            }
                                        >
                                            <Trash2 className="mr-2 h-4 w-4" />
                                            Delete
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            )}
                        </div>
                    </div>
                </Link>
            </motion.div>
        );
    };

    const renderSectionHeader = (title: string) => (
        <div className="flex items-center gap-3 px-6 py-2 bg-card border-b border-gray-200">
            <div className="w-9 shrink-0" />
            <div className="flex-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                {title}
            </div>
            <div className="w-36 shrink-0" />
            <div className="w-20 text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 shrink-0">
                Projects
            </div>
            <div className="w-24 text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 shrink-0">
                Created
            </div>
            <div className="w-8 shrink-0" />
        </div>
    );

    return (
        <>
            <div className="flex flex-col h-full bg-background overflow-hidden">
                {/* Sticky Header */}
                <motion.div
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.4, ease: EASING, delay: 0.15 }}
                    className="sticky top-0 z-10 bg-background/95 backdrop-blur-xl border-b border-gray-200 px-6 py-3 flex items-center justify-between shrink-0"
                >
                    <div>
                        <h1 className="text-lg font-semibold text-gray-900">
                            Workspaces
                        </h1>
                        <p className="text-[13px] text-gray-500 mt-0.5">
                            {isLoading
                                ? 'Loading…'
                                : `${workspaces.length} workspace${workspaces.length !== 1 ? 's' : ''}`}
                        </p>
                    </div>
                    <Button
                        className="gap-1.5 cursor-pointer"
                        onClick={() => setShowCreateDialog(true)}
                    >
                        <Plus className="h-4 w-4" />
                        New Workspace
                    </Button>
                </motion.div>

                {/* Search Bar */}
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.35, ease: EASING, delay: 0.21 }}
                    className="px-6 py-2 border-b border-gray-200 bg-card/50 shrink-0"
                >
                    <div className="relative max-w-xs">
                        <Search className="absolute left-3 top-2.5 h-4 w-4 text-gray-500" />
                        <Input
                            placeholder="Search workspaces…"
                            className="pl-9 bg-card border-gray-200 text-gray-900 placeholder:text-gray-500"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                        />
                    </div>
                </motion.div>

                {/* List */}
                <div className="flex-1 overflow-y-auto">
                    {isLoading ? (
                        <div>
                            {[...Array(5)].map((_, i) => (
                                <div
                                    key={i}
                                    className="flex items-center gap-3 px-6 py-4 border-b border-gray-200"
                                >
                                    <Skeleton className="h-8 w-8 rounded-md shrink-0" />
                                    <div className="flex-1 space-y-1.5">
                                        <Skeleton className="h-4 w-48" />
                                        <Skeleton className="h-3 w-72" />
                                    </div>
                                    <Skeleton className="h-2 w-20 rounded-full" />
                                    <Skeleton className="h-3 w-12" />
                                    <Skeleton className="h-3 w-20" />
                                </div>
                            ))}
                        </div>
                    ) : filteredWorkspaces.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-20 text-center">
                            <div className="h-12 w-12 rounded-md bg-gray-50 border border-gray-200 flex items-center justify-center mb-4 shadow-none">
                                <Folder className="h-6 w-6 text-primary" />
                            </div>
                            <p className="text-[14px] font-medium text-gray-900 mb-1">
                                {searchQuery
                                    ? 'No workspaces found'
                                    : 'No workspaces yet'}
                            </p>
                            <p className="text-[12px] text-gray-500 mb-4">
                                {searchQuery
                                    ? `No results for "${searchQuery}"`
                                    : 'Create your first workspace to get started.'}
                            </p>
                            {!searchQuery && (
                                <Button
                                    size="sm"
                                    className="gap-1.5 cursor-pointer"
                                    onClick={() => setShowCreateDialog(true)}
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                    Create Workspace
                                </Button>
                            )}
                        </div>
                    ) : (
                        <div>
                            {/* My Workspaces */}
                            {ownedWorkspaces.length > 0 && (
                                <>
                                    {renderSectionHeader('My Workspaces')}
                                    {ownedWorkspaces.map((ws, i) =>
                                        renderWorkspaceRow(ws, i),
                                    )}
                                </>
                            )}

                            {/* Shared with me */}
                            {memberWorkspaces.length > 0 && (
                                <>
                                    {renderSectionHeader('Shared with me')}
                                    {memberWorkspaces.map((ws, i) =>
                                        renderWorkspaceRow(ws, i),
                                    )}
                                </>
                            )}

                            {/* Via project access */}
                            {shellWorkspaces.length > 0 && (
                                <>
                                    {renderSectionHeader('Via project access')}
                                    {shellWorkspaces.map((ws, i) =>
                                        renderWorkspaceRow(ws, i),
                                    )}
                                </>
                            )}
                        </div>
                    )}
                </div>
            </div>

            <CreateWorkspaceDialog
                open={showCreateDialog}
                onOpenChange={setShowCreateDialog}
                onSuccess={handleCreateSuccess}
            />

            {/* Delete Workspace Dialog */}
            <Dialog
                open={!!workspaceToDelete}
                onOpenChange={(open) => !open && setWorkspaceToDelete(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Delete Workspace</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to delete this workspace? All
                            projects in this workspace will be moved to your
                            &quot;My Workspace&quot;. This action cannot be
                            undone.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="py-3 space-y-3">
                        <Label>
                            Type{' '}
                            <span className="font-bold">
                                {workspaceToDelete?.name}
                            </span>{' '}
                            to confirm
                        </Label>
                        <Input
                            value={deleteConfirmation}
                            onChange={(e) =>
                                setDeleteConfirmation(e.target.value)
                            }
                            placeholder="Enter workspace name"
                            autoFocus
                        />
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setWorkspaceToDelete(null)}
                            disabled={isDeleting}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleConfirmDelete}
                            disabled={
                                isDeleting ||
                                deleteConfirmation !== workspaceToDelete?.name
                            }
                        >
                            {isDeleting ? 'Deleting...' : 'Delete Workspace'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
