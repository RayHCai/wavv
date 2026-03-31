'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ChevronRight, MoreVertical, FolderInput, Trash2 } from 'lucide-react';
import {
    type Project,
    type Task,
    type Workspace,
    workspaceApi,
    projectApi,
} from '@/lib/api';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { useSidebarRefresh } from '@/contexts/SidebarContext';

interface ProjectListViewProps {
    projects: Project[];
    tasks: Task[];
    allTasks?: Task[];
    onRefresh?: () => void;
}

export function ProjectListView({
    projects,
    tasks,
    allTasks,
    onRefresh,
}: ProjectListViewProps) {
    const router = useRouter();
    const { getToken } = useAuth();
    const { triggerRefresh } = useSidebarRefresh();
    const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
    const [deleteTarget, setDeleteTarget] = useState<{
        id: string;
        name: string;
    } | null>(null);

    // Fetch all workspaces for the move menu
    useEffect(() => {
        const fetchWorkspaces = async () => {
            try {
                const token = await getToken();
                if (!token) return;

                const response = await workspaceApi.getWorkspaces(token);
                setWorkspaces(response.data || []);
            } catch (error) {
                console.error('Failed to fetch workspaces:', error);
            }
        };

        fetchWorkspaces();
    }, [getToken]);

    const handleMoveProject = async (
        projectId: string,
        targetWorkspaceId: string,
        currentWorkspaceId: string,
    ) => {
        if (targetWorkspaceId === currentWorkspaceId) {
            toast.info('Project is already in this workspace');
            return;
        }

        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await projectApi.updateProject(token, projectId, {
                workspaceId: targetWorkspaceId,
            });

            toast.success('Project moved successfully');
            triggerRefresh();
            onRefresh?.();
        } catch (error) {
            console.error('Failed to move project:', error);
            toast.error('Failed to move project');
        }
    };

    const handleDeleteProject = async () => {
        if (!deleteTarget) return;

        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await projectApi.deleteProject(token, deleteTarget.id);
            toast.success('Project deleted');
            triggerRefresh();
            onRefresh?.();
        } catch (error) {
            console.error('Failed to delete project:', error);
            toast.error('Failed to delete project');
        } finally {
            setDeleteTarget(null);
        }
    };

    if (projects.length === 0) {
        return (
            <div className="flex flex-col items-center justify-center h-40 text-center">
                <p className="text-[#a1a1aa] text-[14px]">No projects yet</p>
                <p className="text-[13px] text-[#d4d4d8] mt-1">
                    Create a project to get started
                </p>
            </div>
        );
    }

    return (
        <div className="w-full">
            {/* Table Header */}
            <div className="grid grid-cols-12 gap-4 px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-[#a1a1aa]">
                <div className="col-span-4">Project</div>
                <div className="col-span-3">Owner</div>
                <div className="col-span-2 text-center">Members</div>
                <div className="col-span-2 text-center">Tasks</div>
                <div className="col-span-1" />
            </div>

            {/* Project Rows */}
            <div className="border-t border-[#e4e4e7]">
                {projects.map((project) => {
                    const statsTasks = (allTasks || tasks).filter(
                        (task) => task.projectId === project.id,
                    );
                    const taskCount = statsTasks.length;
                    const memberCount = project.members.length;
                    const owner = project.owners[0];
                    const otherWorkspaces = workspaces.filter(
                        (w) => w.id !== project.workspaceId,
                    );

                    return (
                        <div
                            key={project.id}
                            className="grid grid-cols-12 gap-4 px-4 py-3 items-center border-b border-[#f0f0f2] hover:bg-[#f8f9fa] transition-colors group cursor-pointer"
                            onClick={() =>
                                router.push(
                                    `/workspaces/${project.workspace?.isPersonal ? 'my-workspace' : (project.workspace?.slug ?? project.workspaceId)}/projects/${project.slug ?? project.id}`,
                                )
                            }
                        >
                            {/* Project Name */}
                            <div className="col-span-4 flex items-center gap-2.5 min-w-0">
                                <ChevronRight className="h-3.5 w-3.5 text-[#d4d4d8] shrink-0 group-hover:text-[#a1a1aa] transition-colors" />
                                <span className="text-[13px] font-medium text-[#1a1a2e] truncate group-hover:text-[#5a7f9a] transition-colors">
                                    {project.name ||
                                        `Project ${project.id.slice(0, 8)}`}
                                </span>
                            </div>

                            {/* Owner */}
                            <div className="col-span-3 flex items-center gap-2 min-w-0">
                                {owner ? (
                                    <>
                                        <div className="h-5 w-5 rounded-full bg-[#f4f4f5] flex items-center justify-center text-[10px] font-semibold text-[#71717a] shrink-0">
                                            {owner.firstName?.[0] ||
                                                owner.email[0].toUpperCase()}
                                        </div>
                                        <span className="text-[13px] text-[#71717a] truncate">
                                            {owner.firstName
                                                ? `${owner.firstName} ${owner.lastName || ''}`
                                                : owner.email}
                                        </span>
                                    </>
                                ) : (
                                    <span className="text-[13px] text-[#d4d4d8]">
                                        —
                                    </span>
                                )}
                            </div>

                            {/* Members Count */}
                            <div className="col-span-2 text-[13px] text-[#a1a1aa] text-center">
                                {memberCount}
                            </div>

                            {/* Tasks Count */}
                            <div className="col-span-2 text-[13px] text-[#a1a1aa] text-center">
                                {taskCount}
                            </div>

                            {/* Options */}
                            <div className="col-span-1 flex justify-end">
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-[#a1a1aa] hover:text-[#1a1a2e] cursor-pointer"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <MoreVertical className="h-3.5 w-3.5" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
                                        <DropdownMenuSub>
                                            <DropdownMenuSubTrigger>
                                                <FolderInput className="h-4 w-4 mr-2" />
                                                Move to Workspace
                                            </DropdownMenuSubTrigger>
                                            <DropdownMenuSubContent>
                                                {otherWorkspaces.length > 0 ? (
                                                    otherWorkspaces.map(
                                                        (workspace) => (
                                                            <DropdownMenuItem
                                                                key={
                                                                    workspace.id
                                                                }
                                                                onClick={(
                                                                    e,
                                                                ) => {
                                                                    e.stopPropagation();
                                                                    handleMoveProject(
                                                                        project.id,
                                                                        workspace.id,
                                                                        project.workspaceId,
                                                                    );
                                                                }}
                                                            >
                                                                {workspace.name}
                                                            </DropdownMenuItem>
                                                        ),
                                                    )
                                                ) : (
                                                    <DropdownMenuItem disabled>
                                                        No other workspaces
                                                        available
                                                    </DropdownMenuItem>
                                                )}
                                            </DropdownMenuSubContent>
                                        </DropdownMenuSub>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            className="text-red-600 focus:text-red-600 cursor-pointer"
                                            onClick={(e) => {
                                                e.stopPropagation();
                                                setDeleteTarget({
                                                    id: project.id,
                                                    name: project.name,
                                                });
                                            }}
                                        >
                                            <Trash2 className="h-4 w-4 mr-2" />
                                            Delete
                                        </DropdownMenuItem>
                                    </DropdownMenuContent>
                                </DropdownMenu>
                            </div>
                        </div>
                    );
                })}
            </div>

            {/* Delete Confirmation */}
            <AlertDialog
                open={!!deleteTarget}
                onOpenChange={(open) => !open && setDeleteTarget(null)}
            >
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Delete project</AlertDialogTitle>
                        <AlertDialogDescription>
                            Are you sure you want to delete &quot;
                            {deleteTarget?.name}&quot;? This will permanently
                            remove the project and all its tasks. This action
                            cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel className="cursor-pointer">
                            Cancel
                        </AlertDialogCancel>
                        <AlertDialogAction
                            className="bg-red-600 hover:bg-red-700 cursor-pointer"
                            onClick={handleDeleteProject}
                        >
                            Delete
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}
