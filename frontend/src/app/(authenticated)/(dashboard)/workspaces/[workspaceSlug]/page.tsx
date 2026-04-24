'use client';

import { useState, useEffect, useRef } from 'react';
import {
    useParams,
    notFound,
    useRouter,
    useSearchParams,
} from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ProjectListView } from '@/components/projects/ProjectListView';
import { Button } from '@/components/ui/button';
import { ArrowLeft, MoreHorizontal, Plus, Edit2, Trash2 } from 'lucide-react';
import Link from 'next/link';
import {
    workspaceApi,
    projectApi,
    taskApi,
    getOwnerDisplayName,
    type Workspace,
    type Project,
    type Task,
} from '@/lib/api';
import { getCached, setCached, invalidateCached } from '@/lib/pageCache';
import { CreateProjectDialog } from '@/components/dialogs/CreateProjectDialog';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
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
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { useSidebarRefresh } from '@/contexts/SidebarContext';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { usePageChatContext } from '@/hooks/usePageChatContext';
import { motion } from 'framer-motion';

type WorkspacePageData = {
    workspace: Workspace;
    projects: Project[];
    tasks: Task[];
};

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function WorkspaceDetailsPage() {
    const params = useParams();
    const router = useRouter();
    const searchParams = useSearchParams();
    const { getToken } = useAuth();
    const { triggerRefresh } = useSidebarRefresh();
    const { user: dbUser } = useDbUser();

    const workspaceId = params.workspaceSlug as string;
    const cacheKey = `workspace:${workspaceId}`;

    const [workspace, setWorkspace] = useState<Workspace | null>(
        () => getCached<WorkspacePageData>(cacheKey)?.workspace ?? null,
    );
    const [projects, setProjects] = useState<Project[]>(
        () => getCached<WorkspacePageData>(cacheKey)?.projects ?? [],
    );
    const [tasks, setTasks] = useState<Task[]>(
        () => getCached<WorkspacePageData>(cacheKey)?.tasks ?? [],
    );
    const [isLoading, setIsLoading] = useState(() => !getCached(cacheKey));
    const [showCreateProjectDialog, setShowCreateProjectDialog] = useState(
        searchParams.get('createProject') === 'true',
    );
    const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

    // Set chat context for this workspace page
    usePageChatContext({
        type: 'workspace',
        workspaceId: workspace?.id,
        label: workspace?.name,
    });
    const [editWorkspaceName, setEditWorkspaceName] = useState(
        () => getCached<WorkspacePageData>(cacheKey)?.workspace.name ?? '',
    );
    const [editWorkspaceDescription, setEditWorkspaceDescription] = useState(
        () =>
            getCached<WorkspacePageData>(cacheKey)?.workspace.description ?? '',
    );
    const [deleteConfirmation, setDeleteConfirmation] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const nameInputRef = useRef<HTMLInputElement>(null);

    const fetchData = async () => {
        try {
            const token = await getToken();
            if (!token) {
                toast.error('You must be logged in');
                return;
            }

            // Resolve slug/my-workspace to a real workspace ID.
            // The backend /workspaces/:id endpoint expects a real ID; slug resolution
            // may not be available on all backend versions.
            const isCuid = /^c[a-z0-9]{20,}$/.test(workspaceId);
            let resolvedId = workspaceId;

            if (!isCuid) {
                // Fetch all workspaces and find the matching one by slug or personal flag
                const allWorkspacesRes =
                    await workspaceApi.getWorkspaces(token);
                const allWorkspaces = allWorkspacesRes.data || [];
                const matched = allWorkspaces.find(
                    (ws) =>
                        ws.id === workspaceId ||
                        (workspaceId === 'my-workspace' && ws.isPersonal),
                );
                if (!matched) {
                    notFound();
                    return;
                }
                resolvedId = matched.id;
            }

            // Fetch workspace details
            const workspaceResponse = await workspaceApi.getWorkspace(
                token,
                resolvedId,
            );
            if (!workspaceResponse.data) {
                notFound();
                return;
            }
            const fetchedWorkspace = workspaceResponse.data;
            setWorkspace(fetchedWorkspace);
            setEditWorkspaceName(fetchedWorkspace.name);
            setEditWorkspaceDescription(fetchedWorkspace.description || '');

            // Extract projects from workspace's bookmarked projects
            const fetchedProjects = (fetchedWorkspace.workspaceProjects ?? [])
                .sort((a, b) => a.order - b.order)
                .map((wp) => wp.project);
            setProjects(fetchedProjects);

            // Fetch tasks for all projects in parallel
            const taskResponses = await Promise.all(
                fetchedProjects.map((project) =>
                    taskApi.getTasksByProject(token, project.id),
                ),
            );
            const allTasks: Task[] = taskResponses.flatMap((r) => r.data || []);
            setTasks(allTasks);
            setCached(cacheKey, {
                workspace: fetchedWorkspace,
                projects: fetchedProjects,
                tasks: allTasks,
            });
        } catch (error) {
            console.error('Failed to fetch data:', error);
            toast.error('Failed to load workspace data');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        fetchData();
    }, [workspaceId]);

    const handleCreateProject = () => {
        setShowCreateProjectDialog(true);
    };

    const handleSuccess = () => {
        fetchData();
    };

    const handleOptimisticCreateProject = (
        name: string,
        description?: string,
    ) => {
        const realWorkspaceId = workspace?.id ?? workspaceId;
        const tempId = `optimistic-${Date.now()}`;
        const optimisticProject: Project = {
            id: tempId,
            name,
            description,
            isArchived: false,
            isLocked: false,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            owners: [],
            members: [],
        };
        setProjects((prev) => [...prev, optimisticProject]);

        (async () => {
            try {
                const token = await getToken();
                if (!token) throw new Error('Not authenticated');
                const res = await projectApi.createProject(
                    token,
                    name,
                    description,
                );
                // Bookmark the project to this workspace
                if (res.data?.id) {
                    await workspaceApi.addProjectToWorkspace(
                        token,
                        realWorkspaceId,
                        res.data.id,
                    );
                }
                if (res.data) {
                    setProjects((prev) =>
                        prev.map((p) => (p.id === tempId ? res.data! : p)),
                    );
                    triggerRefresh();
                    toast.success('Project created successfully');
                } else {
                    throw new Error('No data returned');
                }
            } catch {
                setProjects((prev) => prev.filter((p) => p.id !== tempId));
                toast.error('Failed to create project');
            }
        })();
    };

    const handleInlineSave = async (name: string, description: string) => {
        if (!workspace) return;
        if (
            name.trim() === workspace.name &&
            description === (workspace.description || '')
        )
            return;
        if (!name.trim()) {
            setEditWorkspaceName(workspace.name);
            return;
        }
        try {
            const token = await getToken();
            if (!token) return;
            await workspaceApi.updateWorkspace(token, workspace.id, {
                name: name.trim(),
                description,
            });
            toast.success('Workspace updated');
            fetchData();
        } catch {
            toast.error('Failed to update workspace');
            setEditWorkspaceName(workspace.name);
            setEditWorkspaceDescription(workspace.description || '');
        }
    };

    const handleDeleteWorkspace = async () => {
        if (!workspace) return;

        if (workspace.isPersonal) {
            toast.error('Cannot delete your personal workspace');
            return;
        }

        if (deleteConfirmation !== workspace.name) {
            toast.error('Please type the workspace name exactly to confirm');
            return;
        }

        try {
            setIsSubmitting(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await workspaceApi.deleteWorkspace(token, workspace.id);
            toast.success('Workspace deleted successfully');
            invalidateCached(cacheKey, 'workspaces');
            setDeleteDialogOpen(false);
            router.push('/workspaces');
        } catch (error) {
            console.error('Failed to delete workspace:', error);
            toast.error(
                error instanceof Error
                    ? error.message
                    : 'Failed to delete workspace',
            );
        } finally {
            setIsSubmitting(false);
            setDeleteConfirmation('');
        }
    };

    // Export workspace removed - not yet implemented

    if (isLoading) {
        return (
            <div className="flex flex-col h-full bg-background overflow-hidden">
                {/* Header skeleton */}
                <div className="sticky top-0 z-10 border-b border-gray-200 px-4 py-3 flex items-center justify-between shrink-0 bg-background/95">
                    <div className="flex flex-col gap-1.5">
                        <Skeleton className="h-4 w-28" />
                        <Skeleton className="h-6 w-52" />
                    </div>
                    <Skeleton className="h-8 w-24 rounded-lg" />
                </div>
                {/* Toolbar skeleton */}
                <div className="px-4 py-2 flex items-center shrink-0 border-b border-gray-200">
                    <Skeleton className="h-8 w-28 rounded-lg" />
                </div>
                {/* Content skeleton */}
                <div className="flex-1 overflow-auto px-4 pb-4 pt-3 space-y-2">
                    {[...Array(5)].map((_, i) => (
                        <Skeleton key={i} className="h-16 w-full rounded-lg" />
                    ))}
                </div>
            </div>
        );
    }

    if (!workspace) {
        notFound();
        return null;
    }

    return (
        <>
            <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.3, ease: EASING }}
                className="flex flex-col h-full bg-background overflow-hidden"
            >
                {/* Header */}
                <motion.div
                    initial={{ opacity: 0, y: -6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.35, ease: EASING, delay: 0.15 }}
                    className="sticky top-0 z-10 border-b border-gray-200 px-4 py-1.5 flex items-center justify-between shrink-0 bg-background/95 backdrop-blur-xl"
                >
                    <div className="flex items-center gap-1.5 min-w-0">
                        <Link
                            href="/workspaces"
                            className="flex items-center gap-1.5 text-gray-500 hover:text-gray-900 transition-colors cursor-pointer shrink-0"
                        >
                            <ArrowLeft className="h-3.5 w-3.5" />
                            <span className="text-[13px] font-medium">
                                Workspaces
                            </span>
                        </Link>
                        <span className="text-gray-200 text-[13px]">/</span>
                        <span className="text-[14px] font-semibold text-gray-900 truncate">
                            {workspace.name}
                        </span>
                        {workspace.owner &&
                            workspace.ownerId !== dbUser?.id && (
                                <span className="inline-flex items-center rounded-full bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600 shrink-0">
                                    {getOwnerDisplayName(workspace.owner)}
                                </span>
                            )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="gap-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer h-6 text-[12px]"
                            onClick={handleCreateProject}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            New Project
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-6 w-6 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                                >
                                    <MoreHorizontal className="h-4 w-4" />
                                </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem
                                    onClick={() =>
                                        nameInputRef.current?.focus()
                                    }
                                >
                                    <Edit2 className="mr-2 h-4 w-4" />
                                    Edit Name / Description
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    onClick={() => setDeleteDialogOpen(true)}
                                    className="text-destructive focus:text-destructive"
                                >
                                    <Trash2 className="mr-2 h-4 w-4" />
                                    Delete Workspace
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                </motion.div>

                {/* Content */}
                <div className="flex-1 overflow-auto">
                    {/* Workspace title & description — editable inline */}
                    <motion.div
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.35,
                            ease: EASING,
                            delay: 0.21,
                        }}
                        className="px-8 pt-6 pb-1.5"
                    >
                        <input
                            ref={nameInputRef}
                            value={editWorkspaceName}
                            onChange={(e) =>
                                setEditWorkspaceName(e.target.value)
                            }
                            onBlur={() =>
                                handleInlineSave(
                                    editWorkspaceName,
                                    editWorkspaceDescription,
                                )
                            }
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') e.currentTarget.blur();
                                if (e.key === 'Escape') {
                                    setEditWorkspaceName(workspace.name);
                                    e.currentTarget.blur();
                                }
                            }}
                            className="font-semibold tracking-[-0.02em] text-[24px] text-gray-900 bg-transparent border-none outline-none w-full p-0 cursor-text hover:bg-gray-50/50 rounded-md px-1.5 -mx-2 py-1 transition-colors focus:bg-gray-50/50"
                            title="Click to edit workspace name"
                        />
                        <textarea
                            value={editWorkspaceDescription}
                            onChange={(e) =>
                                setEditWorkspaceDescription(e.target.value)
                            }
                            onBlur={() =>
                                handleInlineSave(
                                    editWorkspaceName,
                                    editWorkspaceDescription,
                                )
                            }
                            onKeyDown={(e) => {
                                if (e.key === 'Escape') {
                                    setEditWorkspaceDescription(
                                        workspace.description || '',
                                    );
                                    e.currentTarget.blur();
                                }
                            }}
                            placeholder="Add a description..."
                            rows={1}
                            className="text-[15px] text-gray-500 bg-transparent border-none outline-none w-full resize-none p-0 mt-1 cursor-text hover:bg-gray-50/50 rounded-md px-1.5 -mx-2 py-1 transition-colors focus:bg-gray-50/50 placeholder:text-gray-200 placeholder:italic"
                            title="Click to edit workspace description"
                        />
                    </motion.div>

                    <div className="border-t border-gray-200 mx-8 my-3" />

                    {/* Projects list */}
                    <motion.div
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.35,
                            ease: EASING,
                            delay: 0.27,
                        }}
                        className="px-8 pb-6"
                    >
                        <ProjectListView
                            projects={projects}
                            tasks={tasks}
                            allTasks={tasks}
                            onRefresh={handleSuccess}
                        />
                    </motion.div>
                </div>
            </motion.div>

            <CreateProjectDialog
                open={showCreateProjectDialog}
                onOpenChange={setShowCreateProjectDialog}
                workspaceId={workspace?.id ?? workspaceId}
                onOptimisticSubmit={handleOptimisticCreateProject}
            />

            {/* Members Dialog removed — workspaces are now personal */}

            {/* Delete Workspace Dialog */}
            <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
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
                            <span className="font-bold">{workspace?.name}</span>{' '}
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
                            onClick={() => {
                                setDeleteDialogOpen(false);
                                setDeleteConfirmation('');
                            }}
                            disabled={isSubmitting}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleDeleteWorkspace}
                            disabled={
                                isSubmitting ||
                                deleteConfirmation !== workspace?.name
                            }
                        >
                            {isSubmitting ? 'Deleting...' : 'Delete Workspace'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
