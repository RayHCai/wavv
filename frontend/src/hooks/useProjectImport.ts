import { useState, useCallback } from 'react';
import { type CustomField, taskApi } from '@/lib/api';
import { toast } from 'sonner';

interface UseProjectImportParams {
    projectId: string;
    customFields: CustomField[];
    getToken: () => Promise<string | null>;
    onRefresh: () => void;
}

export function useProjectImport({
    projectId,
    customFields,
    getToken,
    onRefresh,
}: UseProjectImportParams) {
    const [importModalOpen, setImportModalOpen] = useState(false);
    const [importFile, setImportFile] = useState<File | null>(null);
    const [isImporting, setIsImporting] = useState(false);

    const handleConfirmImport = useCallback(async () => {
        if (!importFile) return;
        setIsImporting(true);
        try {
            const XLSX = await import('xlsx');
            const data = await importFile.arrayBuffer();
            const workbook = XLSX.read(data);
            const worksheetName = workbook.SheetNames[0];
            const worksheet = workbook.Sheets[worksheetName];
            const jsonData = XLSX.utils.sheet_to_json(worksheet);

            if (jsonData.length === 0) {
                toast.error('No data found in file');
                return;
            }

            const token = await getToken();
            if (!token) return;

            let count = 0;
            for (const row of jsonData as Record<string, unknown>[]) {
                const taskName = row['Task Name'] || row['Name'] || row['Task'];
                if (!taskName || typeof taskName !== 'string') continue;

                const customFieldsPayload: Record<
                    string,
                    string | number | null
                > = {};
                customFields.forEach((field) => {
                    const value = row[field.name];
                    if (
                        typeof value === 'string' ||
                        typeof value === 'number'
                    ) {
                        customFieldsPayload[field.id] = value;
                    }
                });

                await taskApi.createTask(token, projectId, {
                    name: taskName,
                    customFields: customFieldsPayload,
                });
                count++;
            }

            toast.success(
                `Imported ${count} task${count !== 1 ? 's' : ''} successfully`,
            );
            onRefresh();
            setImportModalOpen(false);
            setImportFile(null);
        } catch (error) {
            console.error('Import failed:', error);
            toast.error('Failed to import file');
        } finally {
            setIsImporting(false);
        }
    }, [importFile, customFields, getToken, projectId, onRefresh]);

    const openImportModal = useCallback(() => {
        setImportModalOpen(true);
    }, []);

    const closeImportModal = useCallback(() => {
        setImportModalOpen(false);
        setImportFile(null);
    }, []);

    return {
        importModalOpen,
        setImportModalOpen,
        importFile,
        setImportFile,
        isImporting,
        handleConfirmImport,
        openImportModal,
        closeImportModal,
    };
}
