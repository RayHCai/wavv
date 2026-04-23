import { useState, useCallback } from 'react';
import type { ApprovalStatus } from '@/lib/api';

export interface TaskListOptimisticState {
    optimisticUpdates: Record<string, string>;
    optimisticTaskNames: Record<string, string>;
    optimisticApprovalStatus: Record<string, ApprovalStatus | undefined>;
    localFieldNameOverrides: Record<string, string>;
}

export interface TaskListOptimisticHandlers {
    setFieldValue: (taskId: string, fieldId: string, value: string) => void;
    clearFieldValue: (taskId: string, fieldId: string) => void;
    setTaskName: (taskId: string, name: string) => void;
    clearTaskName: (taskId: string) => void;
    setApprovalStatus: (
        taskId: string,
        status: ApprovalStatus | undefined,
    ) => void;
    clearApprovalStatus: (taskId: string) => void;
    setFieldName: (fieldId: string, name: string) => void;
    clearFieldName: (fieldId: string) => void;
    clearAll: () => void;
    clearFieldValues: () => void;
    clearAllFieldNameOverrides: () => void;
    setOptimisticUpdates: React.Dispatch<
        React.SetStateAction<Record<string, string>>
    >;
    setOptimisticTaskNames: React.Dispatch<
        React.SetStateAction<Record<string, string>>
    >;
    setOptimisticApprovalStatus: React.Dispatch<
        React.SetStateAction<Record<string, ApprovalStatus | undefined>>
    >;
    setLocalFieldNameOverrides: React.Dispatch<
        React.SetStateAction<Record<string, string>>
    >;
}

export function useTaskListOptimistic(): TaskListOptimisticState &
    TaskListOptimisticHandlers {
    const [optimisticUpdates, setOptimisticUpdates] = useState<
        Record<string, string>
    >({});
    const [optimisticTaskNames, setOptimisticTaskNames] = useState<
        Record<string, string>
    >({});
    const [optimisticApprovalStatus, setOptimisticApprovalStatus] = useState<
        Record<string, ApprovalStatus | undefined>
    >({});
    const [localFieldNameOverrides, setLocalFieldNameOverrides] = useState<
        Record<string, string>
    >({});

    const setFieldValue = useCallback(
        (taskId: string, fieldId: string, value: string) => {
            const key = `${taskId}:${fieldId}`;
            setOptimisticUpdates((prev) => ({ ...prev, [key]: value }));
        },
        [],
    );

    const clearFieldValue = useCallback((taskId: string, fieldId: string) => {
        const key = `${taskId}:${fieldId}`;
        setOptimisticUpdates((prev) => {
            const next = { ...prev };
            delete next[key];
            return next;
        });
    }, []);

    const setTaskName = useCallback((taskId: string, name: string) => {
        setOptimisticTaskNames((prev) => ({ ...prev, [taskId]: name }));
    }, []);

    const clearTaskName = useCallback((taskId: string) => {
        setOptimisticTaskNames((prev) => {
            const next = { ...prev };
            delete next[taskId];
            return next;
        });
    }, []);

    const setApprovalStatus = useCallback(
        (taskId: string, status: ApprovalStatus | undefined) => {
            setOptimisticApprovalStatus((prev) => ({
                ...prev,
                [taskId]: status,
            }));
        },
        [],
    );

    const clearApprovalStatus = useCallback((taskId: string) => {
        setOptimisticApprovalStatus((prev) => {
            const next = { ...prev };
            delete next[taskId];
            return next;
        });
    }, []);

    const setFieldName = useCallback((fieldId: string, name: string) => {
        setLocalFieldNameOverrides((prev) => ({
            ...prev,
            [fieldId]: name,
        }));
    }, []);

    const clearFieldName = useCallback((fieldId: string) => {
        setLocalFieldNameOverrides((prev) => {
            const next = { ...prev };
            delete next[fieldId];
            return next;
        });
    }, []);

    const clearAll = useCallback(() => {
        setOptimisticUpdates({});
        setOptimisticTaskNames({});
        setOptimisticApprovalStatus({});
        setLocalFieldNameOverrides({});
    }, []);

    const clearFieldValues = useCallback(() => {
        setOptimisticUpdates({});
    }, []);

    const clearAllFieldNameOverrides = useCallback(() => {
        setLocalFieldNameOverrides({});
    }, []);

    return {
        optimisticUpdates,
        optimisticTaskNames,
        optimisticApprovalStatus,
        localFieldNameOverrides,
        setFieldValue,
        clearFieldValue,
        setTaskName,
        clearTaskName,
        setApprovalStatus,
        clearApprovalStatus,
        setFieldName,
        clearFieldName,
        clearAll,
        clearFieldValues,
        clearAllFieldNameOverrides,
        setOptimisticUpdates,
        setOptimisticTaskNames,
        setOptimisticApprovalStatus,
        setLocalFieldNameOverrides,
    };
}
