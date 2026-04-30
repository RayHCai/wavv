import React, { useState, useCallback } from 'react';
import {
    type Project,
    type Task,
    type CustomField,
    projectApi,
    customFieldApi,
    taskApi,
} from '@/lib/api';
import { toast } from 'sonner';
import { ExternalLink } from 'lucide-react';

interface UseProjectActionsParams {
    project: Project;
    tasks: Task[];
    customFields: CustomField[];
    getToken: () => Promise<string | null>;
    onRefresh: () => void;
    triggerRefresh: () => void;
    router: { push: (url: string) => void };
}

export function useProjectActions({
    project,
    tasks,
    customFields,
    getToken,
    onRefresh,
    triggerRefresh,
    router,
}: UseProjectActionsParams) {
    const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);

    const handleArchiveProject = useCallback(async () => {
        triggerRefresh();
        router.push('/all-projects');
        try {
            const token = await getToken();
            if (!token) return;
            await projectApi.archiveProject(token, project.id);
            toast.success('Project archived successfully');
        } catch (error) {
            console.error('Failed to archive project:', error);
            toast.error('Failed to archive project');
        }
    }, [getToken, project.id, triggerRefresh, router]);

    const handleDeleteProject = useCallback(async () => {
        // Optimistic: close dialog, navigate away, refresh sidebar immediately
        setDeleteDialogOpen(false);
        triggerRefresh();
        router.push('/all-projects');

        // Fire backend delete in background
        try {
            const token = await getToken();
            if (!token) return;
            await projectApi.deleteProject(token, project.id);
            toast.success('Project deleted successfully');
        } catch {
            toast.error('Failed to delete project');
        }
    }, [getToken, project.id, triggerRefresh, router]);

    const handleCopyProject = useCallback(async () => {
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            // Manual copy to avoid "Copy of" prefix on tasks

            // 1. Create new project
            const newProjectName = `Copy of ${project.name}`;
            const newProjectResponse = await projectApi.createProject(
                token,
                newProjectName,
                project.description,
            );

            if (!newProjectResponse.data) {
                throw new Error('Failed to create new project');
            }
            const newProjectId = newProjectResponse.data.id;

            // 3. Create Custom Fields
            const fieldIdMap = new Map<string, string>();

            for (const field of customFields) {
                const newFieldResponse = await customFieldApi.createCustomField(
                    token,
                    newProjectId,
                    {
                        name: field.name,
                        dataType: field.dataType,
                        customOptions: field.customOptions,
                        defaultValue: field.defaultValue,
                        description: field.description,
                        required: field.required,
                        color: field.color,
                    },
                );
                if (newFieldResponse.data) {
                    fieldIdMap.set(field.id, newFieldResponse.data.id);
                }
            }

            // 4. Create Tasks
            toast.info(`Copying ${tasks.length} tasks...`);

            // Create tasks in parallel batches of 5 to speed up but not overwhelm
            const batchSize = 5;
            for (let i = 0; i < tasks.length; i += batchSize) {
                const batch = tasks.slice(i, i + batchSize);
                await Promise.all(
                    batch.map(async (task) => {
                        const newCustomFields: Record<string, string> = {};

                        // Map custom values
                        if (task.customFieldValues) {
                            task.customFieldValues.forEach((val) => {
                                const newFieldId = fieldIdMap.get(
                                    val.customFieldId,
                                );
                                if (newFieldId) {
                                    // For USER type, the value is userId, which is fine to copy as is (same workspace)
                                    newCustomFields[newFieldId] = val.value;
                                }
                            });
                        }

                        await taskApi.createTask(token, newProjectId, {
                            name: task.name, // DIRECT NAME COPY - NO PREFIX
                            description: task.description,
                            dueAt: task.dueAt,
                            customFields: newCustomFields,
                        });
                    }),
                );
            }

            toast.success(
                React.createElement(
                    'div',
                    {
                        className:
                            'flex items-center justify-between gap-3 w-full',
                    },
                    React.createElement(
                        'span',
                        null,
                        'Project copied successfully.',
                    ),
                    React.createElement(
                        'button',
                        {
                            onClick: () =>
                                (window.location.href = `/projects/${newProjectId}`),
                            className:
                                'flex items-center gap-1.5 text-xs font-medium text-[var(--accent-500)] hover:underline shrink-0',
                        },
                        'View copy',
                        React.createElement(ExternalLink, {
                            className: 'h-3 w-3',
                        }),
                    ),
                ),
                { duration: 6000 },
            );
            onRefresh();
        } catch (error) {
            console.error('Failed to copy project:', error);
            toast.error('Failed to copy project');
        }
    }, [getToken, project, tasks, customFields, onRefresh]);

    const handleToggleLock = useCallback(async () => {
        const isLocked = project.isLocked;

        // Client-side validation: all tasks must be completed before locking
        if (!isLocked) {
            const incompleteTasks = tasks.filter(
                (t) => t.approvalStatus !== 'COMPLETED',
            );
            if (tasks.length === 0) {
                toast.error('Cannot lock a project with no tasks');
                return;
            }
            if (incompleteTasks.length > 0) {
                toast.error(
                    `Cannot lock project: ${incompleteTasks.length} task${incompleteTasks.length > 1 ? 's are' : ' is'} not yet completed`,
                );
                return;
            }
        }
        const token = await getToken();
        if (!token) return;
        try {
            if (isLocked) {
                await projectApi.unlockProject(token, project.id);
                toast.success('Project unlocked');
            } else {
                await projectApi.lockProject(token, project.id);
                toast.success('Project locked');
            }
            onRefresh();
        } catch (err: unknown) {
            const message = err instanceof Error ? err.message : '';
            toast.error(
                message || `Failed to ${isLocked ? 'unlock' : 'lock'} project`,
            );
        }
    }, [getToken, project.id, project.isLocked, tasks, onRefresh]);

    return {
        deleteDialogOpen,
        setDeleteDialogOpen,
        handleArchiveProject,
        handleDeleteProject,
        handleCopyProject,
        handleToggleLock,
    };
}
