'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ChevronRight, MoreVertical, Trash2 } from 'lucide-react';
import { type Project, type Task, projectApi } from '@/lib/api';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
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
    const [deleteTarget, setDeleteTarget] = useState<{
        id: string;
        name: string;
    } | null>(null);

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
                <p className="text-gray-400 text-[14px]">No projects yet</p>
                <p className="text-[13px] text-gray-300 mt-1">
                    Create a project to get started
                </p>
            </div>
        );
    }

    return (
        <div className="w-full">
            {/* Table Header */}
            <div className="grid grid-cols-12 gap-4 px-4 py-2 text-xs font-medium text-gray-500">
                <div className="col-span-4">Project</div>
                <div className="col-span-3">Owner</div>
                <div className="col-span-2 text-center">Members</div>
                <div className="col-span-2 text-center">Tasks</div>
                <div className="col-span-1" />
            </div>

            {/* Project Rows */}
            <div className="border-t border-gray-200">
                {projects.map((project) => {
                    const statsTasks = (allTasks || tasks).filter(
                        (task) => task.projectId === project.id,
                    );
                    const taskCount = statsTasks.length;
                    const memberCount = (project.members ?? []).length;
                    const owner = (project.owners ?? [])[0];

                    const isOptimistic = project.id.startsWith('optimistic-');

                    return (
                        <div
                            key={project.id}
                            className="grid grid-cols-12 gap-4 px-4 py-3 items-center border-b border-gray-200 hover:bg-gray-100 transition-colors group cursor-pointer"
                            onClick={() => {
                                if (isOptimistic) return;
                                router.push(
                                    `/projects/${project.slug ?? project.id}`,
                                );
                            }}
                        >
                            {/* Project Name */}
                            <div className="col-span-4 flex items-center gap-2.5 min-w-0">
                                <ChevronRight className="h-3.5 w-3.5 text-gray-300 shrink-0 group-hover:text-gray-400 transition-colors" />
                                <span className="text-sm font-semibold text-gray-900 truncate group-hover:text-[var(--accent-500)] transition-colors">
                                    {project.name ||
                                        `Project ${project.id.slice(0, 8)}`}
                                </span>
                            </div>

                            {/* Owner */}
                            <div className="col-span-3 flex items-center gap-2 min-w-0">
                                {owner ? (
                                    <>
                                        <div className="h-5 w-5 rounded-full bg-gray-100 flex items-center justify-center text-[10px] font-semibold text-gray-500 shrink-0">
                                            {owner.firstName?.[0] ||
                                                owner.email[0].toUpperCase()}
                                        </div>
                                        <span className="text-[13px] text-gray-500 truncate">
                                            {owner.firstName
                                                ? `${owner.firstName} ${owner.lastName || ''}`
                                                : owner.email}
                                        </span>
                                    </>
                                ) : (
                                    <span className="text-[13px] text-gray-300">
                                        —
                                    </span>
                                )}
                            </div>

                            {/* Members Count */}
                            <div className="col-span-2 text-[13px] text-gray-400 text-center">
                                {memberCount}
                            </div>

                            {/* Tasks Count */}
                            <div className="col-span-2 text-[13px] text-gray-400 text-center">
                                {taskCount}
                            </div>

                            {/* Options */}
                            <div className="col-span-1 flex justify-end">
                                <DropdownMenu>
                                    <DropdownMenuTrigger asChild>
                                        <Button
                                            variant="ghost"
                                            size="icon"
                                            disabled={isOptimistic}
                                            className="h-7 w-7 opacity-0 group-hover:opacity-100 transition-opacity text-gray-400 hover:text-gray-900 cursor-pointer disabled:opacity-0 disabled:pointer-events-none"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            <MoreVertical className="h-3.5 w-3.5" />
                                        </Button>
                                    </DropdownMenuTrigger>
                                    <DropdownMenuContent align="end">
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
