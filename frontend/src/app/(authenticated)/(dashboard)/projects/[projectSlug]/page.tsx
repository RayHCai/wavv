'use client';

import { useState, useEffect } from 'react';
import { useParams, notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import dynamic from 'next/dynamic';
import { projectApi, taskApi, type Project, type Task } from '@/lib/api';

const ProjectDetailView = dynamic(
    () =>
        import('@/components/projects/ProjectDetailView').then((mod) => ({
            default: mod.ProjectDetailView,
        })),
    { ssr: false },
);
import { toast } from 'sonner';
import { Skeleton } from '@/components/ui/skeleton';
import { getCached, setCached } from '@/lib/pageCache';
import { usePageChatContext } from '@/hooks/usePageChatContext';

type ProjectPageData = { project: Project; tasks: Task[] };

export default function ProjectPage() {
    const params = useParams();
    const { getToken } = useAuth();
    const projectSlug = params.projectSlug as string;
    const cacheKey = `project:${projectSlug}`;

    const [project, setProject] = useState<Project | null>(
        () => getCached<ProjectPageData>(cacheKey)?.project ?? null,
    );
    const [tasks, setTasks] = useState<Task[]>(
        () => getCached<ProjectPageData>(cacheKey)?.tasks ?? [],
    );
    const [isLoading, setIsLoading] = useState(() => !getCached(cacheKey));

    // Set chat context for this project page
    usePageChatContext({
        type: 'project',
        projectId: project?.id,
        label: project?.name,
    });

    const fetchData = async () => {
        try {
            const token = await getToken();
            if (!token) return;

            // Fetch project by slug or ID directly
            const projectResponse = await projectApi.getProject(
                token,
                projectSlug,
            );
            if (!projectResponse.data) {
                notFound();
                return;
            }
            const fetchedProject = projectResponse.data;
            setProject(fetchedProject);

            // Fetch tasks for this project
            const tasksResponse = await taskApi.getTasksByProject(
                token,
                fetchedProject.id,
            );
            const fetchedTasks = tasksResponse.data || [];
            setTasks(fetchedTasks);
            setCached(cacheKey, {
                project: fetchedProject,
                tasks: fetchedTasks,
            });
        } catch (error) {
            console.error('Failed to fetch project data:', error);
            toast.error('Failed to load project data');
        } finally {
            setIsLoading(false);
        }
    };

    useEffect(() => {
        if (projectSlug) {
            fetchData();
        }
    }, [projectSlug]);

    if (isLoading) {
        return (
            <div className="flex flex-col h-full bg-background overflow-hidden">
                {/* Header skeleton */}
                <div className="sticky top-0 z-10 border-b border-gray-200 px-4 py-3 flex items-center justify-between shrink-0 bg-background/95">
                    <div className="flex flex-col gap-1.5">
                        <Skeleton className="h-4 w-40" />
                        <Skeleton className="h-7 w-56" />
                    </div>
                    <div className="flex gap-1.5">
                        <Skeleton className="h-8 w-20 rounded-md" />
                        <Skeleton className="h-8 w-24 rounded-md" />
                    </div>
                </div>
                {/* Toolbar skeleton */}
                <div className="px-4 py-2 flex items-center gap-1.5 shrink-0 border-b border-gray-200">
                    <Skeleton className="h-8 w-20 rounded-md" />
                    <Skeleton className="h-8 w-20 rounded-md" />
                    <Skeleton className="h-8 w-20 rounded-md" />
                </div>
                {/* Content skeleton -- task rows */}
                <div className="flex-1 overflow-auto px-4 pb-4 pt-3 space-y-1.5">
                    {[...Array(8)].map((_, i) => (
                        <Skeleton key={i} className="h-12 w-full rounded-md" />
                    ))}
                </div>
            </div>
        );
    }

    if (!project) {
        notFound();
        return null;
    }

    const handleTaskAdded = (task: Task) => {
        setTasks((prev) => {
            const newTasks = [...prev, task];
            if (project) setCached(cacheKey, { project, tasks: newTasks });
            return newTasks;
        });
    };

    const handleTaskRemoved = (taskId: string) => {
        setTasks((prev) => {
            const updated = prev.filter((t) => t.id !== taskId);
            if (project) setCached(cacheKey, { project, tasks: updated });
            return updated;
        });
    };

    const handleTasksRemoved = (taskIds: string[]) => {
        const idSet = new Set(taskIds);
        setTasks((prev) => {
            const updated = prev.filter((t) => !idSet.has(t.id));
            if (project) setCached(cacheKey, { project, tasks: updated });
            return updated;
        });
    };

    return (
        <ProjectDetailView
            project={project}
            tasks={tasks}
            onRefresh={fetchData}
            onTaskAdded={handleTaskAdded}
            onTaskRemoved={handleTaskRemoved}
            onTasksRemoved={handleTasksRemoved}
        />
    );
}
