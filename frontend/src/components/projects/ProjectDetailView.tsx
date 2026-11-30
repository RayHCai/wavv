'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';

import { useRouter, useSearchParams } from 'next/navigation';
import {
    Plus,
    Search,
    Filter,
    ArrowLeft,
    Settings,
    Trash2,
    Copy,
    Layers,
    Download,
    Users,
    Activity,
    Lock,
    Archive,
    GitBranch,
    Eye,
    ArrowUpDown,
    ArrowUp,
    ArrowDown,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import {
    type Project,
    type Task,
    type CustomField,
    type Section,
    projectApi,
    customFieldApi,
    sectionApi,
} from '@/lib/api';
import { useSidebarRefresh } from '@/contexts/SidebarContext';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TaskDetailView } from '@/components/tasks/TaskDetailView';
import { TaskList, type TaskListRef } from './TaskList';
import { EditableContent } from './EditableContent';
import { EditTaskDialog } from '@/components/dialogs/EditTaskDialog';
import { useProjectViewPrefs } from '@/hooks/useProjectViewPrefs';
import { useProjectExport } from '@/hooks/useProjectExport';
import { useProjectActions } from '@/hooks/useProjectActions';
import { ApprovalWorkflowDialog } from './ApprovalWorkflowDialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import Link from 'next/link';

import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
    DropdownMenuCheckboxItem,
    DropdownMenuItem,
    DropdownMenuLabel,
} from '@/components/ui/dropdown-menu';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { useAuth } from '@clerk/nextjs';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { toast } from 'sonner';
import { ErrorBoundary } from '@/components/error/ErrorBoundary';

interface ProjectDetailViewProps {
    project: Project;
    tasks: Task[];
    onRefresh: () => void;
    onTaskAdded: (task: Task) => void;
    onTasksRemoved?: (taskIds: string[]) => void;
}

type StatusFilter = 'ALL' | 'IN_PREPARATION' | 'IN_REVIEW' | 'COMPLETED';

export function ProjectDetailView({
    project,
    tasks,
    onRefresh,
    onTaskAdded,
    onTasksRemoved,
}: ProjectDetailViewProps) {
    const { getToken } = useAuth();
    const { user: dbUser } = useDbUser();
    const { triggerRefresh } = useSidebarRefresh();

    // Permission flags
    const isProjectManager =
        dbUser?.organizationRole === 'ADMIN' ||
        project.owners.some((o) => o.id === dbUser?.id);
    const isLocked = project.isLocked;
    const [selectedTask, setSelectedTask] = useState<Task | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
    const [editTaskOpen, setEditTaskOpen] = useState(false);
    const [taskToEdit, _setTaskToEdit] = useState<Task | null>(null);
    // Approval Workflow
    const [approvalWorkflowOpen, setApprovalWorkflowOpen] = useState(false);
    // Workspace members for mentions
    // workspaceMembers is now derived from project.owners + project.members via useMemo below
    // Activity log modal
    const [activityLogOpen, setActivityLogOpen] = useState(false);
    // Permissions modal
    const [permissionsOpen, setPermissionsOpen] = useState(false);
    const [projectVisibility, setProjectVisibility] = useState<
        'private' | 'team' | 'public'
    >('team');

    const isArchived = project.isArchived ?? false;

    // Local project state for optimistic updates
    const [localProject, setLocalProject] = useState(project);

    useEffect(() => {
        setLocalProject(project);
    }, [project]);

    // Use project members for @mention support
    const workspaceMembers = useMemo(
        () =>
            Array.from(
                new Map(
                    [...project.owners, ...project.members].map((m) => [
                        m.id,
                        m,
                    ]),
                ).values(),
            ),
        [project.owners, project.members],
    );

    // Settings modal state
    const [customFields, setCustomFields] = useState<CustomField[]>([]);
    const [isLoadingCustomFields, setIsLoadingCustomFields] = useState(true);
    const taskListRef = useRef<TaskListRef>(null);

    // Sections state
    const [sections, setSections] = useState<Section[]>([]);
    const [isCreatingSection, setIsCreatingSection] = useState(false);

    // Grouping & Deep Filtering
    const [groupByField, setGroupByField] = useState<string | null>(null);
    const [columnFilters, setColumnFilters] = useState<
        Record<string, { value: string; type: 'text' | 'date' }>
    >({});

    const handleColumnFilterChange = (
        fieldId: string,
        value: string,
        type: 'text' | 'date' = 'text',
    ) => {
        setColumnFilters((prev) => {
            const next = { ...prev };
            if (!value) {
                delete next[fieldId];
            } else {
                next[fieldId] = { value, type };
            }
            return next;
        });
    };

    const handleUpdateProjectField = async (updates: Partial<Project>) => {
        // Optimistic update
        setLocalProject((prev) => ({ ...prev, ...updates }));

        try {
            const token = await getToken();
            if (!token) return;

            await projectApi.updateProject(token, project.id, updates);
            toast.success('Project updated');
            onRefresh();
        } catch (error) {
            console.error('Failed to update project:', error);
            toast.error('Failed to update project');
            // Revert on error
            setLocalProject(project);
        }
    };

    const fetchCustomFields = useCallback(async () => {
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            const response = await customFieldApi.getCustomFields(
                token,
                project.id,
            );
            setCustomFields(response.data || []);
        } catch (error) {
            console.error('Failed to fetch custom fields:', error);
            toast.error('Failed to load custom fields');
        } finally {
            setIsLoadingCustomFields(false);
        }
    }, [getToken, project.id]);

    const fetchSections = useCallback(async () => {
        try {
            const token = await getToken();
            if (!token) return;
            const response = await sectionApi.getSections(token, project.id);
            setSections(response.data || []);
        } catch (error) {
            console.error('Failed to fetch sections:', error);
        }
    }, [getToken, project.id]);

    const handleAddSection = async () => {
        if (isCreatingSection) return;
        const tempId = `temp-section-${Date.now()}`;
        const optimisticSection: Section = {
            id: tempId,
            name: 'Untitled section',
            order: sections.length,
            projectId: project.id,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
        };
        setSections((prev) => [...prev, optimisticSection]);
        setIsCreatingSection(true);
        try {
            const token = await getToken();
            if (!token) {
                setSections((prev) => prev.filter((s) => s.id !== tempId));
                return;
            }
            const response = await sectionApi.createSection(
                token,
                project.id,
                'Untitled section',
            );
            setSections((prev) =>
                response.data
                    ? prev.map((s) => (s.id === tempId ? response.data! : s))
                    : prev.filter((s) => s.id !== tempId),
            );
        } catch (error) {
            console.error('Failed to create section:', error);
            setSections((prev) => prev.filter((s) => s.id !== tempId));
            toast.error('Failed to create section');
        } finally {
            setIsCreatingSection(false);
        }
    };

    const handleRenameSection = async (sectionId: string, name: string) => {
        const previousSections = sections;
        setSections((prev) =>
            prev.map((s) => (s.id === sectionId ? { ...s, name } : s)),
        );
        try {
            const token = await getToken();
            if (!token) {
                setSections(previousSections);
                return;
            }
            await sectionApi.updateSection(token, project.id, sectionId, {
                name,
            });
        } catch (error) {
            setSections(previousSections);
            console.error('Failed to rename section:', error);
            toast.error('Failed to rename section');
        }
    };

    const handleDeleteSection = async (sectionId: string) => {
        const snapshot = sections;
        setSections((prev) => prev.filter((s) => s.id !== sectionId));
        try {
            const token = await getToken();
            if (!token) {
                setSections(snapshot);
                return;
            }
            await sectionApi.deleteSection(token, project.id, sectionId);
            onRefresh(); // reload tasks — deleted section's tasks are removed on the server
        } catch (error) {
            console.error('Failed to delete section:', error);
            setSections(snapshot);
            toast.error('Failed to delete section');
        }
    };

    // Filter tasks
    // Filter tasks
    const filteredTasks = tasks.filter((task) => {
        // 1. Search Query
        const matchesSearch = task.name
            .toLowerCase()
            .includes(searchQuery.toLowerCase());

        // 2. Status FilterButton (Legacy/High-level)
        const matchesStatus =
            statusFilter === 'ALL' || task.approvalStatus === statusFilter;

        // 3. Column Filters
        const matchesColumnFilters = Object.entries(columnFilters).every(
            ([fieldId, filter]) => {
                if (!filter.value) return true;

                let cellValue = '';
                if (fieldId === 'name') {
                    cellValue = task.name;
                } else {
                    // Find custom field value
                    const cv = task.customFieldValues?.find(
                        (v) => v.customFieldId === fieldId,
                    );
                    cellValue = cv?.value || '';
                }

                if (filter.type === 'date') {
                    // simple substring match for now, or exact match? User asked for "filters by keywords or dates"
                    // For date fields, usually stored as ISO strings or YYYY-MM-DD.
                    return cellValue.includes(filter.value);
                }

                return cellValue
                    .toLowerCase()
                    .includes(filter.value.toLowerCase());
            },
        );

        return matchesSearch && matchesStatus && matchesColumnFilters;
    });

    // Column visibility + sort prefs (persisted per-project in localStorage)
    const { hiddenColumns, toggleColumn, sortState, setSort, clearSort } =
        useProjectViewPrefs(project.id);

    const sortedTasks = useMemo(() => {
        if (!sortState.field) return filteredTasks;
        return [...filteredTasks].sort((a, b) => {
            let aVal: string | number | null = null;
            let bVal: string | number | null = null;
            if (sortState.field === 'name') {
                aVal = a.name.toLowerCase();
                bVal = b.name.toLowerCase();
            } else if (sortState.field === 'dueAt') {
                aVal = a.dueAt ?? '';
                bVal = b.dueAt ?? '';
            } else {
                const aCV = a.customFieldValues?.find(
                    (v) => v.customFieldId === sortState.field,
                );
                const bCV = b.customFieldValues?.find(
                    (v) => v.customFieldId === sortState.field,
                );
                aVal = aCV?.value ?? '';
                bVal = bCV?.value ?? '';
                // Numeric sort if both look like numbers
                const aN = parseFloat(aVal as string);
                const bN = parseFloat(bVal as string);
                if (!isNaN(aN) && !isNaN(bN)) {
                    aVal = aN;
                    bVal = bN;
                }
            }
            if (aVal === bVal) return 0;
            const cmp = aVal! < bVal! ? -1 : 1;
            return sortState.dir === 'asc' ? cmp : -cmp;
        });
    }, [filteredTasks, sortState]);

    const router = useRouter();
    const searchParams = useSearchParams();

    // Extracted hooks
    const { handleExport: handleExportProject } = useProjectExport({
        project,
        tasks,
        customFields,
        getToken,
    });

    const {
        deleteDialogOpen,
        setDeleteDialogOpen,
        handleArchiveProject,
        handleDeleteProject,
        handleCopyProject,
        handleToggleLock,
    } = useProjectActions({
        project,
        tasks,
        customFields,
        getToken,
        onRefresh,
        triggerRefresh,
        router,
    });

    // Fetch custom fields on mount
    useEffect(() => {
        fetchCustomFields();
    }, [fetchCustomFields]);

    // Fetch sections on mount
    useEffect(() => {
        fetchSections();
    }, [fetchSections]);

    // Sync URL with selected task
    useEffect(() => {
        const taskParam = searchParams.get('task');
        if (taskParam && tasks.length > 0) {
            // Match by slug first, fall back to id for backward compatibility
            const task = tasks.find(
                (t) => t.slug === taskParam || t.id === taskParam,
            );
            if (task) {
                setSelectedTask(task);
            }
        } else if (!taskParam) {
            setSelectedTask(null);
        }
    }, [searchParams, tasks]);

    const handleTaskSelect = (task: Task) => {
        const params = new URLSearchParams(searchParams.toString());
        params.set('task', task.slug ?? task.id);
        router.push(`?${params.toString()}`, { scroll: false });
    };

    const handleTaskClose = () => {
        const params = new URLSearchParams(searchParams.toString());
        params.delete('task');
        router.push(`?${params.toString()}`, { scroll: false });
    };

    // Refresh handler that keeps task selected
    const handleRefresh = async () => {
        await onRefresh();
        // If selected task exists, checking for updates is handled by task list update
        // But if we need to update the detail view specifically, that's done inside TaskDetailView via its own refresh
    };

    if (selectedTask) {
        return (
            <TaskDetailView
                task={selectedTask}
                onBack={handleTaskClose}
                onUpdate={handleRefresh}
                onDelete={() => {
                    handleTaskClose();
                    handleRefresh();
                }}
                workspaceName={undefined}
                workspaceId={undefined}
                workspaceSlug={undefined}
                projectName={project.name}
                projectId={project.id}
                projectSlug={project.slug}
                customFields={customFields}
                projectMembers={Array.from(
                    new Map(
                        [...project.owners, ...project.members].map((m) => [
                            m.id,
                            m,
                        ]),
                    ).values(),
                )}
                workspaceMembers={workspaceMembers}
                isProjectOwner={isProjectManager}
                isProjectLocked={isLocked}
            />
        );
    }

    return (
        <div className="flex flex-col h-full bg-background animate-in fade-in duration-500">
            {/* Archived banner */}
            {isArchived && (
                <div className="flex items-center gap-2 px-3 sm:px-6 py-1.5 bg-amber-50 border-b border-amber-200 text-amber-700 text-xs font-medium shrink-0">
                    <Archive className="h-3.5 w-3.5 shrink-0" />
                    This project is archived and is read-only. It will be
                    retained for 7 years per data retention policy.
                </div>
            )}
            {/* Sticky Header */}
            <div className="sticky top-0 z-20 bg-background border-b border-gray-200 px-3 sm:px-5 py-2.5 flex items-center justify-between shrink-0 gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <Link
                        href="/all-projects"
                        className="flex items-center gap-2 text-gray-500 hover:text-gray-900 transition-colors cursor-pointer shrink-0"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        <span className="text-[10px] font-medium hidden sm:inline">
                            Projects
                        </span>
                    </Link>
                    <span className="text-gray-200 text-[10px] hidden sm:inline">
                        /
                    </span>
                    <EditableContent
                        value={localProject.name}
                        onSave={(val) =>
                            handleUpdateProjectField({ name: val })
                        }
                        className="w-fit min-w-0"
                        textStyle="text-[11px] font-semibold text-gray-900 truncate"
                        inputClassName="text-[11px] font-semibold h-auto py-0.5 px-1"
                        placeholder="Project Name"
                        readOnly={isArchived || isLocked}
                    />
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="h-7 w-7 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer"
                                title="Project Settings"
                            >
                                <Settings className="h-4 w-4" />
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuItem onClick={handleExportProject}>
                                <Download className="mr-2 h-4 w-4 text-muted-foreground" />
                                <span>Export board to Excel</span>
                            </DropdownMenuItem>
                            {!isArchived && (
                                <>
                                    <DropdownMenuItem
                                        onClick={handleCopyProject}
                                    >
                                        <Copy className="mr-2 h-4 w-4 text-muted-foreground" />
                                        <span>Copy Project</span>
                                    </DropdownMenuItem>
                                </>
                            )}
                            <DropdownMenuItem
                                onClick={() => {
                                    const projSegment =
                                        project.slug ?? project.id;
                                    router.push(
                                        `/projects/${projSegment}/settings`,
                                    );
                                }}
                            >
                                <Users className="mr-2 h-4 w-4 text-muted-foreground" />
                                <span>Manage Members</span>
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onClick={() => setActivityLogOpen(true)}
                            >
                                <Activity className="mr-2 h-4 w-4 text-muted-foreground" />
                                <span>Activity log</span>
                            </DropdownMenuItem>

                            {!isArchived && isProjectManager && (
                                <DropdownMenuItem
                                    onClick={() =>
                                        setApprovalWorkflowOpen(true)
                                    }
                                >
                                    <GitBranch className="mr-2 h-4 w-4 text-muted-foreground" />
                                    <span>Approval</span>
                                </DropdownMenuItem>
                            )}

                            {!isArchived && (
                                <>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={() => setPermissionsOpen(true)}
                                    >
                                        <Lock className="mr-2 h-4 w-4 text-muted-foreground" />
                                        <span>Permissions</span>
                                    </DropdownMenuItem>
                                    <DropdownMenuSeparator />
                                    <DropdownMenuItem
                                        onClick={() =>
                                            setDeleteDialogOpen(true)
                                        }
                                        className="text-destructive focus:text-destructive"
                                    >
                                        <Trash2 className="mr-2 h-4 w-4" />
                                        <span>Delete</span>
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                        onClick={handleArchiveProject}
                                    >
                                        <Archive className="mr-2 h-4 w-4 text-muted-foreground" />
                                        <span>Archive</span>
                                    </DropdownMenuItem>
                                </>
                            )}
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </div>

            {/* Content Controls toolbar */}
            <div className="flex items-center gap-1.5 px-5 py-1.5 border-b border-gray-200 bg-background">
                {!isArchived && !isLocked && !groupByField && (
                    <Button
                        variant="ghost"
                        size="sm"
                        className="gap-1.5 text-accent-500 hover:text-accent-500 hover:bg-gray-50 cursor-pointer"
                        onClick={handleAddSection}
                        disabled={isCreatingSection}
                    >
                        <Plus className="h-3.5 w-3.5" />
                        Section
                    </Button>
                )}
                <div className="h-4 w-px bg-gray-200 mx-1" />
                <div className="relative w-48">
                    <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-gray-500" />
                    <Input
                        placeholder="Search tasks..."
                        className="pl-8 h-8 bg-gray-50 border-transparent text-gray-900 placeholder:text-gray-500 focus:bg-card focus:border-gray-200 text-[10px]"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                    />
                </div>
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            className={cn(
                                'gap-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer',
                                (statusFilter !== 'ALL' ||
                                    Object.keys(columnFilters).length > 0) &&
                                    'text-accent-500 bg-gray-50',
                            )}
                        >
                            <Filter className="h-3.5 w-3.5" />
                            Filter
                            {(statusFilter !== 'ALL' ||
                                Object.keys(columnFilters).length > 0) && (
                                <span className="ml-1 px-1.5 py-0.5 rounded-full bg-primary text-white text-xs font-normal">
                                    {(statusFilter !== 'ALL' ? 1 : 0) +
                                        Object.keys(columnFilters).length}
                                </span>
                            )}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-64 p-3" align="end">
                        <div className="space-y-3">
                            <div className="flex items-center justify-between">
                                <h4 className="font-medium text-sm">Filters</h4>
                                {(statusFilter !== 'ALL' ||
                                    Object.keys(columnFilters).length > 0) && (
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        className="h-6 px-2 text-xs text-muted-foreground hover:text-[#1a1a2e] cursor-pointer"
                                        onClick={() => {
                                            setStatusFilter('ALL');
                                            setColumnFilters({});
                                        }}
                                    >
                                        Clear all
                                    </Button>
                                )}
                            </div>

                            {/* Status filter */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-medium text-muted-foreground">
                                    Status
                                </label>
                                <select
                                    className="w-full px-2 py-1.5 text-sm border border-border rounded-md bg-background"
                                    value={statusFilter}
                                    onChange={(e) =>
                                        setStatusFilter(
                                            e.target.value as StatusFilter,
                                        )
                                    }
                                >
                                    <option value="ALL">All</option>
                                    <option value="IN_PREPARATION">
                                        In Preparation
                                    </option>
                                    <option value="IN_REVIEW">In Review</option>
                                    <option value="COMPLETED">Completed</option>
                                </select>
                            </div>

                            {/* Task Name filter */}
                            <div className="space-y-1.5">
                                <label className="text-xs font-medium text-muted-foreground">
                                    Task Name
                                </label>
                                <input
                                    className="w-full px-2 py-1.5 text-sm border border-border rounded-md bg-background outline-none focus:ring-0 focus:border-ring"
                                    placeholder="Contains..."
                                    value={columnFilters['name']?.value || ''}
                                    onChange={(e) =>
                                        handleColumnFilterChange(
                                            'name',
                                            e.target.value,
                                        )
                                    }
                                />
                            </div>

                            {/* Custom field filters */}
                            {customFields
                                .filter((f) => f.dataType !== 'USER')
                                .map((field) => (
                                    <div key={field.id} className="space-y-1.5">
                                        <label className="text-xs font-medium text-muted-foreground">
                                            {field.name}
                                        </label>
                                        <input
                                            className="w-full px-2 py-1.5 text-sm border border-border rounded-md bg-background outline-none focus:ring-0 focus:border-ring"
                                            placeholder={
                                                field.dataType === 'DATE'
                                                    ? 'YYYY-MM-DD'
                                                    : 'Contains...'
                                            }
                                            value={
                                                columnFilters[field.id]
                                                    ?.value || ''
                                            }
                                            onChange={(e) =>
                                                handleColumnFilterChange(
                                                    field.id,
                                                    e.target.value,
                                                    field.dataType === 'DATE'
                                                        ? 'date'
                                                        : 'text',
                                                )
                                            }
                                        />
                                    </div>
                                ))}
                        </div>
                    </PopoverContent>
                </Popover>

                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            className={cn(
                                'gap-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer',
                                groupByField && 'text-accent-500 bg-gray-50',
                            )}
                        >
                            <Layers className="h-3.5 w-3.5" />
                            Group
                            {groupByField && (
                                <span className="ml-0.5 h-4 w-4 rounded-full bg-primary text-white text-[10px] font-medium flex items-center justify-center">
                                    1
                                </span>
                            )}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-48">
                        <DropdownMenuLabel>Group by</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuCheckboxItem
                            checked={groupByField === null}
                            onCheckedChange={() => setGroupByField(null)}
                        >
                            None
                        </DropdownMenuCheckboxItem>
                        <DropdownMenuSeparator />
                        {/* Internal fields */}
                        <DropdownMenuCheckboxItem
                            checked={groupByField === 'status'}
                            onCheckedChange={() => setGroupByField('status')}
                        >
                            Status
                        </DropdownMenuCheckboxItem>
                        {/* Custom fields */}
                        {customFields.map((field) => (
                            <DropdownMenuCheckboxItem
                                key={field.id}
                                checked={groupByField === field.id}
                                onCheckedChange={() =>
                                    setGroupByField(field.id)
                                }
                            >
                                {field.name}
                            </DropdownMenuCheckboxItem>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>

                {/* Column Visibility */}
                {customFields.length > 0 && (
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="sm"
                                className={cn(
                                    'gap-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer',
                                    hiddenColumns.size > 0 &&
                                        'text-accent-500 bg-gray-50',
                                )}
                            >
                                <Eye className="h-3.5 w-3.5" />
                                Columns
                                {hiddenColumns.size > 0 && (
                                    <span className="ml-0.5 h-4 w-4 rounded-full bg-primary text-white text-[10px] font-medium flex items-center justify-center">
                                        {hiddenColumns.size}
                                    </span>
                                )}
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-52">
                            <DropdownMenuLabel>
                                Toggle Columns
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            {customFields.map((field) => (
                                <DropdownMenuCheckboxItem
                                    key={field.id}
                                    checked={!hiddenColumns.has(field.id)}
                                    onCheckedChange={() =>
                                        toggleColumn(field.id)
                                    }
                                >
                                    {field.name}
                                </DropdownMenuCheckboxItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}

                {/* Sort */}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button
                            variant="ghost"
                            size="sm"
                            className={cn(
                                'gap-1.5 text-gray-500 hover:text-gray-900 hover:bg-gray-50 cursor-pointer',
                                sortState.field && 'text-accent-500 bg-gray-50',
                            )}
                        >
                            <ArrowUpDown className="h-3.5 w-3.5" />
                            Sort
                            {sortState.field && (
                                <span className="ml-0.5 h-4 w-4 rounded-full bg-primary text-white text-[10px] font-medium flex items-center justify-center">
                                    1
                                </span>
                            )}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        <DropdownMenuCheckboxItem
                            checked={sortState.field === null}
                            onCheckedChange={() => clearSort()}
                        >
                            Default order
                        </DropdownMenuCheckboxItem>
                        {[
                            { id: 'name', name: 'Name' },
                            { id: 'dueAt', name: 'Due Date' },
                            ...customFields,
                        ].map((f) => (
                            <div key={f.id} className="flex items-center">
                                <DropdownMenuCheckboxItem
                                    className="flex-1"
                                    checked={sortState.field === f.id}
                                    onCheckedChange={() =>
                                        setSort(
                                            f.id,
                                            sortState.field === f.id &&
                                                sortState.dir === 'asc'
                                                ? 'desc'
                                                : 'asc',
                                        )
                                    }
                                >
                                    <span className="flex items-center gap-2">
                                        {f.name}
                                        {sortState.field === f.id &&
                                            (sortState.dir === 'asc' ? (
                                                <ArrowUp className="h-3 w-3 text-accent-500" />
                                            ) : (
                                                <ArrowDown className="h-3 w-3 text-accent-500" />
                                            ))}
                                    </span>
                                </DropdownMenuCheckboxItem>
                            </div>
                        ))}
                    </DropdownMenuContent>
                </DropdownMenu>

                {!isArchived && isProjectManager && (
                    <>
                        <div className="h-4 w-px bg-gray-200 mx-0.5" />

                        <Button
                            variant="ghost"
                            size="sm"
                            className={cn(
                                'gap-1.5 cursor-pointer',
                                isLocked
                                    ? 'text-amber-600 bg-amber-50 hover:bg-amber-100'
                                    : 'text-gray-500 hover:text-gray-900 hover:bg-gray-50',
                            )}
                            onClick={handleToggleLock}
                        >
                            <Lock className="h-3.5 w-3.5" />
                            {isLocked ? 'Unlock' : 'Lock'}
                        </Button>
                    </>
                )}

                {!isArchived && !isProjectManager && isLocked && (
                    <div className="flex items-center gap-1.5 text-amber-600 text-xs px-2 py-1 bg-amber-50 rounded border border-amber-200">
                        <Lock className="h-3 w-3" />
                        Locked
                    </div>
                )}
            </div>

            {/* Main Content */}
            <div className="flex-1 min-h-0 min-w-0 bg-background rounded-none border-0 overflow-hidden flex flex-col">
                <div className="flex flex-col h-full w-full max-w-full">
                    {isLoadingCustomFields ? (
                        <div className="flex-1 overflow-auto px-4 pb-4 pt-3 space-y-1.5">
                            {[...Array(8)].map((_, i) => (
                                <Skeleton
                                    key={i}
                                    className="h-12 w-full rounded-md"
                                />
                            ))}
                        </div>
                    ) : (
                        <div className="flex-1 overflow-hidden">
                            <ErrorBoundary>
                                <TaskList
                                    ref={taskListRef}
                                    tasks={sortedTasks}
                                    hiddenColumns={hiddenColumns}
                                    customFields={customFields}
                                    onTaskClick={handleTaskSelect}
                                    onCustomFieldCreated={fetchCustomFields}
                                    onTaskCreated={onRefresh}
                                    onTaskAdded={onTaskAdded}
                                    projectId={project.id}
                                    workspaceId={project.id}
                                    members={Array.from(
                                        new Map(
                                            [
                                                ...project.owners,
                                                ...project.members,
                                            ].map((m) => [m.id, m]),
                                        ).values(),
                                    )}
                                    groupByField={groupByField}
                                    sections={sections}
                                    onRenameSection={
                                        !isLocked
                                            ? handleRenameSection
                                            : undefined
                                    }
                                    onDeleteSection={
                                        !isLocked
                                            ? handleDeleteSection
                                            : undefined
                                    }
                                    onTasksRemoved={onTasksRemoved}
                                    readOnly={isArchived || isLocked}
                                    isProjectOwner={isProjectManager}
                                />
                            </ErrorBoundary>
                        </div>
                    )}
                </div>
            </div>

            {/* Delete Project Dialog */}
            <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Delete Project</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to delete this project? This
                            will also delete all tasks in this project. This
                            action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setDeleteDialogOpen(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={handleDeleteProject}
                        >
                            Delete Project
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {taskToEdit && (
                <EditTaskDialog
                    open={editTaskOpen}
                    onOpenChange={setEditTaskOpen}
                    task={taskToEdit}
                    onSuccess={onRefresh}
                />
            )}

            {/* Approval Workflow Dialog */}
            <ApprovalWorkflowDialog
                open={approvalWorkflowOpen}
                onOpenChange={setApprovalWorkflowOpen}
                projectId={project.id}
                userCustomFields={customFields.filter(
                    (f) => f.dataType === 'USER',
                )}
                onSuccess={onRefresh}
            />

            {/* Activity Log Dialog */}
            <Dialog open={activityLogOpen} onOpenChange={setActivityLogOpen}>
                <DialogContent className="sm:max-w-lg">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Activity className="h-4 w-4 text-gray-500" />
                            Activity Log
                        </DialogTitle>
                        <DialogDescription>
                            Recent activity in <strong>{project.name}</strong>.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="max-h-[270px] overflow-y-auto -mx-1 py-2">
                        {tasks.length > 0 ? (
                            tasks.slice(0, 12).map((task) => (
                                <div
                                    key={task.id}
                                    className="flex items-start gap-3 px-2 py-2.5 rounded-md hover:bg-card transition-colors"
                                >
                                    <div className="mt-2 h-1.5 w-1.5 rounded-full bg-primary shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <p className="text-[11px] text-gray-900">
                                            Task{' '}
                                            <strong className="font-medium">
                                                &ldquo;{task.name}&rdquo;
                                            </strong>{' '}
                                            was{' '}
                                            {task.approvalStatus === 'COMPLETED'
                                                ? 'marked complete'
                                                : task.approvalStatus ===
                                                    'IN_REVIEW'
                                                  ? 'sent for review'
                                                  : 'created'}
                                        </p>
                                        <p className="text-[12px] text-gray-500 mt-0.5 tabular-nums">
                                            {new Date(
                                                task.updatedAt,
                                            ).toLocaleDateString('en-US', {
                                                month: 'short',
                                                day: 'numeric',
                                                hour: '2-digit',
                                                minute: '2-digit',
                                            })}
                                        </p>
                                    </div>
                                </div>
                            ))
                        ) : (
                            <div className="py-10 text-center">
                                <Activity className="h-8 w-8 mx-auto text-gray-500/30 mb-2" />
                                <p className="text-[11px] text-gray-500">
                                    No activity yet
                                </p>
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setActivityLogOpen(false)}
                        >
                            Close
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>

            {/* Permissions Dialog */}
            <Dialog open={permissionsOpen} onOpenChange={setPermissionsOpen}>
                <DialogContent className="sm:max-w-sm">
                    <DialogHeader>
                        <DialogTitle className="flex items-center gap-2">
                            <Lock className="h-4 w-4 text-gray-500" />
                            Project Permissions
                        </DialogTitle>
                        <DialogDescription>
                            Control who can access and edit{' '}
                            <strong>{project.name}</strong>.
                        </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-5 py-2">
                        {/* Visibility */}
                        <div className="space-y-2">
                            <Label className="text-[11px] font-medium text-gray-900">
                                Visibility
                            </Label>
                            <RadioGroup
                                value={projectVisibility}
                                onValueChange={(v) =>
                                    setProjectVisibility(
                                        v as typeof projectVisibility,
                                    )
                                }
                                className="space-y-2"
                            >
                                {(
                                    [
                                        {
                                            value: 'private',
                                            label: 'Private',
                                            description:
                                                'Only invited members can view',
                                        },
                                        {
                                            value: 'team',
                                            label: 'Team',
                                            description:
                                                'All workspace members can view',
                                        },
                                        {
                                            value: 'public',
                                            label: 'Public',
                                            description:
                                                'Anyone with the link can view',
                                        },
                                    ] as const
                                ).map(({ value, label, description }) => (
                                    <div
                                        key={value}
                                        className={cn(
                                            'flex items-start gap-3 rounded-md border px-3 py-2.5 cursor-pointer transition-colors',
                                            projectVisibility === value
                                                ? 'border-primary bg-gray-50'
                                                : 'border-gray-200 hover:bg-card',
                                        )}
                                        onClick={() =>
                                            setProjectVisibility(value)
                                        }
                                    >
                                        <RadioGroupItem
                                            value={value}
                                            id={`vis-${value}`}
                                            className="mt-0.5"
                                        />
                                        <div>
                                            <Label
                                                htmlFor={`vis-${value}`}
                                                className="text-[11px] font-medium text-gray-900 cursor-pointer"
                                            >
                                                {label}
                                            </Label>
                                            <p className="text-[12px] text-gray-500 mt-0.5">
                                                {description}
                                            </p>
                                        </div>
                                    </div>
                                ))}
                            </RadioGroup>
                        </div>

                        {/* Member roles */}
                        {(project.owners.length > 0 ||
                            project.members.length > 0) && (
                            <div className="space-y-2">
                                <Label className="text-[11px] font-medium text-gray-900">
                                    Member Access
                                </Label>
                                <div className="space-y-1 max-h-40 overflow-y-auto">
                                    {[
                                        ...project.owners.map((u) => ({
                                            ...u,
                                            role: 'Owner',
                                        })),
                                        ...project.members
                                            .filter(
                                                (u) =>
                                                    !project.owners.some(
                                                        (o) => o.id === u.id,
                                                    ),
                                            )
                                            .map((u) => ({
                                                ...u,
                                                role: 'Member',
                                            })),
                                    ].map((member) => {
                                        const initials = member.firstName
                                            ? `${member.firstName[0]}${member.lastName?.[0] ?? ''}`.toUpperCase()
                                            : member.email[0].toUpperCase();
                                        const displayName = member.firstName
                                            ? `${member.firstName} ${member.lastName ?? ''}`.trim()
                                            : member.email;
                                        return (
                                            <div
                                                key={member.id}
                                                className="flex items-center gap-2.5 py-1.5 rounded-md hover:bg-card px-1 transition-colors"
                                            >
                                                <div className="h-7 w-7 rounded-full bg-gray-50 border border-gray-200 flex items-center justify-center text-[10px] font-semibold text-accent-500 shrink-0">
                                                    {initials}
                                                </div>
                                                <span className="flex-1 text-[11px] text-gray-900 truncate min-w-0">
                                                    {displayName}
                                                </span>
                                                <span className="text-[12px] text-gray-500 shrink-0">
                                                    {member.role}
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                    </div>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setPermissionsOpen(false)}
                        >
                            Cancel
                        </Button>
                        <Button
                            onClick={() => {
                                toast.success('Permissions saved');
                                setPermissionsOpen(false);
                            }}
                            className="bg-primary hover:bg-primary/90 text-white"
                        >
                            Save
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    );
}
