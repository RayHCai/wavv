import { useState, useCallback } from 'react';

export interface BulkOperationsState {
    selectedTaskIds: Set<string>;
    bulkDeleteDialogOpen: boolean;
    bulkMoveSectionOpen: boolean;
    bulkFieldOpen: boolean;
    bulkFieldId: string | null;
    bulkFieldValue: string;
}

export interface BulkOperationsHandlers {
    toggleTask: (taskId: string, selected: boolean) => void;
    toggleAllTasks: (selected: boolean, allTaskIds: string[]) => void;
    deselectAll: () => void;
    openDeleteDialog: () => void;
    closeDeleteDialog: () => void;
    openMoveSection: () => void;
    closeMoveSection: () => void;
    openFieldDialog: () => void;
    closeFieldDialog: () => void;
    setBulkFieldId: (fieldId: string | null) => void;
    setBulkFieldValue: (value: string) => void;
    setSelectedTaskIds: React.Dispatch<React.SetStateAction<Set<string>>>;
    setBulkDeleteDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setBulkMoveSectionOpen: React.Dispatch<React.SetStateAction<boolean>>;
    setBulkFieldOpen: React.Dispatch<React.SetStateAction<boolean>>;
}

export function useBulkOperations(): BulkOperationsState &
    BulkOperationsHandlers {
    const [selectedTaskIds, setSelectedTaskIds] = useState<Set<string>>(
        new Set(),
    );
    const [bulkDeleteDialogOpen, setBulkDeleteDialogOpen] = useState(false);
    const [bulkMoveSectionOpen, setBulkMoveSectionOpen] = useState(false);
    const [bulkFieldOpen, setBulkFieldOpen] = useState(false);
    const [bulkFieldId, setBulkFieldId] = useState<string | null>(null);
    const [bulkFieldValue, setBulkFieldValue] = useState('');

    const toggleTask = useCallback((taskId: string, selected: boolean) => {
        setSelectedTaskIds((prev) => {
            const next = new Set(prev);
            if (selected) next.add(taskId);
            else next.delete(taskId);
            return next;
        });
    }, []);

    const toggleAllTasks = useCallback(
        (selected: boolean, allTaskIds: string[]) => {
            if (selected) {
                setSelectedTaskIds(new Set(allTaskIds));
            } else {
                setSelectedTaskIds(new Set());
            }
        },
        [],
    );

    const deselectAll = useCallback(() => {
        setSelectedTaskIds(new Set());
    }, []);

    const openDeleteDialog = useCallback(() => {
        setBulkDeleteDialogOpen(true);
    }, []);

    const closeDeleteDialog = useCallback(() => {
        setBulkDeleteDialogOpen(false);
    }, []);

    const openMoveSection = useCallback(() => {
        setBulkMoveSectionOpen(true);
    }, []);

    const closeMoveSection = useCallback(() => {
        setBulkMoveSectionOpen(false);
    }, []);

    const openFieldDialog = useCallback(() => {
        setBulkFieldOpen(true);
    }, []);

    const closeFieldDialog = useCallback(() => {
        setBulkFieldOpen(false);
        setBulkFieldId(null);
        setBulkFieldValue('');
    }, []);

    return {
        selectedTaskIds,
        bulkDeleteDialogOpen,
        bulkMoveSectionOpen,
        bulkFieldOpen,
        bulkFieldId,
        bulkFieldValue,
        toggleTask,
        toggleAllTasks,
        deselectAll,
        openDeleteDialog,
        closeDeleteDialog,
        openMoveSection,
        closeMoveSection,
        openFieldDialog,
        closeFieldDialog,
        setBulkFieldId,
        setBulkFieldValue,
        setSelectedTaskIds,
        setBulkDeleteDialogOpen,
        setBulkMoveSectionOpen,
        setBulkFieldOpen,
    };
}
