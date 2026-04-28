'use client';

import { useState, useEffect, useCallback } from 'react';
import { notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { projectApi, taskApi, type Project, type Task } from '@/lib/api';
import { toast } from 'sonner';
import { getCached, setCached } from '@/lib/pageCache';
import { usePageChatContext } from '@/hooks/usePageChatContext';
import { resolveProjectId } from '@/lib/projectUtils';

type ProjectPageData = { project: Project; tasks: Task[] };

interface UseProjectPageOptions {
    slug: string;
    /** When true, resolves slugs via resolveProjectId before fetching. */
    resolveSlug?: boolean;
}

export function useProjectPage({ slug, resolveSlug }: UseProjectPageOptions) {
    const { getToken } = useAuth();
    const cacheKey = `project:${slug}`;

    const [project, setProject] = useState<Project | null>(
        () => getCached<ProjectPageData>(cacheKey)?.project ?? null,
    );
    const [tasks, setTasks] = useState<Task[]>(
        () => getCached<ProjectPageData>(cacheKey)?.tasks ?? [],
    );
    const [isLoading, setIsLoading] = useState(() => !getCached(cacheKey));

    usePageChatContext({
        type: 'project',
        projectId: project?.id,
        label: project?.name,
    });

    const fetchData = useCallback(async () => {
        try {
            const token = await getToken();
            if (!token) return;

            let projectId = slug;
            if (resolveSlug) {
                const resolved = await resolveProjectId(token, slug);
                if (!resolved) {
                    notFound();
                    return;
                }
                projectId = resolved;
            }

            const projectResponse = await projectApi.getProject(
                token,
                projectId,
            );
            if (!projectResponse.data) {
                notFound();
                return;
            }
            const fetchedProject = projectResponse.data;
            setProject(fetchedProject);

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
    }, [slug, resolveSlug, getToken, cacheKey]);

    useEffect(() => {
        if (slug) {
            fetchData();
        }
    }, [slug, fetchData]);

    const handleTaskAdded = useCallback(
        (task: Task) => {
            setTasks((prev) => {
                const newTasks = [...prev, task];
                setProject((p) => {
                    if (p) setCached(cacheKey, { project: p, tasks: newTasks });
                    return p;
                });
                return newTasks;
            });
        },
        [cacheKey],
    );

    const handleTaskRemoved = useCallback(
        (taskId: string) => {
            setTasks((prev) => {
                const updated = prev.filter((t) => t.id !== taskId);
                setProject((p) => {
                    if (p) setCached(cacheKey, { project: p, tasks: updated });
                    return p;
                });
                return updated;
            });
        },
        [cacheKey],
    );

    const handleTasksRemoved = useCallback(
        (taskIds: string[]) => {
            const idSet = new Set(taskIds);
            setTasks((prev) => {
                const updated = prev.filter((t) => !idSet.has(t.id));
                setProject((p) => {
                    if (p) setCached(cacheKey, { project: p, tasks: updated });
                    return p;
                });
                return updated;
            });
        },
        [cacheKey],
    );

    return {
        project,
        tasks,
        isLoading,
        fetchData,
        handleTaskAdded,
        handleTaskRemoved,
        handleTasksRemoved,
    };
}
