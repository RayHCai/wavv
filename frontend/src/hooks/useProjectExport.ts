import { useCallback } from 'react';
import { type Project, type Task, type CustomField } from '@/lib/api';
import { toast } from 'sonner';

interface UseProjectExportParams {
    project: Project;
    tasks: Task[];
    customFields: CustomField[];
    getToken: () => Promise<string | null>;
}

export function useProjectExport({
    project,
    tasks,
    customFields,
    getToken: _getToken,
}: UseProjectExportParams) {
    const handleExport = useCallback(async () => {
        try {
            // Prepare data
            const dataToExport = tasks.map((task) => {
                const row: Record<string, string> = {
                    'Task Name': task.name,
                    Status: task.approvalStatus,
                };

                customFields.forEach((field) => {
                    const val = task.customFieldValues?.find(
                        (v) => v.customFieldId === field.id,
                    )?.value;

                    if (field.dataType === 'USER' && val) {
                        const u =
                            project.members.find((m) => m.id === val) ||
                            project.owners.find((o) => o.id === val);
                        row[field.name] = u
                            ? u.firstName
                                ? `${u.firstName} ${u.lastName || ''}`
                                : u.email
                            : val;
                    } else {
                        row[field.name] = val || '';
                    }
                });

                return row;
            });

            const XLSX = await import('xlsx');
            const worksheet = XLSX.utils.json_to_sheet(dataToExport);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, 'Tasks');
            XLSX.writeFile(
                workbook,
                `${project.name.replace(/\s+/g, '_')}_export.xlsx`,
            );
            toast.success('Project exported successfully');
        } catch (error) {
            console.error('Export failed:', error);
            toast.error('Failed to export project');
        }
    }, [project, tasks, customFields]);

    return { handleExport };
}
