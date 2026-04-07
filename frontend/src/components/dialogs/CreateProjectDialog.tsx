'use client';

import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { projectApi, workspaceApi } from '@/lib/api';
import { useAuthenticatedMutation } from '@/hooks/useAuthenticatedMutation';
import { useDialogForm } from '@/hooks/useDialogForm';
import { FormDialog } from './shared/FormDialog';
import { FormDialogField } from './shared/FormDialogField';
import { FormDialogActions } from './shared/FormDialogActions';

interface CreateProjectDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    workspaceId?: string;
    onSuccess?: () => void;
    /** When provided, called immediately on submit (before API). Dialog closes instantly; caller owns the API call. */
    onOptimisticSubmit?: (name: string, description?: string) => void;
}

interface ProjectFormData {
    name: string;
    description: string;
}

export function CreateProjectDialog({
    open,
    onOpenChange,
    workspaceId,
    onSuccess,
    onOptimisticSubmit,
}: CreateProjectDialogProps) {
    const { mutate, isLoading } = useAuthenticatedMutation({
        mutationFn: async (token, name: string, description?: string) => {
            const res = await projectApi.createProject(
                token,
                name,
                description,
            );
            // If created within a workspace context, bookmark the project to it
            if (workspaceId && res.data?.id) {
                await workspaceApi.addProjectToWorkspace(
                    token,
                    workspaceId,
                    res.data.id,
                );
            }
            return res;
        },
        successMessage: 'Project created successfully',
        requiresSidebarRefresh: true,
        onSuccess: () => {
            setTimeout(() => {
                onSuccess?.();
            }, 100);
        },
    });

    const form = useDialogForm<ProjectFormData>({
        initialValues: { name: '', description: '' },
        validate: (values) => {
            if (!values.name.trim()) {
                return { name: 'Project name is required' };
            }
            return null;
        },
        onSubmit: async (values) => {
            if (onOptimisticSubmit) {
                // Optimistic path: close immediately, caller handles API
                onOptimisticSubmit(
                    values.name,
                    values.description || undefined,
                );
                onOpenChange(false);
            } else {
                await mutate(values.name, values.description || undefined);
                onOpenChange(false);
            }
        },
        resetOnSuccess: true,
    });

    return (
        <FormDialog
            open={open}
            onOpenChange={onOpenChange}
            title="Create New Project"
            description="Create a new project."
        >
            <form onSubmit={form.handleSubmit}>
                <div className="grid gap-4 py-4">
                    <FormDialogField
                        label="Project Name"
                        name="name"
                        required
                        error={form.errors.name}
                    >
                        <Input
                            id="name"
                            placeholder="Enter project name..."
                            value={form.values.name}
                            onChange={(e) =>
                                form.handleChange('name', e.target.value)
                            }
                            disabled={isLoading}
                            autoFocus
                        />
                    </FormDialogField>

                    <FormDialogField
                        label="Project Description"
                        name="description"
                        description="Optional"
                    >
                        <Textarea
                            id="description"
                            placeholder="Add a description for this project..."
                            value={form.values.description}
                            onChange={(e) =>
                                form.handleChange('description', e.target.value)
                            }
                            disabled={isLoading}
                            rows={3}
                        />
                    </FormDialogField>
                </div>

                <FormDialogActions
                    onCancel={() => onOpenChange(false)}
                    submitLabel="Create Project"
                    isLoading={isLoading}
                    loadingLabel="Creating..."
                />
            </form>
        </FormDialog>
    );
}
