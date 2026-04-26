'use client';

import {
    useState,
    useRef,
    useImperativeHandle,
    forwardRef,
    useLayoutEffect,
    useMemo,
    useCallback,
} from 'react';
import { useFieldCreation } from '@/hooks/useFieldCreation';
import { useBulkOperations } from '@/hooks/useBulkOperations';
import { useTaskListOptimistic } from '@/hooks/useTaskListOptimistic';
import {
    DndContext,
    DragOverlay,
    closestCenter,
    PointerSensor,
    KeyboardSensor,
    useSensor,
    useSensors,
    type DragEndEvent,
    type DragStartEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    sortableKeyboardCoordinates,
    verticalListSortingStrategy,
    horizontalListSortingStrategy,
    arrayMove,
} from '@dnd-kit/sortable';
import {
    Plus,
    CheckCircle2,
    Calendar,
    Type,
    Hash,
    GripVertical,
    User as UserIcon,
    ChevronRight,
    ChevronDown,
    FileText,
    CheckSquare,
    Pencil,
    ExternalLink,
    MoreVertical,
    Trash2,
} from 'lucide-react';
import { useCustomFieldTemplates } from '@/hooks/useCustomFieldTemplates';
import {
    type Task,
    type CustomField,
    type DataType,
    type User as ApiUser,
    type OrganizationDocument,
    type Section,
    type ApprovalStatus,
    customFieldApi,
    taskApi,
    approvalApi,
    sectionApi,
} from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { MultiSelect } from '@/components/ui/multi-select';
import { useAuth } from '@clerk/nextjs';
import { useUser } from '@/contexts/UserContext';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { formatDateOnly, parseDateOnly } from '@/lib/dateUtils';

import { Checkbox } from '@/components/ui/checkbox';
import { Calendar as CalendarComponent } from '@/components/ui/calendar';
import { StatusPill } from './StatusPill';
import { StatusIcon, getStatusLabel } from './StatusIcon';

// Extracted sub-components
import { EditableContent } from './EditableContent';
import { EditableHeader } from './EditableHeader';
import {
    SortableRow,
    SortableColumn,
    DroppableSectionHeader,
    ColumnResizeHandle,
} from './TaskListDndWrappers';
import { BulkActionsBar } from './TaskListBulkActions';
import { FieldCreationPopover } from './TaskListFieldCreation';
import { TaskRowActionsMenu } from './TaskRowActionsMenu';
import {
    BulkDeleteDialog,
    DeleteFieldDialog,
    SaveTemplateDialog,
} from './TaskListDialogs';
import { STATUS_COL_WIDTH, formatApprovalStatus } from './TaskListTypes';

export interface TaskListRef {
    startCreatingTask: () => void;
}

interface TaskListProps {
    tasks: Task[];
    customFields: CustomField[];
    onTaskClick: (task: Task) => void;
    onTaskEdit: (task: Task) => void;
    onTaskDelete: (taskId: string) => void;
    onTaskCopy: (task: Task) => void;
    onCustomFieldCreated: () => void;
    onTaskCreated: () => void;
    onTaskAdded: (task: Task) => void;
    onTasksRemoved?: (taskIds: string[]) => void;
    projectId: string;
    workspaceId: string;
    members: ApiUser[];
    documents?: OrganizationDocument[];
    groupByField: string | null;
    sections?: Section[];
    onRenameSection?: (sectionId: string, name: string) => void;
    onDeleteSection?: (sectionId: string) => void;
    hiddenColumns?: Set<string>;
    readOnly?: boolean;
    isProjectOwner?: boolean;
}

export const TaskList = forwardRef<TaskListRef, TaskListProps>(
    (
        {
            tasks,
            customFields,
            onTaskClick,
            onTaskEdit: _onTaskEdit,
            onTaskDelete: _onTaskDelete,
            onTaskCopy: _onTaskCopy,
            onCustomFieldCreated,
            onTaskCreated,
            onTaskAdded,
            onTasksRemoved,
            projectId,
            workspaceId,
            members,
            documents = [],
            groupByField,
            sections = [],
            onRenameSection,
            onDeleteSection,
            hiddenColumns,
            readOnly = false,
            isProjectOwner = false,
        },
        ref,
    ) => {
        const { getToken } = useAuth();
        const { user: currentUser } = useUser();
        const orgPrefix = currentUser?.organization?.name
            ? currentUser.organization.name
                  .replace(/[^a-zA-Z]/g, '')
                  .slice(0, 3)
                  .toUpperCase() || 'TSK'
            : 'TSK';
        const formatTaskId = (taskNumber: number | null | undefined) =>
            taskNumber !== null && taskNumber !== undefined
                ? `${orgPrefix}-${String(taskNumber).padStart(3, '0')}`
                : null;
        const { saveTemplateFromTask } = useCustomFieldTemplates(workspaceId);
        const { state: fieldCreation, dispatch: fieldDispatch } =
            useFieldCreation();
        const {
            isCreatingField,
            fieldName,
            fieldType,
            showRoleSelection,
            roleName,
            selectedApprovalRole,
            allowMultiple,
            isSubmitting,
            fieldToDelete,
            isDeletingField,
            templateTask,
            templateName,
        } = fieldCreation;

        const MULTIPLE_SUPPORTED_TYPES: DataType[] = [
            'USER',
            'TASK',
            'DOCUMENT',
            'CUSTOM',
        ];

        // Optimistic state management
        const {
            optimisticUpdates,
            optimisticTaskNames,
            optimisticApprovalStatus,
            localFieldNameOverrides,
            setOptimisticUpdates,
            setOptimisticTaskNames,
            setOptimisticApprovalStatus: _setOptimisticApprovalStatus,
            setLocalFieldNameOverrides: _setLocalFieldNameOverrides,
            setFieldValue: setOptimisticFieldValue,
            clearFieldValue: clearOptimisticFieldValue,
            setTaskName: setOptimisticTaskName,
            clearTaskName: clearOptimisticTaskName,
            setApprovalStatus: setOptimisticApprovalStatusValue,
            clearApprovalStatus: clearOptimisticApprovalStatusValue,
            setFieldName: setOptimisticFieldName,
            clearFieldName: clearOptimisticFieldName,
            clearAllFieldNameOverrides,
        } = useTaskListOptimistic();

        // Deduplicate members to avoid key collision errors
        const uniqueMembers = useMemo(() => {
            return Array.from(new Map(members.map((m) => [m.id, m])).values());
        }, [members]);

        // ─── DnD state & sensors ────────────────────────────────────────────
        // Local task ID order (drives flat-list rendering + row reorder)
        const [taskOrder, setTaskOrder] = useState<string[]>(() =>
            tasks.map((t) => t.id),
        );

        // Sync taskOrder when the tasks prop changes (adds/removes tasks)
        useLayoutEffect(() => {
            setTaskOrder((prev) => {
                const incoming = tasks.map((t) => t.id);
                const prevSet = new Set(prev);
                const incomingSet = new Set(incoming);
                // Keep existing order, remove deleted, append new at end
                const kept = prev.filter((id) => incomingSet.has(id));
                const added = incoming.filter((id) => !prevSet.has(id));
                return [...kept, ...added];
            });
        }, [tasks]);

        // Local field order (drives column header + cell rendering)
        const [fieldOrder, setFieldOrder] = useState<string[]>(() =>
            customFields.map((f) => f.id),
        );

        useLayoutEffect(() => {
            setFieldOrder((prev) => {
                const incoming = customFields.map((f) => f.id);
                const prevSet = new Set(prev);
                const incomingSet = new Set(incoming);
                const kept = prev.filter((id) => incomingSet.has(id));
                const added = incoming.filter((id) => !prevSet.has(id));
                return [...kept, ...added];
            });
            clearAllFieldNameOverrides();
        }, [customFields, clearAllFieldNameOverrides]);

        // Column widths (fieldId -> px width), seeded from backend
        const [columnWidths, setColumnWidths] = useState<
            Record<string, number>
        >(() =>
            Object.fromEntries(customFields.map((f) => [f.id, f.width ?? 150])),
        );

        useLayoutEffect(() => {
            setColumnWidths((prev) => {
                const next = { ...prev };
                let changed = false;
                for (const f of customFields) {
                    if (!(f.id in next)) {
                        next[f.id] = f.width ?? 150;
                        changed = true;
                    }
                }
                return changed ? next : prev;
            });
        }, [customFields]);

        // Name column width (resizable, not persisted to server)
        const [nameColWidth, setNameColWidth] = useState(300);

        const handleColumnResize = (fieldId: string, newWidth: number) => {
            setColumnWidths((prev) => ({ ...prev, [fieldId]: newWidth }));
        };

        const handleColumnResizeEnd = async (
            fieldId: string,
            finalWidth: number,
        ) => {
            const clamped = Math.max(80, Math.min(600, finalWidth));
            setColumnWidths((prev) => ({ ...prev, [fieldId]: clamped }));
            try {
                const token = await getToken();
                if (!token) return;
                await customFieldApi.updateCustomField(
                    token,
                    projectId,
                    fieldId,
                    {
                        width: clamped,
                    },
                );
            } catch {
                toast.error('Failed to save column width');
            }
        };

        const dndSensors = useSensors(
            useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
            useSensor(KeyboardSensor, {
                coordinateGetter: sortableKeyboardCoordinates,
            }),
        );

        const [activeTaskId, setActiveTaskId] = useState<string | null>(null);
        const activeTask = tasks.find((t) => t.id === activeTaskId) ?? null;

        const handleRowDragStart = (event: DragStartEvent) => {
            setActiveTaskId(event.active.id as string);
        };

        const handleRowDragEnd = async (event: DragEndEvent) => {
            setActiveTaskId(null);
            const { active, over } = event;
            if (!over) return;

            const activeId = active.id as string;
            const overId = over.id as string;

            // ── Dropped onto a section header drop zone ──────────────────────
            if (overId.startsWith('section:')) {
                const targetSectionId =
                    overId === 'section:none'
                        ? null
                        : overId.slice('section:'.length);
                const activeTask = tasks.find((t) => t.id === activeId);
                if (!activeTask) return;
                const currentSectionId = getEffectiveSectionId(activeTask);
                if (currentSectionId === targetSectionId) return;

                // Optimistic update
                setLocalTaskSectionOverrides((prev) => ({
                    ...prev,
                    [activeId]: targetSectionId,
                }));
                try {
                    const token = await getToken();
                    if (!token) return;
                    await taskApi.updateTask(token, projectId, activeId, {
                        sectionId: targetSectionId,
                    });
                    onTaskCreated();
                } catch {
                    setLocalTaskSectionOverrides((prev) => {
                        const next = { ...prev };
                        delete next[activeId];
                        return next;
                    });
                    toast.error('Failed to move task');
                }
                return;
            }

            // ── Dropped onto another task ─────────────────────────────────────
            if (activeId === overId) return;

            const activeTask = tasks.find((t) => t.id === activeId);
            const overTask = tasks.find((t) => t.id === overId);
            const activeSectionId = activeTask
                ? getEffectiveSectionId(activeTask)
                : null;
            const overSectionId = overTask
                ? getEffectiveSectionId(overTask)
                : null;

            const oldIndex = taskOrder.indexOf(activeId);
            const newIndex = taskOrder.indexOf(overId);
            const newOrder = arrayMove(taskOrder, oldIndex, newIndex);
            setTaskOrder(newOrder);

            // Optimistically update sectionId if dropping into a different section
            if (activeSectionId !== overSectionId) {
                setLocalTaskSectionOverrides((prev) => ({
                    ...prev,
                    [activeId]: overSectionId,
                }));
            }

            try {
                const token = await getToken();
                if (!token) return;

                const calls: Promise<unknown>[] = [
                    taskApi.reorderTasks(
                        token,
                        projectId,
                        newOrder.map((id, idx) => ({ id, order: idx })),
                    ),
                ];
                if (activeSectionId !== overSectionId) {
                    calls.push(
                        taskApi.updateTask(token, projectId, activeId, {
                            sectionId: overSectionId,
                        }),
                    );
                }
                await Promise.all(calls);
                if (activeSectionId !== overSectionId) {
                    onTaskCreated();
                }
            } catch {
                setTaskOrder(taskOrder);
                if (activeSectionId !== overSectionId) {
                    setLocalTaskSectionOverrides((prev) => {
                        const next = { ...prev };
                        delete next[activeId];
                        return next;
                    });
                }
                toast.error('Failed to save new task order');
            }
        };

        const handleColumnDragEnd = async (event: DragEndEvent) => {
            const { active, over } = event;
            if (!over || active.id === over.id) return;

            const oldIndex = fieldOrder.indexOf(active.id as string);
            const newIndex = fieldOrder.indexOf(over.id as string);
            const newOrder = arrayMove(fieldOrder, oldIndex, newIndex);
            setFieldOrder(newOrder);

            try {
                const token = await getToken();
                if (!token) return;
                // Persist order for each affected field
                await Promise.all(
                    newOrder.map((id, idx) =>
                        customFieldApi.updateCustomField(token, projectId, id, {
                            order: idx,
                        }),
                    ),
                );
            } catch {
                setFieldOrder(fieldOrder);
                toast.error('Failed to save new column order');
            }
        };
        // ────────────────────────────────────────────────────────────────────

        // Clear optimistic updates when tasks change (e.g., after successful refresh)
        // This prevents stale optimistic updates from persisting
        useLayoutEffect(() => {
            if (Object.keys(optimisticUpdates).length > 0) {
                // Only clear optimistic updates that are now reflected in the actual data
                setOptimisticUpdates((prev) => {
                    const next = { ...prev };
                    let hasChanges = false;

                    Object.keys(next).forEach((key) => {
                        const [taskId, fieldId] = key.split(':');
                        const task = tasks.find((t) => t.id === taskId);
                        const actualValue = task?.customFieldValues?.find(
                            (v) => v.customFieldId === fieldId,
                        )?.value;
                        const optimisticValue = next[key];

                        // Clear the optimistic update if:
                        // 1. The actual value matches the optimistic value exactly
                        // 2. Both are "empty" (undefined, null, or empty string)
                        const actualIsEmpty =
                            !actualValue || actualValue === '';
                        const optimisticIsEmpty =
                            !optimisticValue || optimisticValue === '';

                        if (
                            actualValue === optimisticValue ||
                            (actualIsEmpty && optimisticIsEmpty)
                        ) {
                            delete next[key];
                            hasChanges = true;
                        }
                    });

                    return hasChanges ? next : prev;
                });
            }
        }, [tasks, optimisticUpdates]);

        // Clear optimistic task names once the server data reflects the updated name
        useLayoutEffect(() => {
            if (Object.keys(optimisticTaskNames).length === 0) return;
            setOptimisticTaskNames((prev) => {
                const next = { ...prev };
                let hasChanges = false;
                Object.keys(next).forEach((taskId) => {
                    const task = tasks.find((t) => t.id === taskId);
                    if (!task || task.name === next[taskId]) {
                        delete next[taskId];
                        hasChanges = true;
                    }
                });
                return hasChanges ? next : prev;
            });
        }, [tasks, optimisticTaskNames]);

        // Scroll preservation on task create
        const scrollContainerRef = useRef<HTMLDivElement>(null);
        const pendingScrollRestore = useRef<number | null>(null);

        // Restore scroll position after tasks refresh (fixes MIN#1 jump-to-top)
        useLayoutEffect(() => {
            if (
                pendingScrollRestore.current !== null &&
                scrollContainerRef.current
            ) {
                scrollContainerRef.current.scrollTop =
                    pendingScrollRestore.current;
                pendingScrollRestore.current = null;
            }
        }, [tasks]);

        // Inline task creation
        const [isCreatingTask, setIsCreatingTask] = useState(false);
        const [collapsedGroups, setCollapsedGroups] = useState<
            Record<string, boolean>
        >({});

        const toggleGroup = (groupValue: string) => {
            setCollapsedGroups((prev) => ({
                ...prev,
                [groupValue]: !prev[groupValue],
            }));
        };

        // Section state
        const [collapsedSections, setCollapsedSections] = useState<
            Record<string, boolean>
        >({});
        const [editingSectionId, setEditingSectionId] = useState<string | null>(
            null,
        );
        const [editingSectionName, setEditingSectionName] = useState('');
        const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
        const [editingTaskName, setEditingTaskName] = useState('');
        const [optimisticTasks, setOptimisticTasks] = useState<Task[]>([]);

        // Merge real + optimistic tasks for rendering
        const allTasks = useMemo(
            () => [...tasks, ...optimisticTasks],
            [tasks, optimisticTasks],
        );

        // Clear optimistic tasks once the parent refreshes with real server data
        useLayoutEffect(() => {
            setOptimisticTasks([]);
        }, [tasks]);
        const [sectionColors, setSectionColors] = useState<
            Record<string, string>
        >(() => {
            const init: Record<string, string> = {};
            for (const s of sections ?? []) {
                if (s.color) init[s.id] = s.color;
            }
            return init;
        });

        // Sync section colors when sections prop changes (e.g. after refresh)
        useLayoutEffect(() => {
            setSectionColors((prev) => {
                const next = { ...prev };
                for (const s of sections ?? []) {
                    if (!(s.id in prev) && s.color) next[s.id] = s.color;
                }
                return next;
            });
        }, [sections]);

        // Optimistic overrides for task sectionId during/after cross-section DnD
        const [localTaskSectionOverrides, setLocalTaskSectionOverrides] =
            useState<Record<string, string | null>>({});

        // Clear overrides when the tasks prop is refreshed with updated data
        useLayoutEffect(() => {
            if (Object.keys(localTaskSectionOverrides).length === 0) return;
            setLocalTaskSectionOverrides((prev) => {
                const next = { ...prev };
                let changed = false;
                for (const taskId of Object.keys(next)) {
                    const task = tasks.find((t) => t.id === taskId);
                    if (!task) {
                        delete next[taskId];
                        changed = true;
                        continue;
                    }
                    const overrideVal = next[taskId];
                    const actualVal = task.sectionId ?? null;
                    if (overrideVal === actualVal) {
                        delete next[taskId];
                        changed = true;
                    }
                }
                return changed ? next : prev;
            });
        }, [tasks]);

        const getEffectiveSectionId = (task: Task): string | null => {
            if (task.id in localTaskSectionOverrides) {
                return localTaskSectionOverrides[task.id];
            }
            return task.sectionId ?? null;
        };
        // Per-section inline task creation
        const [creatingSectionTask, setCreatingSectionTask] = useState<
            string | null
        >(null);
        const [newSectionTaskName, setNewSectionTaskName] = useState('');
        const [newTaskName, setNewTaskName] = useState('');

        const toggleSection = (sectionId: string) => {
            setCollapsedSections((prev) => ({
                ...prev,
                [sectionId]: !prev[sectionId],
            }));
        };

        const startRenamingSection = (section: Section) => {
            setEditingSectionId(section.id);
            setEditingSectionName(section.name);
        };

        const commitRenameSection = async () => {
            if (!editingSectionId || !onRenameSection) return;
            const name = editingSectionName.trim() || 'Untitled section';
            onRenameSection(editingSectionId, name);
            setEditingSectionId(null);
            setEditingSectionName('');
        };

        const commitRenameTask = async (task: Task) => {
            const name = editingTaskName.trim();
            setEditingTaskId(null);
            setEditingTaskName('');
            const previousName = task.name;
            if (!name || name === previousName) return;

            // Apply optimistic update immediately so UI reflects the change at once
            setOptimisticTaskName(task.id, name);

            try {
                const token = await getToken();
                if (!token) {
                    clearOptimisticTaskName(task.id);
                    return;
                }
                await taskApi.updateTask(token, projectId, task.id, { name });
                onTaskCreated(); // triggers parent refresh; optimistic entry cleared below
            } catch {
                toast.error('Failed to rename task');
                // Revert optimistic update on error
                clearOptimisticTaskName(task.id);
            }
        };

        const makeOptimisticTask = (
            name: string,
            sectionId?: string,
        ): Task => ({
            id: `optimistic-${Date.now()}-${Math.random()}`,
            name,
            projectId,
            sectionId,
            order: 0,
            approvalStatus: 'IN_PREPARATION',
            currentStepIndex: 0,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            project: { id: projectId },
            approvalChain: [],
            linkedFiles: [],
            customFieldValues: [],
        });

        const handleCreateSectionTask = async (
            sectionId: string,
            name: string,
        ) => {
            const trimmed = name.trim();
            setCreatingSectionTask(null);
            setNewSectionTaskName('');
            if (!trimmed) return;

            const optimistic = makeOptimisticTask(trimmed, sectionId);
            setOptimisticTasks((prev) => [...prev, optimistic]);
            setTaskOrder((prev) => [...prev, optimistic.id]);

            try {
                const token = await getToken();
                if (!token) {
                    setOptimisticTasks((prev) =>
                        prev.filter((t) => t.id !== optimistic.id),
                    );
                    setTaskOrder((prev) =>
                        prev.filter((id) => id !== optimistic.id),
                    );
                    toast.error('Authentication required');
                    return;
                }
                const response = await taskApi.createTask(token, projectId, {
                    name: trimmed,
                    customFields: {},
                    sectionId,
                });
                setOptimisticTasks((prev) =>
                    prev.filter((t) => t.id !== optimistic.id),
                );
                setTaskOrder((prev) =>
                    prev.filter((id) => id !== optimistic.id),
                );
                if (response.data) {
                    onTaskAdded(response.data);
                } else {
                    onTaskCreated();
                }
            } catch (error) {
                setOptimisticTasks((prev) =>
                    prev.filter((t) => t.id !== optimistic.id),
                );
                setTaskOrder((prev) =>
                    prev.filter((id) => id !== optimistic.id),
                );
                console.error('Failed to create task:', error);
                toast.error('Failed to create task');
            }
        };

        const handleCreateTask = async (name: string) => {
            const trimmed = name.trim();
            setIsCreatingTask(false);
            setNewTaskName('');
            if (!trimmed) return;

            const optimistic = makeOptimisticTask(trimmed);
            setOptimisticTasks((prev) => [...prev, optimistic]);
            setTaskOrder((prev) => [...prev, optimistic.id]);

            try {
                const token = await getToken();
                if (!token) {
                    setOptimisticTasks((prev) =>
                        prev.filter((t) => t.id !== optimistic.id),
                    );
                    setTaskOrder((prev) =>
                        prev.filter((id) => id !== optimistic.id),
                    );
                    toast.error('Authentication required');
                    return;
                }
                const response = await taskApi.createTask(token, projectId, {
                    name: trimmed,
                    customFields: {},
                });
                setOptimisticTasks((prev) =>
                    prev.filter((t) => t.id !== optimistic.id),
                );
                setTaskOrder((prev) =>
                    prev.filter((id) => id !== optimistic.id),
                );
                if (response.data) {
                    onTaskAdded(response.data);
                } else {
                    onTaskCreated();
                }
            } catch (error) {
                setOptimisticTasks((prev) =>
                    prev.filter((t) => t.id !== optimistic.id),
                );
                setTaskOrder((prev) =>
                    prev.filter((id) => id !== optimistic.id),
                );
                console.error('Failed to create task:', error);
                toast.error('Failed to create task');
            }
        };

        // Bulk operations
        const {
            selectedTaskIds,
            bulkDeleteDialogOpen,
            bulkMoveSectionOpen,
            bulkFieldOpen,
            bulkFieldId,
            bulkFieldValue,
            toggleTask: toggleTaskSelection,
            deselectAll,
            openDeleteDialog,
            closeDeleteDialog,
            setBulkFieldId,
            setBulkFieldValue,
            setSelectedTaskIds,
            setBulkDeleteDialogOpen,
            setBulkMoveSectionOpen,
            setBulkFieldOpen,
        } = useBulkOperations();

        const toggleAllTasks = useCallback(
            (selected: boolean) => {
                if (selected) {
                    setSelectedTaskIds(new Set(tasks.map((t) => t.id)));
                } else {
                    setSelectedTaskIds(new Set());
                }
            },
            [tasks, setSelectedTaskIds],
        );

        const handleBulkDelete = () => {
            if (selectedTaskIds.size === 0) return;
            openDeleteDialog();
        };

        const confirmBulkDelete = async () => {
            const idsToDelete = Array.from(selectedTaskIds);
            closeDeleteDialog();
            deselectAll();
            onTasksRemoved?.(idsToDelete);
            try {
                const token = await getToken();
                if (!token) {
                    onTaskCreated();
                    return;
                }
                await Promise.all(
                    idsToDelete.map((id) =>
                        taskApi.deleteTask(token, projectId, id),
                    ),
                );
                toast.success(
                    `Deleted ${idsToDelete.length} task${idsToDelete.length !== 1 ? 's' : ''}`,
                );
            } catch (error) {
                console.error('Failed to bulk delete:', error);
                onTaskCreated();
                toast.error('Failed to delete some tasks');
            }
        };

        const handleBulkMoveSection = async (sectionId: string | null) => {
            const ids = Array.from(selectedTaskIds);
            setBulkMoveSectionOpen(false);
            deselectAll();
            try {
                const token = await getToken();
                if (!token) return;
                const results = await Promise.allSettled(
                    ids.map((id) =>
                        taskApi.updateTask(token, projectId, id, { sectionId }),
                    ),
                );
                const failed = results.filter(
                    (r) => r.status === 'rejected',
                ).length;
                if (failed > 0) {
                    toast.warning(
                        `${ids.length - failed} of ${ids.length} tasks moved`,
                    );
                } else {
                    toast.success(
                        `Moved ${ids.length} task${ids.length !== 1 ? 's' : ''}`,
                    );
                }
                onTaskCreated();
            } catch {
                toast.error('Failed to move tasks');
            }
        };

        const handleBulkSetField = async () => {
            if (!bulkFieldId || !bulkFieldValue) return;
            const ids = Array.from(selectedTaskIds);
            setBulkFieldOpen(false);
            setBulkFieldId(null);
            setBulkFieldValue('');
            deselectAll();
            try {
                const token = await getToken();
                if (!token) return;
                const results = await Promise.allSettled(
                    ids.map((id) =>
                        taskApi.updateTask(token, projectId, id, {
                            customFields: { [bulkFieldId]: bulkFieldValue },
                        }),
                    ),
                );
                const failed = results.filter(
                    (r) => r.status === 'rejected',
                ).length;
                if (failed > 0) {
                    toast.warning(
                        `${ids.length - failed} of ${ids.length} tasks updated`,
                    );
                } else {
                    toast.success(
                        `Updated ${ids.length} task${ids.length !== 1 ? 's' : ''}`,
                    );
                }
                onTaskCreated();
            } catch {
                toast.error('Failed to update tasks');
            }
        };

        // Expose method to start creating task from parent
        useImperativeHandle(ref, () => ({
            startCreatingTask: () => {
                setIsCreatingTask(true);
            },
        }));

        // Order fields by fieldOrder state (respects drag reorder), fallback to createdAt
        const displayedFields = useMemo(() => {
            const byId = new Map(customFields.map((f) => [f.id, f]));
            const ordered = fieldOrder
                .map((id) => byId.get(id))
                .filter((f): f is CustomField => f !== undefined);
            // Include any new fields not yet in fieldOrder
            const inOrder = new Set(fieldOrder);
            const extras = customFields
                .filter((f) => !inOrder.has(f.id))
                .sort(
                    (a, b) =>
                        new Date(a.createdAt).getTime() -
                        new Date(b.createdAt).getTime(),
                );
            const all = [...ordered, ...extras];
            return hiddenColumns && hiddenColumns.size > 0
                ? all.filter((f) => !hiddenColumns.has(f.id))
                : all;
        }, [customFields, fieldOrder, hiddenColumns]);

        // Task action handlers for the row menu
        const handleSubmitTask = async (task: Task) => {
            const prevStatus = task.approvalStatus;
            setOptimisticApprovalStatusValue(task.id, 'IN_REVIEW');
            try {
                const token = await getToken();
                if (!token) {
                    clearOptimisticApprovalStatusValue(task.id);
                    return;
                }
                await approvalApi.submitTask(token, projectId, task.id);
                toast.success('Task submitted for review');
                onTaskCreated();
            } catch {
                setOptimisticApprovalStatusValue(task.id, prevStatus);
                toast.error('Failed to submit task');
            }
        };

        const handleRejectTask = async (task: Task) => {
            const prevStatus = task.approvalStatus;
            setOptimisticApprovalStatusValue(task.id, 'IN_PREPARATION');
            try {
                const token = await getToken();
                if (!token) {
                    clearOptimisticApprovalStatusValue(task.id);
                    return;
                }
                await approvalApi.rejectTask(token, projectId, task.id);
                toast.success('Task rejected');
                onTaskCreated();
            } catch {
                setOptimisticApprovalStatusValue(task.id, prevStatus);
                toast.error('Failed to reject task');
            }
        };

        const handleReopenTask = async (task: Task) => {
            const prevStatus = task.approvalStatus;
            setOptimisticApprovalStatusValue(task.id, 'IN_PREPARATION');
            try {
                const token = await getToken();
                if (!token) {
                    clearOptimisticApprovalStatusValue(task.id);
                    return;
                }
                await approvalApi.reopenTask(token, projectId, task.id);
                toast.success('Task reopened');
                onTaskCreated();
            } catch {
                setOptimisticApprovalStatusValue(task.id, prevStatus);
                toast.error('Failed to reopen task');
            }
        };

        const handleShareTaskLink = (task: Task) => {
            const url = `${window.location.origin}${window.location.pathname}?task=${task.slug ?? task.id}`;
            navigator.clipboard.writeText(url).then(() => {
                toast.success('Link copied to clipboard');
            });
        };

        const handleUpdateCustomField = async (
            task: Task,
            fieldId: string,
            value: string,
        ) => {
            const optimisticKey = `${task.id}:${fieldId}`;

            // Check against current value (including any pending optimistic update)
            const currentValue =
                optimisticUpdates[optimisticKey] ??
                task.customFieldValues?.find((v) => v.customFieldId === fieldId)
                    ?.value;
            if (currentValue === value) return;

            // Apply optimistic update immediately
            setOptimisticFieldValue(task.id, fieldId, value);

            try {
                const token = await getToken();
                if (!token) {
                    // Revert optimistic update on auth failure
                    clearOptimisticFieldValue(task.id, fieldId);
                    return;
                }

                await taskApi.updateTask(token, projectId, task.id, {
                    customFields: { [fieldId]: value },
                });

                // DON'T clear the optimistic update here - let it persist until the refresh completes
                // The cleanup effect will clear it once the new data arrives

                // Refresh list to get the authoritative data from server
                onTaskCreated();
            } catch (error) {
                console.error('Failed to update field:', error);
                toast.error('Failed to update field');

                // Revert optimistic update on error
                clearOptimisticFieldValue(task.id, fieldId);
            }
        };

        const getCustomFieldValue = (task: Task, field: CustomField) => {
            // Check for optimistic update first
            const optimisticKey = `${task.id}:${field.id}`;
            if (optimisticKey in optimisticUpdates) {
                return optimisticUpdates[optimisticKey];
            }

            // Fall back to actual task data
            const val = task.customFieldValues?.find(
                (v) => v.customFieldId === field.id,
            )?.value;
            if (!val) return null;
            return val;
        };

        const handleFieldTypeSelect = (type: DataType) => {
            fieldDispatch({ type: 'SET_FIELD_TYPE', payload: type });
            fieldDispatch({ type: 'SET_ALLOW_MULTIPLE', payload: false });
            if (type === 'USER') {
                fieldDispatch({
                    type: 'SET_SHOW_ROLE_SELECTION',
                    payload: true,
                });
                fieldDispatch({ type: 'SET_ROLE_NAME', payload: '' });
            } else {
                fieldDispatch({
                    type: 'SET_SHOW_ROLE_SELECTION',
                    payload: false,
                });
                fieldDispatch({ type: 'SET_ROLE_NAME', payload: '' });
                // Auto-create if field name is already filled
                if (fieldName.trim()) {
                    handleCreateFieldWithType(type);
                }
            }
        };

        const handleCreateFieldWithType = async (typeOverride?: DataType) => {
            const type = typeOverride ?? fieldType;
            if (type === 'USER') {
                if (!roleName.trim()) {
                    toast.error('Please enter a label for the Person field');
                    return;
                }
            } else if (!fieldName.trim()) {
                return;
            }

            try {
                fieldDispatch({ type: 'SET_IS_SUBMITTING', payload: true });
                const token = await getToken();
                if (!token) {
                    toast.error('Authentication required');
                    return;
                }

                const customOptions =
                    type === 'USER' && roleName.trim()
                        ? [roleName.trim()]
                        : undefined;
                const statusOptions =
                    type === 'CUSTOM'
                        ? ['ToDo', 'In Progress', 'Done']
                        : undefined;

                const createdField = await customFieldApi.createCustomField(
                    token,
                    projectId,
                    {
                        name:
                            type === 'USER'
                                ? roleName.trim()
                                : fieldName.trim(),
                        dataType: type,
                        customOptions: customOptions || statusOptions,
                        order: customFields.length,
                        multiple:
                            MULTIPLE_SUPPORTED_TYPES.includes(type) &&
                            selectedApprovalRole === 'NONE'
                                ? allowMultiple
                                : false,
                    },
                );

                // Auto-add to approval workflow at the correct fixed slot
                if (
                    type === 'USER' &&
                    selectedApprovalRole !== 'NONE' &&
                    createdField.data?.id
                ) {
                    try {
                        const slotIndex =
                            selectedApprovalRole === 'PREPARER'
                                ? 0
                                : selectedApprovalRole === 'REVIEWER_1'
                                  ? 1
                                  : 2;

                        // Fetch existing workflow
                        const existingRes = await approvalApi.getWorkflow(
                            token,
                            projectId,
                        );
                        const existing = (existingRes.data ?? []).sort(
                            (a, b) => a.order - b.order,
                        );

                        // Build the 3 fixed slots from existing workflow
                        const fixedSlots = ['', '', ''];
                        const extras: {
                            type: 'PREPARER' | 'REVIEWER';
                            customFieldId: string;
                        }[] = [];
                        existing.forEach((ws, i) => {
                            if (i < 3) {
                                fixedSlots[i] = ws.customFieldId;
                            } else {
                                extras.push({
                                    type: ws.type,
                                    customFieldId: ws.customFieldId,
                                });
                            }
                        });

                        // Place new field in the correct slot
                        fixedSlots[slotIndex] = createdField.data.id;

                        // Rebuild and save
                        const FIXED_LEVEL_TYPES: ('PREPARER' | 'REVIEWER')[] = [
                            'PREPARER',
                            'REVIEWER',
                            'REVIEWER',
                        ];
                        const stepsToSave: {
                            type: 'PREPARER' | 'REVIEWER';
                            customFieldId: string;
                            order: number;
                        }[] = [];
                        let order = 0;
                        fixedSlots.forEach((fieldId, i) => {
                            if (fieldId) {
                                stepsToSave.push({
                                    type: FIXED_LEVEL_TYPES[i],
                                    customFieldId: fieldId,
                                    order: order++,
                                });
                            }
                        });
                        extras.forEach((s) => {
                            stepsToSave.push({
                                type: s.type,
                                customFieldId: s.customFieldId,
                                order: order++,
                            });
                        });

                        await approvalApi.setWorkflow(
                            token,
                            projectId,
                            stepsToSave,
                        );
                    } catch (err) {
                        console.error(
                            'Failed to auto-add field to approval workflow',
                            err,
                        );
                        // Non-blocking: field was created, just workflow auto-add failed
                    }
                }

                toast.success('Custom field created successfully');
                fieldDispatch({ type: 'CANCEL_FIELD_CREATION' });
                onCustomFieldCreated();
            } catch (error) {
                console.error('Failed to create custom field:', error);
                toast.error('Failed to create custom field');
            } finally {
                fieldDispatch({ type: 'SET_IS_SUBMITTING', payload: false });
            }
        };

        const handleCancelFieldCreation = () => {
            fieldDispatch({ type: 'CANCEL_FIELD_CREATION' });
        };

        const handleDeleteField = async () => {
            if (!fieldToDelete) return;
            const { id: fieldId, name: deletedFieldName } = fieldToDelete;
            setFieldOrder((prev) => prev.filter((id) => id !== fieldId));
            fieldDispatch({ type: 'SET_FIELD_TO_DELETE', payload: null });
            try {
                const token = await getToken();
                if (!token) {
                    onCustomFieldCreated();
                    return;
                }
                await customFieldApi.deleteCustomField(
                    token,
                    projectId,
                    fieldId,
                );
                toast.success(`"${deletedFieldName}" field deleted`);
                onCustomFieldCreated();
            } catch (error) {
                console.error('Failed to delete custom field:', error);
                onCustomFieldCreated();
                toast.error('Failed to delete field');
            } finally {
                fieldDispatch({
                    type: 'SET_IS_DELETING_FIELD',
                    payload: false,
                });
            }
        };

        const handleUpdateFieldName = async (
            fieldId: string,
            newName: string,
        ) => {
            const trimmedName = newName.trim();
            if (!trimmedName) {
                toast.error('Field name cannot be empty');
                return;
            }

            const field = customFields.find((f) => f.id === fieldId);
            if (!field || field.name === trimmedName) {
                return;
            }

            setOptimisticFieldName(fieldId, trimmedName);

            try {
                const token = await getToken();
                if (!token) {
                    clearOptimisticFieldName(fieldId);
                    return;
                }

                await customFieldApi.updateCustomField(
                    token,
                    projectId,
                    fieldId,
                    { name: trimmedName },
                );

                toast.success('Field name updated');
                onCustomFieldCreated(); // Refresh fields (will clear overrides via useLayoutEffect)
            } catch (error) {
                console.error('Failed to update field name:', error);
                clearOptimisticFieldName(fieldId);
                toast.error('Failed to update field name');
            }
        };

        const parseMultiValue = (value: string | null): string[] => {
            if (!value) return [];
            try {
                const parsed = JSON.parse(value);
                return Array.isArray(parsed) ? parsed : [value];
            } catch {
                return value ? [value] : [];
            }
        };

        const renderCustomFieldCell = (task: Task, field: CustomField) => {
            const value = getCustomFieldValue(task, field);
            const effectiveStatus =
                optimisticApprovalStatus[task.id] ?? task.approvalStatus;
            const taskIsLocked =
                readOnly ||
                effectiveStatus === 'IN_REVIEW' ||
                effectiveStatus === 'COMPLETED';

            if (field.dataType === 'CUSTOM') {
                if (field.multiple) {
                    const selected = parseMultiValue(value);
                    return (
                        <MultiSelect
                            options={(field.customOptions || []).map((opt) => ({
                                value: opt,
                                label: opt,
                            }))}
                            selected={selected}
                            onChange={(vals) =>
                                handleUpdateCustomField(
                                    task,
                                    field.id,
                                    JSON.stringify(vals),
                                )
                            }
                            placeholder="-"
                            className="h-7 border-none shadow-none bg-transparent hover:bg-muted/50 text-xs"
                            disabled={taskIsLocked}
                        />
                    );
                }
                // Status pill (single CUSTOM field)
                return (
                    <StatusPill
                        value={value as string | null}
                        options={field.customOptions || []}
                        onChange={(val) =>
                            handleUpdateCustomField(task, field.id, val)
                        }
                        readOnly={taskIsLocked}
                    />
                );
            }

            if (field.dataType === 'USER') {
                if (field.multiple) {
                    const selected = parseMultiValue(value);
                    return (
                        <MultiSelect
                            options={uniqueMembers.map((m) => ({
                                value: m.id,
                                label: m.firstName
                                    ? `${m.firstName} ${m.lastName || ''}`
                                    : m.email,
                            }))}
                            selected={selected}
                            onChange={(vals) =>
                                handleUpdateCustomField(
                                    task,
                                    field.id,
                                    JSON.stringify(vals),
                                )
                            }
                            placeholder="-"
                            className="h-7 border-none shadow-none bg-transparent hover:bg-muted/50 text-xs"
                            disabled={taskIsLocked}
                        />
                    );
                }
                // User dropdown (single)
                const selectedMember = uniqueMembers.find(
                    (m) => m.id === value,
                );

                return (
                    <Select
                        value={value || ''}
                        onValueChange={(val) =>
                            handleUpdateCustomField(task, field.id, val)
                        }
                        disabled={taskIsLocked}
                    >
                        <SelectTrigger className="h-7 w-full border-none shadow-none bg-transparent hover:bg-muted/50 p-0 px-2 focus:ring-0 cursor-pointer">
                            <SelectValue placeholder="-">
                                {value ? (
                                    selectedMember ? (
                                        <div className="flex items-center gap-2 overflow-hidden">
                                            <Avatar className="h-4 w-4">
                                                <AvatarFallback className="text-[10px]">
                                                    {(
                                                        selectedMember
                                                            .firstName?.[0] ||
                                                        selectedMember.email[0]
                                                    ).toUpperCase()}
                                                </AvatarFallback>
                                            </Avatar>
                                            <span className="truncate text-xs">
                                                {selectedMember.firstName
                                                    ? `${selectedMember.firstName} ${selectedMember.lastName || ''}`
                                                    : selectedMember.email}
                                            </span>
                                        </div>
                                    ) : (
                                        <span className="text-xs text-muted-foreground">
                                            Unknown ({value.slice(0, 8)}...)
                                        </span>
                                    )
                                ) : null}
                            </SelectValue>
                        </SelectTrigger>

                        <SelectContent>
                            {uniqueMembers.length > 0 ? (
                                uniqueMembers.map((member) => (
                                    <SelectItem
                                        key={member.id}
                                        value={member.id}
                                    >
                                        <div className="flex items-center gap-2">
                                            <Avatar className="h-4 w-4">
                                                <AvatarFallback className="text-[10px]">
                                                    {(
                                                        member.firstName?.[0] ||
                                                        member.email[0]
                                                    ).toUpperCase()}
                                                </AvatarFallback>
                                            </Avatar>
                                            <span>
                                                {member.firstName
                                                    ? `${member.firstName} ${member.lastName || ''}`
                                                    : member.email}
                                            </span>
                                        </div>
                                    </SelectItem>
                                ))
                            ) : (
                                <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                                    No members available
                                </div>
                            )}
                        </SelectContent>
                    </Select>
                );
            }

            if (field.dataType === 'TASK') {
                if (field.multiple) {
                    const selected = parseMultiValue(value);
                    return (
                        <MultiSelect
                            options={tasks.map((t) => ({
                                value: t.id,
                                label: t.name,
                            }))}
                            selected={selected}
                            onChange={(vals) =>
                                handleUpdateCustomField(
                                    task,
                                    field.id,
                                    JSON.stringify(vals),
                                )
                            }
                            placeholder="-"
                            className="h-7 border-none shadow-none bg-transparent hover:bg-muted/50 text-xs"
                            disabled={taskIsLocked}
                        />
                    );
                }
                // Task dropdown (single)
                const selectedTask = tasks.find((t) => t.id === value);

                return (
                    <Select
                        value={value || ''}
                        onValueChange={(val) =>
                            handleUpdateCustomField(task, field.id, val)
                        }
                        disabled={taskIsLocked}
                    >
                        <SelectTrigger className="h-7 w-full border-none shadow-none bg-transparent hover:bg-muted/50 p-0 px-2 focus:ring-0 cursor-pointer">
                            <SelectValue placeholder="-">
                                {value ? (
                                    selectedTask ? (
                                        <div className="flex items-center gap-2 overflow-hidden">
                                            <CheckSquare className="h-3.5 w-3.5 text-muted-foreground" />
                                            <span className="truncate text-xs">
                                                {selectedTask.name}
                                            </span>
                                        </div>
                                    ) : (
                                        <span className="text-xs text-muted-foreground">
                                            Unknown task ({value.slice(0, 8)}
                                            ...)
                                        </span>
                                    )
                                ) : null}
                            </SelectValue>
                        </SelectTrigger>

                        <SelectContent>
                            {tasks.length > 0 ? (
                                tasks.map((t) => (
                                    <SelectItem key={t.id} value={t.id}>
                                        <div className="flex items-center gap-2">
                                            <CheckSquare className="h-3.5 w-3.5 text-muted-foreground" />
                                            <span className="truncate max-w-50">
                                                {t.name}
                                            </span>
                                        </div>
                                    </SelectItem>
                                ))
                            ) : (
                                <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                                    No tasks available
                                </div>
                            )}
                        </SelectContent>
                    </Select>
                );
            }

            if (field.dataType === 'DOCUMENT') {
                if (field.multiple) {
                    const selected = parseMultiValue(value);
                    return (
                        <MultiSelect
                            options={documents.map((d) => ({
                                value: d.id,
                                label: d.originalName || d.filename,
                            }))}
                            selected={selected}
                            onChange={(vals) =>
                                handleUpdateCustomField(
                                    task,
                                    field.id,
                                    JSON.stringify(vals),
                                )
                            }
                            placeholder="-"
                            className="h-7 border-none shadow-none bg-transparent hover:bg-muted/50 text-xs"
                            disabled={taskIsLocked}
                        />
                    );
                }
                // Document dropdown (single)
                const selectedDoc = documents.find((d) => d.id === value);

                return (
                    <Select
                        value={value || ''}
                        onValueChange={(val) =>
                            handleUpdateCustomField(task, field.id, val)
                        }
                        disabled={taskIsLocked}
                    >
                        <SelectTrigger className="h-7 w-full border-none shadow-none bg-transparent hover:bg-muted/50 p-0 px-2 focus:ring-0 cursor-pointer">
                            <SelectValue placeholder="-">
                                {value ? (
                                    selectedDoc ? (
                                        <div className="flex items-center gap-2 overflow-hidden">
                                            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                                            <span className="truncate text-xs">
                                                {selectedDoc.originalName ||
                                                    selectedDoc.filename}
                                            </span>
                                        </div>
                                    ) : (
                                        <span className="text-xs text-muted-foreground">
                                            Unknown document (
                                            {value.slice(0, 8)}...)
                                        </span>
                                    )
                                ) : null}
                            </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                            {documents.length > 0 ? (
                                documents.map((doc) => (
                                    <SelectItem key={doc.id} value={doc.id}>
                                        <div className="flex items-center gap-2">
                                            <FileText className="h-3.5 w-3.5 text-muted-foreground" />
                                            <span className="truncate max-w-50">
                                                {doc.originalName ||
                                                    doc.filename}
                                            </span>
                                        </div>
                                    </SelectItem>
                                ))
                            ) : (
                                <div className="px-2 py-6 text-center text-sm text-muted-foreground">
                                    No documents available
                                </div>
                            )}
                        </SelectContent>
                    </Select>
                );
            }

            // Date field — opens a calendar picker
            if (field.dataType === 'DATE') {
                const dateObj = value ? parseDateOnly(value) : undefined;
                const formatted = dateObj
                    ? dateObj.toLocaleDateString('en-US', {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                      })
                    : null;
                if (taskIsLocked) {
                    return (
                        <div className="h-7 w-full px-2 text-left text-sm text-muted-foreground flex items-center gap-1.5">
                            {formatted ? (
                                <>
                                    <Calendar className="h-3 w-3 shrink-0" />
                                    <span className="truncate">
                                        {formatted}
                                    </span>
                                </>
                            ) : (
                                <span className="text-muted-foreground/40">
                                    —
                                </span>
                            )}
                        </div>
                    );
                }
                return (
                    <Popover>
                        <PopoverTrigger asChild>
                            <button className="h-7 w-full px-2 text-left text-sm text-muted-foreground hover:bg-muted/50 rounded transition-colors flex items-center gap-1.5 focus:outline-none">
                                {formatted ? (
                                    <>
                                        <Calendar className="h-3 w-3 shrink-0" />
                                        <span className="truncate">
                                            {formatted}
                                        </span>
                                    </>
                                ) : (
                                    <span className="text-muted-foreground/40">
                                        —
                                    </span>
                                )}
                            </button>
                        </PopoverTrigger>
                        <PopoverContent
                            className="w-auto p-0"
                            align="start"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <CalendarComponent
                                mode="single"
                                selected={dateObj}
                                onSelect={(date) => {
                                    if (date instanceof Date) {
                                        handleUpdateCustomField(
                                            task,
                                            field.id,
                                            formatDateOnly(date),
                                        );
                                    }
                                }}
                            />
                        </PopoverContent>
                    </Popover>
                );
            }

            // Text/Number/String fallback
            return (
                <EditableContent
                    value={value || ''}
                    onSave={(val) =>
                        handleUpdateCustomField(task, field.id, val)
                    }
                    placeholder="-"
                    textStyle="text-sm text-muted-foreground truncate"
                    readOnly={taskIsLocked}
                />
            );
        };

        return (
            <div className="w-full h-full overflow-hidden flex flex-col min-w-0">
                {/* Bulk Delete Confirmation Dialog */}
                <BulkDeleteDialog
                    open={bulkDeleteDialogOpen}
                    onOpenChange={setBulkDeleteDialogOpen}
                    selectedCount={selectedTaskIds.size}
                    onConfirm={confirmBulkDelete}
                />

                {/* Delete Field Confirmation Dialog */}
                <DeleteFieldDialog
                    fieldToDelete={fieldToDelete}
                    isDeletingField={isDeletingField}
                    onOpenChange={() =>
                        fieldDispatch({
                            type: 'SET_FIELD_TO_DELETE',
                            payload: null,
                        })
                    }
                    onConfirm={handleDeleteField}
                />

                {/* Save as Template Dialog */}
                <SaveTemplateDialog
                    templateTask={templateTask}
                    templateName={templateName}
                    onOpenChange={() => {
                        fieldDispatch({ type: 'CLEAR_TEMPLATE' });
                    }}
                    onTemplateNameChange={(name) =>
                        fieldDispatch({
                            type: 'SET_TEMPLATE_NAME',
                            payload: name,
                        })
                    }
                    onSave={() => {
                        if (!templateName.trim()) return;
                        saveTemplateFromTask(
                            templateName.trim(),
                            undefined,
                            templateTask?.customFieldValues ?? [],
                        );
                        toast.success(
                            `Template "${templateName.trim()}" saved`,
                        );
                        fieldDispatch({ type: 'CLEAR_TEMPLATE' });
                    }}
                    onCancel={() => {
                        fieldDispatch({ type: 'CLEAR_TEMPLATE' });
                    }}
                />

                <div
                    ref={scrollContainerRef}
                    className="flex-1 overflow-auto relative scroll-smooth"
                >
                    <div className="min-w-max h-full">
                        {/* Table Header - Sticky Top */}
                        <div className="sticky top-0 z-30 flex border-b border-[#e4e4e7] bg-white">
                            {/* Bulk Action Bar Overlay */}
                            <BulkActionsBar
                                selectedCount={selectedTaskIds.size}
                                sections={sections}
                                displayedFields={displayedFields}
                                bulkMoveSectionOpen={bulkMoveSectionOpen}
                                setBulkMoveSectionOpen={setBulkMoveSectionOpen}
                                bulkFieldOpen={bulkFieldOpen}
                                setBulkFieldOpen={setBulkFieldOpen}
                                bulkFieldId={bulkFieldId}
                                setBulkFieldId={setBulkFieldId}
                                bulkFieldValue={bulkFieldValue}
                                setBulkFieldValue={setBulkFieldValue}
                                onDeselectAll={deselectAll}
                                onBulkDelete={handleBulkDelete}
                                onBulkMoveSection={handleBulkMoveSection}
                                onBulkSetField={handleBulkSetField}
                                onToggleAllTasks={toggleAllTasks}
                            />
                            {/* Task Name Column Header - Sticky Left & Top */}
                            <div
                                className="sticky left-0 z-40 shrink-0 px-3 py-1 border-r border-[#e4e4e7] bg-white flex items-center justify-between shadow-[1px_0_0_0_#e4e4e7] group relative"
                                style={{ width: nameColWidth }}
                            >
                                <div className="flex items-center gap-3">
                                    <div
                                        className="flex items-center"
                                        onClick={(e) => e.stopPropagation()}
                                    >
                                        <Checkbox
                                            checked={
                                                tasks.length > 0 &&
                                                selectedTaskIds.size ===
                                                    tasks.length
                                            }
                                            onCheckedChange={(checked) =>
                                                toggleAllTasks(!!checked)
                                            }
                                            aria-label="Select all"
                                            className="translate-y-[1px]"
                                        />
                                    </div>
                                    <span className="text-[11px] font-semibold tracking-wide text-[#a1a1aa] uppercase">
                                        Task
                                    </span>
                                </div>
                                <ColumnResizeHandle
                                    fieldId="__name__"
                                    currentWidth={nameColWidth}
                                    onResize={(_, w) => setNameColWidth(w)}
                                    onResizeEnd={(_, w) =>
                                        setNameColWidth(
                                            Math.max(150, Math.min(600, w)),
                                        )
                                    }
                                />
                            </div>

                            {/* System Status Column Header */}
                            <div
                                className="shrink-0 px-3 py-1 border-r border-[#e4e4e7] bg-white flex items-center gap-1.5"
                                style={{ width: STATUS_COL_WIDTH }}
                            >
                                <span className="text-[11px] font-semibold tracking-wide text-[#a1a1aa] uppercase">
                                    Status
                                </span>
                            </div>

                            {/* Custom Field Columns Headers */}
                            <DndContext
                                sensors={dndSensors}
                                collisionDetection={closestCenter}
                                onDragEnd={handleColumnDragEnd}
                            >
                                <SortableContext
                                    items={fieldOrder}
                                    strategy={horizontalListSortingStrategy}
                                >
                                    {displayedFields.map((field) => {
                                        // Get the appropriate icon for this field type
                                        const getFieldIcon = () => {
                                            switch (field.dataType) {
                                                case 'DATE':
                                                    return Calendar;
                                                case 'NUMBER':
                                                    return Hash;
                                                case 'USER':
                                                    return UserIcon;
                                                case 'TASK':
                                                    return CheckSquare;
                                                case 'DOCUMENT':
                                                    return FileText;
                                                case 'STRING':
                                                    return Type;
                                                case 'CUSTOM':
                                                    return CheckCircle2;
                                                default:
                                                    return Type;
                                            }
                                        };

                                        return (
                                            <SortableColumn
                                                key={field.id}
                                                id={field.id}
                                                className="shrink-0"
                                                style={{
                                                    width:
                                                        columnWidths[
                                                            field.id
                                                        ] ?? 150,
                                                }}
                                            >
                                                {(dragHandleProps) => (
                                                    <div className="px-2 py-1 border-r border-[#e4e4e7] flex items-center gap-1.5 bg-white group relative h-full">
                                                        {/* Column drag handle */}
                                                        <div
                                                            {...dragHandleProps}
                                                            className="opacity-0 group-hover:opacity-40 hover:!opacity-100 cursor-grab shrink-0 touch-none"
                                                            onClick={(e) =>
                                                                e.stopPropagation()
                                                            }
                                                        >
                                                            <GripVertical className="h-3.5 w-3.5 text-muted-foreground" />
                                                        </div>
                                                        <div className="flex flex-col min-w-0 flex-1 overflow-visible">
                                                            <div className="min-w-0 overflow-visible">
                                                                <EditableHeader
                                                                    initialValue={
                                                                        localFieldNameOverrides[
                                                                            field
                                                                                .id
                                                                        ] ??
                                                                        field.name
                                                                    }
                                                                    icon={getFieldIcon()}
                                                                    readOnly={
                                                                        readOnly
                                                                    }
                                                                    onSave={(
                                                                        newName,
                                                                    ) =>
                                                                        handleUpdateFieldName(
                                                                            field.id,
                                                                            newName,
                                                                        )
                                                                    }
                                                                    placeholder="Field name..."
                                                                />
                                                            </div>
                                                        </div>

                                                        {/* Column actions dropdown */}
                                                        {!readOnly && (
                                                            <DropdownMenu>
                                                                <DropdownMenuTrigger
                                                                    asChild
                                                                >
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="icon"
                                                                        className="h-5 w-5 shrink-0 opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100 transition-opacity hover:bg-[#f5f5f3] rounded"
                                                                        onClick={(
                                                                            e,
                                                                        ) =>
                                                                            e.stopPropagation()
                                                                        }
                                                                    >
                                                                        <MoreVertical className="h-3 w-3" />
                                                                    </Button>
                                                                </DropdownMenuTrigger>
                                                                <DropdownMenuContent
                                                                    align="end"
                                                                    className="w-40"
                                                                >
                                                                    <DropdownMenuItem
                                                                        className="text-destructive focus:text-destructive focus:bg-destructive/10"
                                                                        onSelect={() =>
                                                                            fieldDispatch(
                                                                                {
                                                                                    type: 'SET_FIELD_TO_DELETE',
                                                                                    payload:
                                                                                        field,
                                                                                },
                                                                            )
                                                                        }
                                                                    >
                                                                        <Trash2 className="h-3.5 w-3.5 mr-2" />
                                                                        Delete
                                                                        field
                                                                    </DropdownMenuItem>
                                                                </DropdownMenuContent>
                                                            </DropdownMenu>
                                                        )}
                                                        <ColumnResizeHandle
                                                            fieldId={field.id}
                                                            currentWidth={
                                                                columnWidths[
                                                                    field.id
                                                                ] ?? 150
                                                            }
                                                            onResize={
                                                                handleColumnResize
                                                            }
                                                            onResizeEnd={
                                                                handleColumnResizeEnd
                                                            }
                                                        />
                                                    </div>
                                                )}
                                            </SortableColumn>
                                        );
                                    })}
                                </SortableContext>
                            </DndContext>

                            {/* Add Column Button */}
                            {!readOnly && (
                                <FieldCreationPopover
                                    isCreatingField={isCreatingField}
                                    fieldName={fieldName}
                                    fieldType={fieldType}
                                    showRoleSelection={showRoleSelection}
                                    roleName={roleName}
                                    selectedApprovalRole={selectedApprovalRole}
                                    isSubmitting={isSubmitting}
                                    onOpenChange={(open) =>
                                        fieldDispatch({
                                            type: 'SET_IS_CREATING_FIELD',
                                            payload: open,
                                        })
                                    }
                                    onFieldNameChange={(name) =>
                                        fieldDispatch({
                                            type: 'SET_FIELD_NAME',
                                            payload: name,
                                        })
                                    }
                                    onFieldTypeSelect={handleFieldTypeSelect}
                                    onCreateField={handleCreateFieldWithType}
                                    onCancel={handleCancelFieldCreation}
                                    onRoleNameChange={(name) =>
                                        fieldDispatch({
                                            type: 'SET_ROLE_NAME',
                                            payload: name,
                                        })
                                    }
                                    onApprovalRoleSelect={(role) =>
                                        fieldDispatch({
                                            type: 'SET_SELECTED_APPROVAL_ROLE',
                                            payload: role as
                                                | 'NONE'
                                                | 'PREPARER'
                                                | 'REVIEWER_1'
                                                | 'REVIEWER_2',
                                        })
                                    }
                                />
                            )}
                        </div>

                        {/* Table Body */}
                        <div className="min-w-max pb-16">
                            {groupByField
                                ? // Render Grouped Tasks
                                  (() => {
                                      // Group tasks
                                      const groups: Record<string, Task[]> = {};
                                      allTasks.forEach((task) => {
                                          let key = 'Unassigned';
                                          if (groupByField === 'status') {
                                              key =
                                                  task.approvalStatus ||
                                                  'Unassigned';
                                          } else {
                                              const field = customFields.find(
                                                  (f) => f.id === groupByField,
                                              );
                                              if (field) {
                                                  const val =
                                                      task.customFieldValues?.find(
                                                          (v) =>
                                                              v.customFieldId ===
                                                              groupByField,
                                                      )?.value;

                                                  if (
                                                      field.dataType === 'USER'
                                                  ) {
                                                      const u =
                                                          uniqueMembers.find(
                                                              (m) =>
                                                                  m.id === val,
                                                          );
                                                      key = u
                                                          ? u.firstName
                                                              ? `${u.firstName} ${u.lastName || ''}`
                                                              : u.email
                                                          : 'Unassigned';
                                                  } else {
                                                      key = val || 'Empty';
                                                  }
                                              }
                                          }
                                          if (!groups[key]) groups[key] = [];
                                          groups[key].push(task);
                                      });

                                      // Sort groups: for status grouping, use a fixed order
                                      const STATUS_ORDER: Record<
                                          string,
                                          number
                                      > = {
                                          IN_REVIEW: 0,
                                          IN_PREPARATION: 1,
                                          COMPLETED: 2,
                                      };
                                      const sortedEntries = Object.entries(
                                          groups,
                                      ).sort(([a], [b]) => {
                                          if (groupByField === 'status') {
                                              return (
                                                  (STATUS_ORDER[a] ?? 99) -
                                                  (STATUS_ORDER[b] ?? 99)
                                              );
                                          }
                                          return a.localeCompare(b);
                                      });

                                      return sortedEntries.map(
                                          ([groupName, groupTasks]) => {
                                              const isCollapsed =
                                                  collapsedGroups[groupName];

                                              return (
                                                  <div key={groupName}>
                                                      {/* Group Header — Linear style */}
                                                      <div
                                                          className="border-b border-[#e4e4e7]"
                                                          style={{
                                                              minWidth: '100%',
                                                          }}
                                                      >
                                                          <div className="sticky left-0 flex items-center gap-2.5 px-4 py-2.5 w-max">
                                                              <button
                                                                  onClick={() =>
                                                                      toggleGroup(
                                                                          groupName,
                                                                      )
                                                                  }
                                                                  className="p-0.5 hover:bg-[#f4f4f5] rounded cursor-pointer text-[#a1a1aa]"
                                                              >
                                                                  {isCollapsed ? (
                                                                      <ChevronRight className="h-3.5 w-3.5" />
                                                                  ) : (
                                                                      <ChevronDown className="h-3.5 w-3.5" />
                                                                  )}
                                                              </button>
                                                              {groupByField ===
                                                                  'status' && (
                                                                  <StatusIcon
                                                                      status={
                                                                          groupName as ApprovalStatus
                                                                      }
                                                                      size={16}
                                                                  />
                                                              )}
                                                              <span className="text-[13px] font-semibold text-[#1a1a2e] truncate">
                                                                  {groupByField ===
                                                                  'status'
                                                                      ? getStatusLabel(
                                                                            groupName as ApprovalStatus,
                                                                        )
                                                                      : groupName}
                                                              </span>
                                                              <span className="text-[12px] text-[#a1a1aa] font-medium tabular-nums">
                                                                  {
                                                                      groupTasks.length
                                                                  }
                                                              </span>
                                                              {!readOnly && (
                                                                  <button
                                                                      onClick={() => {
                                                                          setIsCreatingTask(
                                                                              true,
                                                                          );
                                                                      }}
                                                                      className="p-0.5 hover:bg-[#f4f4f5] rounded cursor-pointer text-[#a1a1aa] hover:text-[#1a1a2e] transition-colors opacity-0 group-hover:opacity-100 ml-1"
                                                                  >
                                                                      <Plus className="h-3.5 w-3.5" />
                                                                  </button>
                                                              )}
                                                          </div>
                                                      </div>

                                                      {/* Tasks in Group */}
                                                      {!isCollapsed &&
                                                          groupTasks.map(
                                                              (task) => (
                                                                  <div
                                                                      key={
                                                                          task.id
                                                                      }
                                                                      className="flex border-b border-[#f0f0f2] hover:bg-[#f8f9fa] transition-colors group min-w-max relative"
                                                                  >
                                                                      {/* Same Task Row Content as below, duplicate logic or extract component? 
                                                        For minimal edits, I will inline or use the existing mapping if possible but structure text differs. 
                                                        Let's just duplicate the row markup for now to access closures.
                                                    */}
                                                                      <div
                                                                          className="sticky left-0 z-20 shrink-0 px-3 py-1 border-r border-[#f0f0f2] bg-white group-hover:bg-[#f8f9fa] transition-colors shadow-[1px_0_0_0_#f0f0f2] flex items-center gap-3"
                                                                          style={{
                                                                              width: nameColWidth,
                                                                          }}
                                                                      >
                                                                          <div
                                                                              onClick={(
                                                                                  e,
                                                                              ) =>
                                                                                  e.stopPropagation()
                                                                              }
                                                                              className="flex items-center shrink-0"
                                                                          >
                                                                              <Checkbox
                                                                                  checked={selectedTaskIds.has(
                                                                                      task.id,
                                                                                  )}
                                                                                  onCheckedChange={(
                                                                                      checked,
                                                                                  ) =>
                                                                                      toggleTaskSelection(
                                                                                          task.id,
                                                                                          !!checked,
                                                                                      )
                                                                                  }
                                                                              />
                                                                          </div>
                                                                          {editingTaskId ===
                                                                          task.id ? (
                                                                              <input
                                                                                  className="flex-1 min-w-0 text-[13px] font-medium text-[#1a1a2e] bg-transparent border-none outline-none focus:outline-none rounded px-1 -mx-1"
                                                                                  value={
                                                                                      editingTaskName
                                                                                  }
                                                                                  onChange={(
                                                                                      e,
                                                                                  ) =>
                                                                                      setEditingTaskName(
                                                                                          e
                                                                                              .target
                                                                                              .value,
                                                                                      )
                                                                                  }
                                                                                  onBlur={() =>
                                                                                      commitRenameTask(
                                                                                          task,
                                                                                      )
                                                                                  }
                                                                                  onKeyDown={(
                                                                                      e,
                                                                                  ) => {
                                                                                      if (
                                                                                          e.key ===
                                                                                          'Enter'
                                                                                      )
                                                                                          commitRenameTask(
                                                                                              task,
                                                                                          );
                                                                                      if (
                                                                                          e.key ===
                                                                                          'Escape'
                                                                                      ) {
                                                                                          setEditingTaskId(
                                                                                              null,
                                                                                          );
                                                                                          setEditingTaskName(
                                                                                              '',
                                                                                          );
                                                                                      }
                                                                                  }}
                                                                                  onClick={(
                                                                                      e,
                                                                                  ) =>
                                                                                      e.stopPropagation()
                                                                                  }
                                                                                  autoFocus
                                                                              />
                                                                          ) : (
                                                                              <button
                                                                                  className="flex-1 min-w-0 text-left cursor-text group/name"
                                                                                  onClick={(
                                                                                      e,
                                                                                  ) => {
                                                                                      e.stopPropagation();
                                                                                      const eff =
                                                                                          optimisticApprovalStatus[
                                                                                              task
                                                                                                  .id
                                                                                          ] ??
                                                                                          task.approvalStatus;
                                                                                      if (
                                                                                          !readOnly &&
                                                                                          eff !==
                                                                                              'IN_REVIEW' &&
                                                                                          eff !==
                                                                                              'COMPLETED'
                                                                                      ) {
                                                                                          setEditingTaskId(
                                                                                              task.id,
                                                                                          );
                                                                                          setEditingTaskName(
                                                                                              task.name ||
                                                                                                  '',
                                                                                          );
                                                                                      }
                                                                                  }}
                                                                              >
                                                                                  <span className="text-[13px] font-medium text-[#1a1a2e] truncate flex items-center gap-2 hover:text-[var(--accent-500)] transition-colors">
                                                                                      {formatTaskId(
                                                                                          task.taskNumber,
                                                                                      ) && (
                                                                                          <span className="text-[13px] font-mono text-[#b8b4a8] shrink-0">
                                                                                              {formatTaskId(
                                                                                                  task.taskNumber,
                                                                                              )}
                                                                                          </span>
                                                                                      )}
                                                                                      <span className="truncate">
                                                                                          {(optimisticTaskNames[
                                                                                              task
                                                                                                  .id
                                                                                          ] ??
                                                                                              task.name) || (
                                                                                              <span className="text-[#a1a1aa] italic font-normal">
                                                                                                  Untitled
                                                                                              </span>
                                                                                          )}
                                                                                      </span>
                                                                                  </span>
                                                                              </button>
                                                                          )}
                                                                          <button
                                                                              className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0 ml-1 text-[#a1a1aa] hover:text-[var(--accent-500)] cursor-pointer"
                                                                              onClick={(
                                                                                  e,
                                                                              ) => {
                                                                                  e.stopPropagation();
                                                                                  onTaskClick(
                                                                                      task,
                                                                                  );
                                                                              }}
                                                                              title="Open task detail"
                                                                          >
                                                                              <ExternalLink className="h-3 w-3" />
                                                                          </button>
                                                                      </div>

                                                                      {/* System Status Cell */}
                                                                      <div
                                                                          className="shrink-0 px-3 py-1 border-r border-[#f0f0f2] flex items-center"
                                                                          style={{
                                                                              width: STATUS_COL_WIDTH,
                                                                          }}
                                                                      >
                                                                          <StatusPill
                                                                              value={formatApprovalStatus(
                                                                                  task,
                                                                              )}
                                                                              options={[]}
                                                                              onChange={() => {}}
                                                                              readOnly
                                                                          />
                                                                      </div>

                                                                      {/* Custom Field Values */}
                                                                      {displayedFields.map(
                                                                          (
                                                                              field,
                                                                          ) => (
                                                                              <div
                                                                                  key={
                                                                                      field.id
                                                                                  }
                                                                                  style={{
                                                                                      width:
                                                                                          columnWidths[
                                                                                              field
                                                                                                  .id
                                                                                          ] ??
                                                                                          150,
                                                                                  }}
                                                                                  className="shrink-0 px-3 py-1 border-r border-[#f0f0f2] flex items-center"
                                                                              >
                                                                                  <div className="w-full">
                                                                                      {renderCustomFieldCell(
                                                                                          task,
                                                                                          field,
                                                                                      )}
                                                                                  </div>
                                                                              </div>
                                                                          ),
                                                                      )}

                                                                      {/* Actions Column */}
                                                                      <div className="w-[150px] shrink-0 px-3 py-1 flex items-center justify-end">
                                                                          <TaskRowActionsMenu
                                                                              task={
                                                                                  task
                                                                              }
                                                                              effectiveStatus={
                                                                                  optimisticApprovalStatus[
                                                                                      task
                                                                                          .id
                                                                                  ] ??
                                                                                  task.approvalStatus
                                                                              }
                                                                              currentUserId={
                                                                                  currentUser?.id
                                                                              }
                                                                              readOnly={
                                                                                  readOnly
                                                                              }
                                                                              isProjectOwner={
                                                                                  isProjectOwner
                                                                              }
                                                                              onTaskClick={
                                                                                  onTaskClick
                                                                              }
                                                                              onSubmitTask={
                                                                                  handleSubmitTask
                                                                              }
                                                                              onRejectTask={
                                                                                  handleRejectTask
                                                                              }
                                                                              onReopenTask={
                                                                                  handleReopenTask
                                                                              }
                                                                              onShareTaskLink={
                                                                                  handleShareTaskLink
                                                                              }
                                                                              triggerClassName="h-8 w-8 opacity-0 group-hover:opacity-100 transition-opacity"
                                                                          />
                                                                      </div>
                                                                  </div>
                                                              ),
                                                          )}
                                                  </div>
                                              );
                                          },
                                      );
                                  })()
                                : // Render Flat List (with sections if available)
                                  (() => {
                                      const orderedTasks = taskOrder
                                          .map((id) =>
                                              allTasks.find((t) => t.id === id),
                                          )
                                          .filter(
                                              (t): t is Task => t !== undefined,
                                          );

                                      const SECTION_COLORS = [
                                          { label: 'Default', value: '' },
                                          { label: 'Gray', value: '#f0f2f5' },
                                          { label: 'Blue', value: '#e8f0fe' },
                                          { label: 'Green', value: '#e6f4ea' },
                                          { label: 'Yellow', value: '#fef9e7' },
                                          { label: 'Orange', value: '#fef3e2' },
                                          { label: 'Red', value: '#fce8e6' },
                                          { label: 'Purple', value: '#f3e8fd' },
                                          { label: 'Pink', value: '#fde8f3' },
                                      ];

                                      const renderTaskRow = (task: Task) => (
                                          <SortableRow
                                              key={task.id}
                                              id={task.id}
                                          >
                                              {(dragHandleProps) => (
                                                  <div
                                                      className={cn(
                                                          'flex border-b border-[#f0f0f2] hover:bg-[#f8f9fa] transition-colors group min-w-max',
                                                          task.id.startsWith(
                                                              'optimistic-',
                                                          ) &&
                                                              'opacity-50 pointer-events-none',
                                                      )}
                                                  >
                                                      {/* Task Name - Sticky */}
                                                      <div
                                                          className="sticky left-0 z-20 shrink-0 px-3 py-1 border-r border-[#f0f0f2] bg-white group-hover:bg-[#f8f9fa] transition-colors shadow-[1px_0_0_0_#f0f0f2] flex items-center gap-3"
                                                          style={{
                                                              width: nameColWidth,
                                                          }}
                                                      >
                                                          {/* Drag handle */}
                                                          <div
                                                              {...dragHandleProps}
                                                              className="opacity-0 group-hover:opacity-40 hover:!opacity-100 cursor-grab shrink-0 -ml-1 touch-none"
                                                              onClick={(e) =>
                                                                  e.stopPropagation()
                                                              }
                                                          >
                                                              <GripVertical className="h-3.5 w-3.5 text-[#d4d4d8]" />
                                                          </div>
                                                          <div
                                                              onClick={(e) =>
                                                                  e.stopPropagation()
                                                              }
                                                              className="flex items-center shrink-0"
                                                          >
                                                              <Checkbox
                                                                  checked={selectedTaskIds.has(
                                                                      task.id,
                                                                  )}
                                                                  onCheckedChange={(
                                                                      checked,
                                                                  ) =>
                                                                      toggleTaskSelection(
                                                                          task.id,
                                                                          !!checked,
                                                                      )
                                                                  }
                                                              />
                                                          </div>
                                                          {/* Task name — inline editable */}
                                                          {editingTaskId ===
                                                          task.id ? (
                                                              <input
                                                                  className="flex-1 min-w-0 text-[13px] font-medium text-[#1a1a2e] bg-transparent border-none outline-none focus:outline-none rounded px-1 -mx-1"
                                                                  value={
                                                                      editingTaskName
                                                                  }
                                                                  onChange={(
                                                                      e,
                                                                  ) =>
                                                                      setEditingTaskName(
                                                                          e
                                                                              .target
                                                                              .value,
                                                                      )
                                                                  }
                                                                  onBlur={() =>
                                                                      commitRenameTask(
                                                                          task,
                                                                      )
                                                                  }
                                                                  onKeyDown={(
                                                                      e,
                                                                  ) => {
                                                                      if (
                                                                          e.key ===
                                                                          'Enter'
                                                                      )
                                                                          commitRenameTask(
                                                                              task,
                                                                          );
                                                                      if (
                                                                          e.key ===
                                                                          'Escape'
                                                                      ) {
                                                                          setEditingTaskId(
                                                                              null,
                                                                          );
                                                                          setEditingTaskName(
                                                                              '',
                                                                          );
                                                                      }
                                                                  }}
                                                                  onClick={(
                                                                      e,
                                                                  ) =>
                                                                      e.stopPropagation()
                                                                  }
                                                                  autoFocus
                                                              />
                                                          ) : (
                                                              <button
                                                                  className="flex-1 min-w-0 text-left cursor-text group/name"
                                                                  onClick={(
                                                                      e,
                                                                  ) => {
                                                                      e.stopPropagation();
                                                                      const eff =
                                                                          optimisticApprovalStatus[
                                                                              task
                                                                                  .id
                                                                          ] ??
                                                                          task.approvalStatus;
                                                                      if (
                                                                          !readOnly &&
                                                                          eff !==
                                                                              'IN_REVIEW' &&
                                                                          eff !==
                                                                              'COMPLETED'
                                                                      ) {
                                                                          setEditingTaskId(
                                                                              task.id,
                                                                          );
                                                                          setEditingTaskName(
                                                                              task.name ||
                                                                                  '',
                                                                          );
                                                                      }
                                                                  }}
                                                              >
                                                                  <span className="text-[13px] font-medium text-[#1a1a2e] truncate flex items-center gap-2 hover:text-[var(--accent-500)] transition-colors">
                                                                      {formatTaskId(
                                                                          task.taskNumber,
                                                                      ) && (
                                                                          <span className="text-[13px] font-mono text-[#b8b4a8] shrink-0">
                                                                              {formatTaskId(
                                                                                  task.taskNumber,
                                                                              )}
                                                                          </span>
                                                                      )}
                                                                      <span className="truncate">
                                                                          {(optimisticTaskNames[
                                                                              task
                                                                                  .id
                                                                          ] ??
                                                                              task.name) || (
                                                                              <span className="text-[#a1a1aa] italic font-normal">
                                                                                  Untitled
                                                                              </span>
                                                                          )}
                                                                      </span>
                                                                  </span>
                                                              </button>
                                                          )}
                                                          <button
                                                              className="opacity-0 group-hover:opacity-60 hover:!opacity-100 transition-opacity shrink-0 ml-1 text-[#a1a1aa] hover:text-[var(--accent-500)] cursor-pointer"
                                                              onClick={(e) => {
                                                                  e.stopPropagation();
                                                                  onTaskClick(
                                                                      task,
                                                                  );
                                                              }}
                                                              title="Open task detail"
                                                          >
                                                              <ExternalLink className="h-3 w-3" />
                                                          </button>
                                                      </div>

                                                      {/* System Status Cell */}
                                                      <div
                                                          className="shrink-0 px-3 py-1 border-r border-[#f0f0f2] flex items-center"
                                                          style={{
                                                              width: STATUS_COL_WIDTH,
                                                          }}
                                                      >
                                                          <StatusPill
                                                              value={formatApprovalStatus(
                                                                  task,
                                                              )}
                                                              options={[]}
                                                              onChange={() => {}}
                                                              readOnly
                                                          />
                                                      </div>

                                                      {/* Custom Field Values */}
                                                      {displayedFields.map(
                                                          (field) => (
                                                              <div
                                                                  key={field.id}
                                                                  style={{
                                                                      width:
                                                                          columnWidths[
                                                                              field
                                                                                  .id
                                                                          ] ??
                                                                          150,
                                                                  }}
                                                                  className="shrink-0 px-3 py-1 border-r border-[#f0f0f2] flex items-center"
                                                              >
                                                                  <div className="w-full">
                                                                      {renderCustomFieldCell(
                                                                          task,
                                                                          field,
                                                                      )}
                                                                  </div>
                                                              </div>
                                                          ),
                                                      )}

                                                      {/* Actions Column */}
                                                      <div className="w-[150px] shrink-0 px-3 py-1 flex items-center justify-end">
                                                          <TaskRowActionsMenu
                                                              task={task}
                                                              effectiveStatus={
                                                                  optimisticApprovalStatus[
                                                                      task.id
                                                                  ] ??
                                                                  task.approvalStatus
                                                              }
                                                              currentUserId={
                                                                  currentUser?.id
                                                              }
                                                              readOnly={
                                                                  readOnly
                                                              }
                                                              isProjectOwner={
                                                                  isProjectOwner
                                                              }
                                                              onTaskClick={
                                                                  onTaskClick
                                                              }
                                                              onSubmitTask={
                                                                  handleSubmitTask
                                                              }
                                                              onRejectTask={
                                                                  handleRejectTask
                                                              }
                                                              onReopenTask={
                                                                  handleReopenTask
                                                              }
                                                              onShareTaskLink={
                                                                  handleShareTaskLink
                                                              }
                                                              showNotify
                                                          />
                                                      </div>
                                                  </div>
                                              )}
                                          </SortableRow>
                                      );

                                      const renderAddTaskRow = (
                                          sectionId?: string,
                                      ) => (
                                          <div
                                              key={`add-task-${sectionId ?? 'root'}`}
                                              className="flex border-b border-[#f0f0f2] hover:bg-[#f8f9fa] transition-colors group min-w-max cursor-pointer"
                                              onClick={() => {
                                                  if (sectionId) {
                                                      setCreatingSectionTask(
                                                          sectionId,
                                                      );
                                                      setNewSectionTaskName('');
                                                  } else {
                                                      setIsCreatingTask(true);
                                                  }
                                              }}
                                          >
                                              <div
                                                  className="sticky left-0 z-20 shrink-0 px-3 py-1 border-r border-[#f0f0f2] bg-white group-hover:bg-[#f8f9fa] transition-colors shadow-[1px_0_0_0_#f0f0f2] flex items-center gap-2 text-[13px] text-[#a1a1aa] group-hover:text-[var(--accent-500)]"
                                                  style={{
                                                      width: nameColWidth,
                                                  }}
                                              >
                                                  <Plus className="h-3.5 w-3.5" />
                                                  Add task
                                              </div>
                                              <div
                                                  className="shrink-0 border-r border-[#f0f0f2]"
                                                  style={{
                                                      width: STATUS_COL_WIDTH,
                                                  }}
                                              />
                                              {displayedFields.map((field) => (
                                                  <div
                                                      key={field.id}
                                                      style={{
                                                          width:
                                                              columnWidths[
                                                                  field.id
                                                              ] ?? 150,
                                                      }}
                                                      className="shrink-0 border-r border-[#f0f0f2]"
                                                  />
                                              ))}
                                              <div className="w-[150px] shrink-0" />
                                          </div>
                                      );

                                      const renderInlineTaskCreate = (
                                          sectionId: string,
                                      ) => (
                                          <div
                                              key={`creating-${sectionId}`}
                                              className="flex border-b border-[#f0f0f2] bg-[var(--accent-500)]/5 min-w-max animate-in fade-in slide-in-from-top-1 duration-150"
                                          >
                                              <div
                                                  className="sticky left-0 z-20 shrink-0 px-3 py-1 border-r border-[#f0f0f2] bg-[var(--accent-500)]/5 shadow-[1px_0_0_0_#f0f0f2]"
                                                  style={{
                                                      width: nameColWidth,
                                                  }}
                                              >
                                                  <EditableContent
                                                      value={newSectionTaskName}
                                                      onSave={(name) =>
                                                          handleCreateSectionTask(
                                                              sectionId,
                                                              name,
                                                          )
                                                      }
                                                      placeholder="Task name..."
                                                      textStyle="text-sm font-medium"
                                                      autoFocus
                                                  />
                                              </div>
                                              <div
                                                  className="shrink-0 border-r border-[#f0f0f2]"
                                                  style={{
                                                      width: STATUS_COL_WIDTH,
                                                  }}
                                              />
                                              {displayedFields.map((field) => (
                                                  <div
                                                      key={field.id}
                                                      style={{
                                                          width:
                                                              columnWidths[
                                                                  field.id
                                                              ] ?? 150,
                                                      }}
                                                      className="shrink-0 border-r border-[#f0f0f2]"
                                                  />
                                              ))}
                                              <div className="w-[150px] shrink-0" />
                                          </div>
                                      );

                                      const sectionedIds = new Set(
                                          sections.flatMap((s) =>
                                              orderedTasks
                                                  .filter(
                                                      (t) =>
                                                          getEffectiveSectionId(
                                                              t,
                                                          ) === s.id,
                                                  )
                                                  .map((t) => t.id),
                                          ),
                                      );
                                      const unsectionedOrdered =
                                          orderedTasks.filter(
                                              (t) => !sectionedIds.has(t.id),
                                          );

                                      if (sections.length === 0) {
                                          return (
                                              <DndContext
                                                  sensors={dndSensors}
                                                  collisionDetection={
                                                      closestCenter
                                                  }
                                                  onDragStart={
                                                      handleRowDragStart
                                                  }
                                                  onDragEnd={handleRowDragEnd}
                                              >
                                                  <SortableContext
                                                      items={taskOrder}
                                                      strategy={
                                                          verticalListSortingStrategy
                                                      }
                                                  >
                                                      {orderedTasks.map(
                                                          renderTaskRow,
                                                      )}
                                                      {isCreatingTask ? (
                                                          <div
                                                              key="creating-root"
                                                              className="flex border-b border-[#f0f0f2] bg-[var(--accent-500)]/5 min-w-max animate-in fade-in slide-in-from-top-1 duration-150"
                                                          >
                                                              <div
                                                                  className="sticky left-0 z-20 shrink-0 px-3 py-1 border-r border-[#f0f0f2] bg-[var(--accent-500)]/5 shadow-[1px_0_0_0_#f0f0f2]"
                                                                  style={{
                                                                      width: nameColWidth,
                                                                  }}
                                                              >
                                                                  <EditableContent
                                                                      value={
                                                                          newTaskName
                                                                      }
                                                                      onSave={(
                                                                          name,
                                                                      ) =>
                                                                          handleCreateTask(
                                                                              name,
                                                                          )
                                                                      }
                                                                      placeholder="Task name..."
                                                                      textStyle="text-sm font-medium"
                                                                      autoFocus
                                                                  />
                                                              </div>
                                                              <div
                                                                  className="shrink-0 border-r border-[#f0f0f2]"
                                                                  style={{
                                                                      width: STATUS_COL_WIDTH,
                                                                  }}
                                                              />
                                                              {displayedFields.map(
                                                                  (field) => (
                                                                      <div
                                                                          key={
                                                                              field.id
                                                                          }
                                                                          style={{
                                                                              width:
                                                                                  columnWidths[
                                                                                      field
                                                                                          .id
                                                                                  ] ??
                                                                                  150,
                                                                          }}
                                                                          className="shrink-0 border-r border-[#f0f0f2]"
                                                                      />
                                                                  ),
                                                              )}
                                                              <div className="w-[150px] shrink-0" />
                                                          </div>
                                                      ) : (
                                                          !readOnly &&
                                                          renderAddTaskRow()
                                                      )}
                                                  </SortableContext>
                                                  <DragOverlay
                                                      dropAnimation={{
                                                          duration: 150,
                                                          easing: 'ease',
                                                      }}
                                                  >
                                                      {activeTask ? (
                                                          <div className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white border border-[var(--accent-500)]/30 rounded-lg shadow-lg shadow-[var(--accent-500)]/10 ring-2 ring-[var(--accent-500)]/20 w-fit max-w-50 cursor-grabbing">
                                                              <GripVertical className="h-3 w-3 text-[var(--accent-500)]/60 shrink-0" />
                                                              <span className="text-xs font-medium text-foreground truncate">
                                                                  {activeTask.name ||
                                                                      'Untitled'}
                                                              </span>
                                                          </div>
                                                      ) : null}
                                                  </DragOverlay>
                                              </DndContext>
                                          );
                                      }

                                      return (
                                          <DndContext
                                              sensors={dndSensors}
                                              collisionDetection={closestCenter}
                                              onDragStart={handleRowDragStart}
                                              onDragEnd={handleRowDragEnd}
                                          >
                                              <SortableContext
                                                  items={taskOrder}
                                                  strategy={
                                                      verticalListSortingStrategy
                                                  }
                                              >
                                                  <>
                                                      {/* Unsectioned tasks — droppable zone to move tasks out of sections */}
                                                      <DroppableSectionHeader
                                                          sectionId={null}
                                                      >
                                                          {(isDropOver) => (
                                                              <div
                                                                  className={cn(
                                                                      'transition-colors',
                                                                      isDropOver &&
                                                                          'outline-2 outline-[var(--accent-500)]/30 -outline-offset-2 rounded-sm bg-[var(--accent-500)]/5',
                                                                  )}
                                                              >
                                                                  {unsectionedOrdered.map(
                                                                      renderTaskRow,
                                                                  )}
                                                                  {/* Always show a drop zone when dragging + unsectioned area is empty */}
                                                                  {activeTaskId &&
                                                                      unsectionedOrdered.length ===
                                                                          0 && (
                                                                          <div
                                                                              className={cn(
                                                                                  'h-9 flex items-center justify-center text-xs rounded-sm mx-2 my-1 border border-dashed transition-colors',
                                                                                  isDropOver
                                                                                      ? 'text-[var(--accent-500)]/80 border-[var(--accent-500)]/40 bg-[var(--accent-500)]/8'
                                                                                      : 'text-muted-foreground/40 border-muted-foreground/20',
                                                                              )}
                                                                          >
                                                                              {isDropOver
                                                                                  ? 'Drop to remove from section'
                                                                                  : 'No section'}
                                                                          </div>
                                                                      )}
                                                              </div>
                                                          )}
                                                      </DroppableSectionHeader>

                                                      {/* Sections */}
                                                      {sections.map(
                                                          (section) => {
                                                              const sectionTasks =
                                                                  orderedTasks.filter(
                                                                      (t) =>
                                                                          getEffectiveSectionId(
                                                                              t,
                                                                          ) ===
                                                                          section.id,
                                                                  );
                                                              const isCollapsed =
                                                                  collapsedSections[
                                                                      section.id
                                                                  ];
                                                              const isEditing =
                                                                  editingSectionId ===
                                                                  section.id;

                                                              return (
                                                                  <div
                                                                      key={
                                                                          section.id
                                                                      }
                                                                  >
                                                                      {/* Section Header */}
                                                                      <DroppableSectionHeader
                                                                          sectionId={
                                                                              section.id
                                                                          }
                                                                      >
                                                                          {(
                                                                              isDropOver,
                                                                          ) => (
                                                                              <div
                                                                                  className="border-b border-[#e4e4e7] group/section"
                                                                                  style={{
                                                                                      minWidth:
                                                                                          '100%',
                                                                                      backgroundColor:
                                                                                          isDropOver
                                                                                              ? 'color-mix(in srgb, var(--accent-500) 8%, white)'
                                                                                              : sectionColors[
                                                                                                    section
                                                                                                        .id
                                                                                                ] ||
                                                                                                'transparent',
                                                                                  }}
                                                                              >
                                                                                  <div
                                                                                      className="sticky left-0 flex items-center gap-2.5 px-4 py-2.5 w-max transition-colors"
                                                                                      style={{
                                                                                          backgroundColor:
                                                                                              isDropOver
                                                                                                  ? 'color-mix(in srgb, var(--accent-500) 8%, white)'
                                                                                                  : sectionColors[
                                                                                                        section
                                                                                                            .id
                                                                                                    ] ||
                                                                                                    'transparent',
                                                                                      }}
                                                                                  >
                                                                                      <button
                                                                                          onClick={() =>
                                                                                              toggleSection(
                                                                                                  section.id,
                                                                                              )
                                                                                          }
                                                                                          className="p-0.5 hover:bg-[#f4f4f5] rounded cursor-pointer shrink-0 text-[#a1a1aa]"
                                                                                      >
                                                                                          {isCollapsed ? (
                                                                                              <ChevronRight className="h-3.5 w-3.5" />
                                                                                          ) : (
                                                                                              <ChevronDown className="h-3.5 w-3.5" />
                                                                                          )}
                                                                                      </button>

                                                                                      {isEditing ? (
                                                                                          <input
                                                                                              className="text-[13px] font-semibold text-[#1a1a2e] bg-transparent border-none outline-none focus:outline-none px-0 w-48"
                                                                                              value={
                                                                                                  editingSectionName
                                                                                              }
                                                                                              onChange={(
                                                                                                  e,
                                                                                              ) =>
                                                                                                  setEditingSectionName(
                                                                                                      e
                                                                                                          .target
                                                                                                          .value,
                                                                                                  )
                                                                                              }
                                                                                              onBlur={
                                                                                                  commitRenameSection
                                                                                              }
                                                                                              onKeyDown={(
                                                                                                  e,
                                                                                              ) => {
                                                                                                  if (
                                                                                                      e.key ===
                                                                                                      'Enter'
                                                                                                  )
                                                                                                      commitRenameSection();
                                                                                                  if (
                                                                                                      e.key ===
                                                                                                      'Escape'
                                                                                                  ) {
                                                                                                      setEditingSectionId(
                                                                                                          null,
                                                                                                      );
                                                                                                      setEditingSectionName(
                                                                                                          '',
                                                                                                      );
                                                                                                  }
                                                                                              }}
                                                                                              autoFocus
                                                                                          />
                                                                                      ) : (
                                                                                          <span
                                                                                              className="text-[13px] font-semibold text-[#1a1a2e] truncate cursor-pointer hover:text-[var(--accent-500)]"
                                                                                              onClick={() =>
                                                                                                  startRenamingSection(
                                                                                                      section,
                                                                                                  )
                                                                                              }
                                                                                          >
                                                                                              {
                                                                                                  section.name
                                                                                              }
                                                                                          </span>
                                                                                      )}

                                                                                      <span className="text-[12px] text-[#a1a1aa] font-medium tabular-nums">
                                                                                          {
                                                                                              sectionTasks.length
                                                                                          }
                                                                                      </span>

                                                                                      {/* Section actions */}
                                                                                      {onDeleteSection && (
                                                                                          <DropdownMenu>
                                                                                              <DropdownMenuTrigger
                                                                                                  asChild
                                                                                              >
                                                                                                  <Button
                                                                                                      variant="ghost"
                                                                                                      size="icon"
                                                                                                      className="h-6 w-6 opacity-0 group-hover/section:opacity-100 transition-opacity shrink-0"
                                                                                                      onClick={(
                                                                                                          e,
                                                                                                      ) =>
                                                                                                          e.stopPropagation()
                                                                                                      }
                                                                                                  >
                                                                                                      <MoreVertical className="h-3.5 w-3.5 text-muted-foreground" />
                                                                                                  </Button>
                                                                                              </DropdownMenuTrigger>
                                                                                              <DropdownMenuContent align="end">
                                                                                                  <DropdownMenuItem
                                                                                                      onClick={() =>
                                                                                                          startRenamingSection(
                                                                                                              section,
                                                                                                          )
                                                                                                      }
                                                                                                  >
                                                                                                      <Pencil className="h-4 w-4 mr-2" />
                                                                                                      Rename
                                                                                                  </DropdownMenuItem>
                                                                                                  <DropdownMenuSeparator />
                                                                                                  <div className="px-2 py-1.5">
                                                                                                      <p className="text-xs text-muted-foreground mb-2 font-medium">
                                                                                                          Section
                                                                                                          color
                                                                                                          (all)
                                                                                                      </p>
                                                                                                      <div className="grid grid-cols-5 gap-1">
                                                                                                          {SECTION_COLORS.map(
                                                                                                              (
                                                                                                                  color,
                                                                                                              ) => (
                                                                                                                  <button
                                                                                                                      key={
                                                                                                                          color.value
                                                                                                                      }
                                                                                                                      title={
                                                                                                                          color.label
                                                                                                                      }
                                                                                                                      onClick={async () => {
                                                                                                                          // Apply color to ALL sections
                                                                                                                          setSectionColors(
                                                                                                                              () => {
                                                                                                                                  const next: Record<
                                                                                                                                      string,
                                                                                                                                      string
                                                                                                                                  > =
                                                                                                                                      {};
                                                                                                                                  for (const s of sections) {
                                                                                                                                      next[
                                                                                                                                          s.id
                                                                                                                                      ] =
                                                                                                                                          color.value;
                                                                                                                                  }
                                                                                                                                  return next;
                                                                                                                              },
                                                                                                                          );
                                                                                                                          try {
                                                                                                                              const token =
                                                                                                                                  await getToken();
                                                                                                                              if (
                                                                                                                                  token
                                                                                                                              ) {
                                                                                                                                  await Promise.all(
                                                                                                                                      sections.map(
                                                                                                                                          (
                                                                                                                                              s,
                                                                                                                                          ) =>
                                                                                                                                              sectionApi.updateSection(
                                                                                                                                                  token,
                                                                                                                                                  projectId,
                                                                                                                                                  s.id,
                                                                                                                                                  {
                                                                                                                                                      color:
                                                                                                                                                          color.value ||
                                                                                                                                                          null,
                                                                                                                                                  },
                                                                                                                                              ),
                                                                                                                                      ),
                                                                                                                                  );
                                                                                                                              }
                                                                                                                          } catch {
                                                                                                                              // non-critical: color just won't persist
                                                                                                                          }
                                                                                                                      }}
                                                                                                                      className={`w-5 h-5 rounded-sm border transition-all cursor-pointer ${
                                                                                                                          (sectionColors[
                                                                                                                              section
                                                                                                                                  .id
                                                                                                                          ] ??
                                                                                                                              '') ===
                                                                                                                          color.value
                                                                                                                              ? 'border-primary ring-1 ring-primary'
                                                                                                                              : 'border-border hover:border-ring'
                                                                                                                      }`}
                                                                                                                      style={{
                                                                                                                          backgroundColor:
                                                                                                                              color.value ||
                                                                                                                              '#f0f2f5',
                                                                                                                      }}
                                                                                                                  />
                                                                                                              ),
                                                                                                          )}
                                                                                                      </div>
                                                                                                  </div>
                                                                                                  <DropdownMenuSeparator />
                                                                                                  <DropdownMenuItem
                                                                                                      onClick={() =>
                                                                                                          onDeleteSection(
                                                                                                              section.id,
                                                                                                          )
                                                                                                      }
                                                                                                      className="text-destructive focus:text-destructive"
                                                                                                  >
                                                                                                      <Trash2 className="h-4 w-4 mr-2" />
                                                                                                      Delete
                                                                                                      Section
                                                                                                  </DropdownMenuItem>
                                                                                              </DropdownMenuContent>
                                                                                          </DropdownMenu>
                                                                                      )}
                                                                                  </div>
                                                                              </div>
                                                                          )}
                                                                      </DroppableSectionHeader>

                                                                      {/* Tasks in section */}
                                                                      {!isCollapsed && (
                                                                          <>
                                                                              {sectionTasks.map(
                                                                                  renderTaskRow,
                                                                              )}
                                                                              {creatingSectionTask ===
                                                                              section.id
                                                                                  ? renderInlineTaskCreate(
                                                                                        section.id,
                                                                                    )
                                                                                  : !readOnly &&
                                                                                    renderAddTaskRow(
                                                                                        section.id,
                                                                                    )}
                                                                          </>
                                                                      )}
                                                                  </div>
                                                              );
                                                          },
                                                      )}
                                                  </>
                                              </SortableContext>
                                              <DragOverlay
                                                  dropAnimation={{
                                                      duration: 150,
                                                      easing: 'ease',
                                                  }}
                                              >
                                                  {activeTask ? (
                                                      <div className="flex items-center h-8 px-3 gap-3 bg-white border border-[var(--accent-500)]/30 rounded shadow-lg shadow-black/10 min-w-75 opacity-95 cursor-grabbing">
                                                          <GripVertical className="h-3.5 w-3.5 text-muted-foreground/40 shrink-0" />
                                                          <span className="text-sm font-medium text-[#1a1a2e] truncate">
                                                              {activeTask.name ||
                                                                  'Untitled'}
                                                          </span>
                                                      </div>
                                                  ) : null}
                                              </DragOverlay>
                                          </DndContext>
                                      );
                                  })()}

                            {/* Empty state message - shown below the add task row */}
                            {tasks.length === 0 && !isCreatingTask && (
                                <div className="flex flex-col items-center justify-center h-24 text-center px-8 sticky left-0 w-full min-w-[300px]">
                                    <p className="text-muted-foreground text-sm">
                                        No tasks yet. Click &quot;Add task&quot;
                                        above to get started.
                                    </p>
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            </div>
        );
    },
);

TaskList.displayName = 'TaskList';
