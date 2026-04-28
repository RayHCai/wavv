'use client';

import React, {
    useState,
    useEffect,
    useRef,
    useCallback,
    useMemo,
} from 'react';
import { useAuth } from '@clerk/nextjs';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { useRouter, usePathname } from 'next/navigation';

import {
    Sidebar,
    SidebarContent,
    SidebarFooter,
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
    SidebarHeader,
    SidebarMenu,
    SidebarMenuButton,
    SidebarMenuItem,
    useSidebar,
} from '@/components/ui/sidebar';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';

import { Empty } from '@/components/ui/empty';
import { Skeleton } from '@/components/ui/skeleton';
import {
    DndContext,
    closestCenter,
    KeyboardSensor,
    PointerSensor,
    useSensor,
    useSensors,
    useDroppable,
    DragOverlay,
    type DragEndEvent,
    type DragStartEvent,
} from '@dnd-kit/core';
import {
    arrayMove,
    SortableContext,
    sortableKeyboardCoordinates,
    useSortable,
    verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CreateProjectDialog } from '@/components/dialogs/CreateProjectDialog';

import {
    Plus,
    Settings,
    LogOut,
    User,
    Home,
    Inbox,
    Folder,
    ChevronRight,
    LayoutList,
    GripVertical,
    FolderOpen,
    Search,
    Loader2,
    MessageSquare,
    Trash2,
    MoreVertical,
    ChevronsLeft,
    ChevronsRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { useSidebarRefresh } from '@/contexts/SidebarContext';
import { useChatPanel } from '@/contexts/ChatPanelContext';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import {
    workspaceApi,
    projectApi,
    chatApi,
    workspaceUrlSegment,
    getOwnerDisplayName,
    type Workspace,
    type Project,
    type ChatConversation,
} from '@/lib/api';

function SortableWorkspaceItem({
    id,
    children,
}: {
    id: string;
    children: (isDragging: boolean) => React.ReactNode;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 10 : undefined,
    };
    return (
        <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
            {children(isDragging)}
        </div>
    );
}

function SortableProjectItem({
    id,
    children,
}: {
    id: string;
    children: (isDragging: boolean) => React.ReactNode;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id });
    const style = {
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
        zIndex: isDragging ? 10 : undefined,
    };
    return (
        <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
            {children(isDragging)}
        </div>
    );
}

/** Wrapper that makes a workspace's project list a droppable target for cross-workspace moves */
function DroppableWorkspaceProjects({
    workspaceId,
    children,
}: {
    workspaceId: string;
    children: React.ReactNode;
}) {
    const { setNodeRef, isOver } = useDroppable({
        id: `workspace-drop-${workspaceId}`,
        data: { workspaceId },
    });
    return (
        <div
            ref={setNodeRef}
            className={isOver ? 'bg-sidebar-accent/20 rounded-sm' : ''}
        >
            {children}
        </div>
    );
}

export function AppSidebar() {
    const router = useRouter();
    const pathname = usePathname();
    const { getToken, signOut } = useAuth();
    const { user: dbUser } = useDbUser();
    const { refreshTrigger } = useSidebarRefresh();

    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;
    const { toggleSidebar } = useSidebar();

    const isAdmin = dbUser?.organizationRole === 'ADMIN';
    const isGuest = dbUser?.organizationRole === 'GUEST';
    const organization = dbUser?.organization ?? null;

    const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
        new Set(),
    );
    const [workspaceProjects, setWorkspaceProjects] = useState<
        Record<string, Project[]>
    >({});
    const [loadingProjects, setLoadingProjects] = useState<Set<string>>(
        new Set(),
    );
    const [createProjectWorkspaceId, setCreateProjectWorkspaceId] = useState<
        string | null
    >(null);
    const [activeProjectId, setActiveProjectId] = useState<string | null>(null);
    const [conversations, setConversations] = useState<ChatConversation[]>([]);
    const [conversationsLoading, setConversationsLoading] = useState(true);
    const [deletingConversationId, setDeletingConversationId] = useState<
        string | null
    >(null);

    const activeWorkspaceIdFromUrl = useMemo(() => {
        if (!pathname?.startsWith('/workspaces/')) return null;
        const urlSegment = pathname.split('/')[2];
        if (!urlSegment) return null;
        return (
            workspaces.find(
                (ws) =>
                    ws.id === urlSegment ||
                    (urlSegment === 'my-workspace' && ws.isPersonal),
            )?.id ?? null
        );
    }, [pathname, workspaces]);

    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 6 },
        }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );

    const myWorkspaces = useMemo(
        () =>
            workspaces.filter((w) => w.accessType === 'owned' || !w.accessType),
        [workspaces],
    );
    const sharedWorkspaces = useMemo(
        () =>
            workspaces.filter(
                (w) => w.accessType === 'member' || w.accessType === 'shell',
            ),
        [workspaces],
    );

    useEffect(() => {
        const fetchData = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;

                const workspacesResponse =
                    await workspaceApi.getWorkspaces(token);
                const fetched = workspacesResponse.data || [];
                setWorkspaces(fetched);

                const projectsMap: Record<string, Project[]> = {};
                for (const ws of fetched) {
                    if (ws.workspaceProjects?.length) {
                        projectsMap[ws.id] = ws.workspaceProjects
                            .sort((a, b) => a.order - b.order)
                            .map((wp) => wp.project);
                    }
                }
                setWorkspaceProjects(projectsMap);

                const activeWorkspaceId = fetched.find((ws) =>
                    pathname?.includes(
                        `/workspaces/${workspaceUrlSegment(ws)}`,
                    ),
                )?.id;
                if (activeWorkspaceId) {
                    setExpandedWorkspaces(new Set([activeWorkspaceId]));
                }
            } catch (error) {
                console.error('Failed to fetch workspaces:', error);
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [refreshTrigger]);

    const {
        openChat,
        isOpen: isChatOpen,
        activeConversationId,
    } = useChatPanel();
    const { closeDocument } = useDocumentViewer();
    const handleNewChat = () => {
        closeDocument();
        openChat();
    };
    const handleOpenConversation = (id: string) => openChat(id);

    useEffect(() => {
        const fetchConversations = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                const response = await chatApi.listConversations(token);
                setConversations(response.data ?? []);
            } catch (error) {
                console.error('Failed to fetch conversations:', error);
            } finally {
                setConversationsLoading(false);
            }
        };
        fetchConversations();
    }, [refreshTrigger]);

    const handleDeleteConversation = async (
        e: React.MouseEvent | React.KeyboardEvent,
        id: string,
    ) => {
        e.stopPropagation();
        if (deletingConversationId === id) return;
        setDeletingConversationId(id);
        try {
            const token = await getTokenRef.current();
            if (!token) return;
            await chatApi.deleteConversation(token, id);
            setConversations((prev) => prev.filter((c) => c.id !== id));
            if (activeConversationId === id) {
                openChat();
            }
            toast.success('Conversation deleted');
        } catch {
            toast.error('Failed to delete conversation');
        } finally {
            setDeletingConversationId(null);
        }
    };

    const conversationLabel = (conv: ChatConversation): string => {
        if (conv.title) return conv.title;
        const firstPrompt = conv.agentTasks?.[0]?.prompt;
        return firstPrompt ?? 'Untitled conversation';
    };

    const handleWorkspaceClick = (ws: Workspace) =>
        router.push(`/workspaces/${workspaceUrlSegment(ws)}`);

    const handleToggleWorkspace = async (workspaceId: string) => {
        const isExpanded = expandedWorkspaces.has(workspaceId);
        setExpandedWorkspaces((prev) => {
            const next = new Set(prev);
            if (isExpanded) {
                next.delete(workspaceId);
            } else {
                next.add(workspaceId);
            }
            return next;
        });

        if (!isExpanded && !workspaceProjects[workspaceId]) {
            setLoadingProjects((prev) => new Set(prev).add(workspaceId));
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                const res = await workspaceApi.getWorkspace(token, workspaceId);
                const ws = res.data;
                if (ws?.workspaceProjects?.length) {
                    setWorkspaceProjects((prev) => ({
                        ...prev,
                        [workspaceId]: ws
                            .workspaceProjects!.sort(
                                (a, b) => a.order - b.order,
                            )
                            .map((wp) => wp.project),
                    }));
                } else {
                    setWorkspaceProjects((prev) => ({
                        ...prev,
                        [workspaceId]: [],
                    }));
                }
            } catch {
                // silently fail
            } finally {
                setLoadingProjects((prev) => {
                    const next = new Set(prev);
                    next.delete(workspaceId);
                    return next;
                });
            }
        }
    };

    const handleWorkspaceDragEnd = useCallback(
        async (event: DragEndEvent) => {
            const { active, over } = event;
            if (!over || active.id === over.id) return;
            let newOrder: typeof workspaces = [];
            setWorkspaces((prev) => {
                const oldIndex = prev.findIndex((w) => w.id === active.id);
                const newIndex = prev.findIndex((w) => w.id === over.id);
                newOrder = arrayMove(prev, oldIndex, newIndex);
                return newOrder;
            });
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                await Promise.all(
                    newOrder.map((w, idx) =>
                        workspaceApi.updateWorkspace(token, w.id, {
                            order: idx,
                        }),
                    ),
                );
            } catch {
                // silent
            }
        },
        [getTokenRef],
    );

    const projectToWorkspace = useCallback((): Record<string, string> => {
        const map: Record<string, string> = {};
        for (const [wsId, projects] of Object.entries(workspaceProjects)) {
            for (const p of projects) {
                map[p.id] = wsId;
            }
        }
        return map;
    }, [workspaceProjects]);

    const handleProjectDragStart = useCallback((event: DragStartEvent) => {
        setActiveProjectId(event.active.id as string);
    }, []);

    const handleProjectDragEnd = useCallback(
        async (event: DragEndEvent) => {
            setActiveProjectId(null);
            const { active, over } = event;
            if (!over) return;

            const activeId = active.id as string;
            const overId = over.id as string;
            const lookup = projectToWorkspace();
            const sourceWsId = lookup[activeId];

            let targetWsId: string | undefined;
            if (overId.startsWith('workspace-drop-')) {
                targetWsId = over.data?.current?.workspaceId as
                    | string
                    | undefined;
            } else {
                targetWsId = lookup[overId];
            }

            if (!sourceWsId) return;
            if (!targetWsId) targetWsId = sourceWsId;

            if (sourceWsId === targetWsId) {
                if (activeId === overId) return;
                let newOrder: Project[] = [];
                setWorkspaceProjects((prev) => {
                    const projects = prev[sourceWsId] ?? [];
                    const oldIndex = projects.findIndex(
                        (p) => p.id === activeId,
                    );
                    const newIndex = projects.findIndex((p) => p.id === overId);
                    if (oldIndex === -1 || newIndex === -1) return prev;
                    newOrder = arrayMove(projects, oldIndex, newIndex);
                    return { ...prev, [sourceWsId]: newOrder };
                });
                try {
                    const token = await getTokenRef.current();
                    if (!token) return;
                    await Promise.all(
                        newOrder.map((p, idx) =>
                            projectApi.updateProject(token, p.id, {
                                order: idx,
                            }),
                        ),
                    );
                } catch {
                    // silent
                }
            } else {
                let movedProject: Project | undefined;
                let targetProjects: Project[] = [];
                setWorkspaceProjects((prev) => {
                    const sourceProjects = prev[sourceWsId] ?? [];
                    movedProject = sourceProjects.find(
                        (p) => p.id === activeId,
                    );
                    if (!movedProject) return prev;

                    const newSource = sourceProjects.filter(
                        (p) => p.id !== activeId,
                    );
                    const existingTarget = prev[targetWsId!] ?? [];

                    let insertIdx = existingTarget.length;
                    if (!overId.startsWith('workspace-drop-')) {
                        const overIdx = existingTarget.findIndex(
                            (p) => p.id === overId,
                        );
                        if (overIdx !== -1) insertIdx = overIdx;
                    }

                    const updatedProject = { ...movedProject! };
                    targetProjects = [
                        ...existingTarget.slice(0, insertIdx),
                        updatedProject,
                        ...existingTarget.slice(insertIdx),
                    ];

                    return {
                        ...prev,
                        [sourceWsId]: newSource,
                        [targetWsId!]: targetProjects,
                    };
                });

                try {
                    const token = await getTokenRef.current();
                    if (!token || !movedProject) return;
                    await workspaceApi.removeProjectFromWorkspace(
                        token,
                        sourceWsId,
                        activeId,
                    );
                    await workspaceApi.addProjectToWorkspace(
                        token,
                        targetWsId!,
                        activeId,
                    );
                } catch {
                    // silent
                }
            }
        },
        [getTokenRef, projectToWorkspace],
    );

    const handleHomeClick = () => router.push('/home');
    const handleSignOut = async () => {
        await signOut();
        router.push('/');
    };

    const canAccessOrgSettings = !!organization?.id && isAdmin;

    const handleSettings = () => {
        if (canAccessOrgSettings) {
            router.push('/organization/settings');
        } else {
            router.push('/user/settings');
        }
    };

    const userInitials =
        [dbUser?.firstName?.[0], dbUser?.lastName?.[0]]
            .filter(Boolean)
            .join('')
            .toUpperCase() ||
        dbUser?.email?.[0]?.toUpperCase() ||
        'U';

    const userDisplayName =
        dbUser?.firstName && dbUser?.lastName
            ? `${dbUser.firstName} ${dbUser.lastName}`
            : dbUser?.firstName || dbUser?.email || 'User';

    const roleLabel =
        dbUser?.organizationRole === 'ADMIN'
            ? 'Admin'
            : dbUser?.organizationRole === 'MEMBER'
              ? 'Member'
              : dbUser?.organizationRole === 'GUEST'
                ? 'Guest'
                : '';

    const navItems = [
        {
            icon: Home,
            label: 'Dashboard',
            onClick: handleHomeClick,
            isActive: pathname === '/home',
        },
        {
            icon: Inbox,
            label: 'Inbox',
            onClick: () => router.push('/inbox'),
            isActive: pathname === '/inbox',
        },
    ];

    /* ------------------------------------------------------------------ */
    /*  Render a single workspace row                                      */
    /* ------------------------------------------------------------------ */

    const renderWorkspaceItem = (workspace: Workspace) => {
        const isExpanded = expandedWorkspaces.has(workspace.id);
        const isWorkspaceActive = activeWorkspaceIdFromUrl === workspace.id;
        const projects = workspaceProjects[workspace.id] ?? [];
        const isLoadingProj = loadingProjects.has(workspace.id);
        const canReorder =
            workspace.accessType === 'owned' || !workspace.accessType;
        const canModify = workspace.accessType !== 'shell';
        const WorkspaceWrapper = canReorder
            ? SortableWorkspaceItem
            : ({
                  children,
              }: {
                  id: string;
                  children: (isDragging: boolean) => React.ReactNode;
              }) => <div>{children(false)}</div>;
        return (
            <WorkspaceWrapper key={workspace.id} id={workspace.id}>
                {() => (
                    <>
                        <SidebarMenuItem>
                            <div
                                className={`flex items-center gap-0 group/ws ${canReorder ? 'cursor-grab active:cursor-grabbing' : ''}`}
                            >
                                {canReorder && (
                                    <div className="shrink-0 h-7 w-4 flex items-center justify-center opacity-0 group-hover/ws:opacity-100 transition-opacity text-[#9C9C95]">
                                        <GripVertical className="h-3 w-3" />
                                    </div>
                                )}
                                <SidebarMenuButton
                                    onClick={() =>
                                        handleWorkspaceClick(workspace)
                                    }
                                    isActive={isWorkspaceActive}
                                    className="flex-1 min-w-0"
                                >
                                    {workspace.accessType === 'shell' ? (
                                        <FolderOpen />
                                    ) : (
                                        <Folder />
                                    )}
                                    <div className="flex flex-col min-w-0">
                                        <span className="truncate tracking-tight leading-tight">
                                            {workspace.name}
                                        </span>
                                        {workspace.accessType &&
                                            workspace.accessType !== 'owned' &&
                                            workspace.owner && (
                                                <span className="text-[10px] text-sidebar-foreground/40 truncate leading-tight">
                                                    {getOwnerDisplayName(
                                                        workspace.owner,
                                                    )}
                                                </span>
                                            )}
                                    </div>
                                </SidebarMenuButton>
                                {!isGuest && canModify && (
                                    <DropdownMenu>
                                        <DropdownMenuTrigger asChild>
                                            <button
                                                onClick={(e) =>
                                                    e.stopPropagation()
                                                }
                                                className="shrink-0 h-7 w-6 flex items-center justify-center rounded-sm hover:bg-black/[0.035] transition-colors opacity-0 group-hover/ws:opacity-100"
                                                title="Add project"
                                            >
                                                <Plus className="h-3 w-3 text-[#9C9C95]" />
                                            </button>
                                        </DropdownMenuTrigger>
                                        <DropdownMenuContent
                                            side="right"
                                            align="start"
                                            className="w-52"
                                        >
                                            <DropdownMenuItem
                                                onClick={() =>
                                                    setCreateProjectWorkspaceId(
                                                        workspace.id,
                                                    )
                                                }
                                            >
                                                <Plus className="h-4 w-4 mr-2" />
                                                Create New Project
                                            </DropdownMenuItem>
                                            <DropdownMenuItem
                                                onClick={() =>
                                                    router.push('/all-projects')
                                                }
                                            >
                                                <Search className="h-4 w-4 mr-2" />
                                                Search Archived Project
                                            </DropdownMenuItem>
                                        </DropdownMenuContent>
                                    </DropdownMenu>
                                )}
                                <button
                                    onClick={() =>
                                        handleToggleWorkspace(workspace.id)
                                    }
                                    className="shrink-0 h-7 w-6 flex items-center justify-center rounded-sm hover:bg-black/[0.035] transition-colors mr-0.5"
                                    title={
                                        isExpanded
                                            ? 'Collapse'
                                            : 'Expand projects'
                                    }
                                >
                                    <ChevronRight
                                        className={`h-3 w-3 text-[#9C9C95] transition-transform duration-150 ${isExpanded ? 'rotate-90' : ''}`}
                                    />
                                </button>
                            </div>
                        </SidebarMenuItem>

                        {isExpanded && (
                            <>
                                {isLoadingProj ? (
                                    [1, 2].map((i) => (
                                        <SidebarMenuItem key={i}>
                                            <div className="flex items-center gap-1 pl-9 pr-2 py-1.5">
                                                <Skeleton className="h-3 w-3 rounded-sm shrink-0" />
                                                <Skeleton className="h-3 flex-1 rounded-sm" />
                                            </div>
                                        </SidebarMenuItem>
                                    ))
                                ) : projects.length > 0 ? (
                                    <DroppableWorkspaceProjects
                                        workspaceId={workspace.id}
                                    >
                                        <SortableContext
                                            items={projects.map((p) => p.id)}
                                            strategy={
                                                verticalListSortingStrategy
                                            }
                                        >
                                            {projects.map((project) => {
                                                const ProjectWrapper = canModify
                                                    ? SortableProjectItem
                                                    : ({
                                                          children,
                                                      }: {
                                                          id: string;
                                                          children: (
                                                              isDragging: boolean,
                                                          ) => React.ReactNode;
                                                      }) => (
                                                          <div>
                                                              {children(false)}
                                                          </div>
                                                      );
                                                return (
                                                    <ProjectWrapper
                                                        key={project.id}
                                                        id={project.id}
                                                    >
                                                        {() => (
                                                            <SidebarMenuItem>
                                                                <div
                                                                    className={`flex items-center group/proj ${canModify ? 'cursor-grab active:cursor-grabbing' : ''}`}
                                                                >
                                                                    {canModify && (
                                                                        <div className="shrink-0 h-7 w-4 flex items-center justify-center opacity-0 group-hover/proj:opacity-100 transition-opacity text-[#9C9C95]">
                                                                            <GripVertical className="h-3 w-3" />
                                                                        </div>
                                                                    )}
                                                                    <SidebarMenuButton
                                                                        onClick={() =>
                                                                            router.push(
                                                                                `/projects/${project.slug ?? project.id}`,
                                                                            )
                                                                        }
                                                                        size="sm"
                                                                        className="pl-5 flex-1"
                                                                    >
                                                                        <LayoutList />
                                                                        <span className="truncate">
                                                                            {
                                                                                project.name
                                                                            }
                                                                        </span>
                                                                    </SidebarMenuButton>
                                                                </div>
                                                            </SidebarMenuItem>
                                                        )}
                                                    </ProjectWrapper>
                                                );
                                            })}
                                        </SortableContext>
                                    </DroppableWorkspaceProjects>
                                ) : (
                                    <DroppableWorkspaceProjects
                                        workspaceId={workspace.id}
                                    >
                                        <SidebarMenuItem>
                                            <div className="pl-9 py-1 text-[11px] text-[#9C9C95] italic">
                                                No projects
                                            </div>
                                        </SidebarMenuItem>
                                    </DroppableWorkspaceProjects>
                                )}
                                {!isGuest && canModify && (
                                    <SidebarMenuItem>
                                        <DropdownMenu>
                                            <DropdownMenuTrigger asChild>
                                                <button className="flex items-center gap-1 pl-9 pr-2 py-1 w-full text-[11px] text-[#9C9C95] hover:text-[#5A5A56] transition-colors rounded-md hover:bg-black/[0.035]">
                                                    <Plus className="h-3 w-3 shrink-0" />
                                                    <span>Add project</span>
                                                </button>
                                            </DropdownMenuTrigger>
                                            <DropdownMenuContent
                                                side="right"
                                                align="start"
                                                className="w-52"
                                            >
                                                <DropdownMenuItem
                                                    onClick={() =>
                                                        setCreateProjectWorkspaceId(
                                                            workspace.id,
                                                        )
                                                    }
                                                >
                                                    <Plus className="h-4 w-4 mr-2" />
                                                    Create New Project
                                                </DropdownMenuItem>
                                                <DropdownMenuItem
                                                    onClick={() =>
                                                        router.push(
                                                            '/all-projects',
                                                        )
                                                    }
                                                >
                                                    <Search className="h-4 w-4 mr-2" />
                                                    Search Archived Project
                                                </DropdownMenuItem>
                                            </DropdownMenuContent>
                                        </DropdownMenu>
                                    </SidebarMenuItem>
                                )}
                            </>
                        )}
                    </>
                )}
            </WorkspaceWrapper>
        );
    };

    return (
        <Sidebar collapsible="icon">
            {/* ── Header: Logo + Org + User ── */}
            <SidebarHeader className="px-3 pt-4 pb-6 group-data-[collapsible=icon]:px-0">
                {/* Expanded header */}
                <div className="flex items-center gap-2.5 group-data-[collapsible=icon]:hidden">
                    <div className="h-8 w-8 rounded-lg bg-gray-900 flex items-center justify-center shrink-0">
                        <span className="text-white text-sm font-bold italic leading-none">
                            w
                        </span>
                    </div>
                    <div className="flex flex-col min-w-0 flex-1">
                        <span className="text-sm font-semibold text-sidebar-foreground truncate leading-tight tracking-tight">
                            {organization?.name || 'WAVV'}
                        </span>
                        <span className="text-[11px] text-[#9C9C95] truncate leading-tight">
                            {userDisplayName}
                        </span>
                    </div>
                    <button
                        onClick={toggleSidebar}
                        className="hidden md:flex h-7 w-7 items-center justify-center rounded-md text-[#9C9C95] hover:text-[#1A1A18] hover:bg-black/[0.035] transition-colors cursor-pointer shrink-0"
                        title="Collapse sidebar"
                    >
                        <ChevronsLeft className="h-4 w-4" />
                    </button>
                </div>
                {/* Collapsed header — expand button */}
                <div className="hidden group-data-[collapsible=icon]:flex flex-col items-center gap-2">
                    <button
                        onClick={toggleSidebar}
                        className="h-8 w-8 rounded-lg bg-gray-900 flex items-center justify-center shrink-0 cursor-pointer hover:opacity-80 transition-opacity"
                        title="Expand sidebar"
                    >
                        <ChevronsRight className="h-4 w-4 text-white" />
                    </button>
                </div>
            </SidebarHeader>

            <SidebarContent>
                {/* ── Primary nav ── */}
                <SidebarGroup className="px-3 py-0 group-data-[collapsible=icon]:px-0.5">
                    <SidebarGroupContent>
                        <SidebarMenu>
                            {navItems.map(
                                ({ icon: Icon, label, onClick, isActive }) => (
                                    <SidebarMenuItem key={label}>
                                        <SidebarMenuButton
                                            onClick={onClick}
                                            isActive={isActive}
                                            tooltip={label}
                                            className="group-data-[collapsible=icon]:mx-auto"
                                        >
                                            <Icon />
                                            <span>{label}</span>
                                        </SidebarMenuButton>
                                    </SidebarMenuItem>
                                ),
                            )}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>

                {/* ── Workspaces/Chats icon shortcut (collapsed mode only) ── */}
                <SidebarGroup className="hidden group-data-[collapsible=icon]:block px-0.5 mt-2">
                    <SidebarGroupContent>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    onClick={() => router.push('/workspaces')}
                                    tooltip="Workspaces"
                                    className="group-data-[collapsible=icon]:mx-auto"
                                >
                                    <Folder />
                                    <span>Workspaces</span>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    onClick={handleNewChat}
                                    tooltip="New Chat"
                                    className="group-data-[collapsible=icon]:mx-auto"
                                >
                                    <MessageSquare />
                                    <span>Chats</span>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
                {/* ── Workspaces (expanded mode) ── */}
                <SidebarGroup className="group-data-[collapsible=icon]:hidden px-3 mt-2">
                    <SidebarGroupLabel>
                        <button
                            onClick={() => router.push('/workspaces')}
                            className="hover:text-[#5A5A56] transition-colors text-[inherit] uppercase tracking-[inherit] font-[inherit]"
                        >
                            Workspaces
                        </button>
                    </SidebarGroupLabel>
                    <SidebarGroupContent>
                        <SidebarMenu>
                            {loading ? (
                                [1, 2, 3].map((i) => (
                                    <SidebarMenuItem key={i}>
                                        <div className="flex items-center gap-1 px-2 py-1.5">
                                            <Skeleton className="h-3.5 w-3.5 rounded-sm shrink-0" />
                                            <Skeleton className="h-3 flex-1 rounded-sm" />
                                        </div>
                                    </SidebarMenuItem>
                                ))
                            ) : myWorkspaces.length > 0 ||
                              sharedWorkspaces.length > 0 ? (
                                <DndContext
                                    sensors={sensors}
                                    collisionDetection={closestCenter}
                                    onDragStart={handleProjectDragStart}
                                    onDragEnd={(e) => {
                                        const activeId = e.active.id as string;
                                        const isWorkspaceDrag =
                                            myWorkspaces.some(
                                                (w) => w.id === activeId,
                                            );
                                        if (isWorkspaceDrag) {
                                            handleWorkspaceDragEnd(e);
                                        } else {
                                            handleProjectDragEnd(e);
                                        }
                                    }}
                                >
                                    {myWorkspaces.length > 0 && (
                                        <SortableContext
                                            items={myWorkspaces.map(
                                                (w) => w.id,
                                            )}
                                            strategy={
                                                verticalListSortingStrategy
                                            }
                                        >
                                            {myWorkspaces.map(
                                                renderWorkspaceItem,
                                            )}
                                        </SortableContext>
                                    )}

                                    {sharedWorkspaces.length > 0 && (
                                        <>
                                            <li className="mt-3.5 mb-1 px-2.5 list-none">
                                                <span className="text-[11px] font-normal text-[#9C9C95] uppercase tracking-[0.06em]">
                                                    Shared
                                                </span>
                                            </li>
                                            {sharedWorkspaces.map(
                                                renderWorkspaceItem,
                                            )}
                                        </>
                                    )}

                                    <DragOverlay>
                                        {activeProjectId
                                            ? (() => {
                                                  const proj = Object.values(
                                                      workspaceProjects,
                                                  )
                                                      .flat()
                                                      .find(
                                                          (p) =>
                                                              p.id ===
                                                              activeProjectId,
                                                      );
                                                  return proj ? (
                                                      <div className="flex items-center gap-1 pl-5 py-1 text-[9px] bg-sidebar rounded-sm shadow-md border border-sidebar-border px-2">
                                                          <LayoutList className="h-3 w-3 shrink-0 text-sidebar-foreground/30" />
                                                          <span className="truncate tracking-tight text-sidebar-foreground">
                                                              {proj.name}
                                                          </span>
                                                      </div>
                                                  ) : null;
                                              })()
                                            : null}
                                    </DragOverlay>
                                </DndContext>
                            ) : (
                                <Empty
                                    icon={<Folder className="h-5 w-5" />}
                                    title="No workspaces"
                                    className="py-6"
                                />
                            )}
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>

                {/* ── Conversations ── */}
                <SidebarGroup className="group-data-[collapsible=icon]:hidden flex-1 px-3 mt-2">
                    <SidebarGroupLabel>
                        <div className="flex items-center justify-between w-full">
                            <span>Conversations</span>
                            <button
                                onClick={handleNewChat}
                                title="New chat"
                                className="h-5 w-5 flex items-center justify-center rounded-sm hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#5A5A56] transition-colors"
                            >
                                <Plus className="h-3 w-3" />
                            </button>
                        </div>
                    </SidebarGroupLabel>
                    <SidebarGroupContent>
                        {conversationsLoading ? (
                            <SidebarMenu>
                                {[1, 2, 3].map((i) => (
                                    <SidebarMenuItem key={i}>
                                        <div className="flex items-center gap-1 px-2 py-1.5">
                                            <Skeleton className="h-3 flex-1 rounded-sm" />
                                        </div>
                                    </SidebarMenuItem>
                                ))}
                            </SidebarMenu>
                        ) : conversations.length === 0 ? (
                            <div className="px-2.5 py-1.5 text-[11px] text-[#9C9C95] italic">
                                No conversations yet
                            </div>
                        ) : (
                            <SidebarMenu>
                                {conversations.map((conv) => {
                                    const label = conversationLabel(conv);
                                    return (
                                        <SidebarMenuItem key={conv.id}>
                                            <SidebarMenuButton
                                                onClick={() =>
                                                    handleOpenConversation(
                                                        conv.id,
                                                    )
                                                }
                                                isActive={
                                                    isChatOpen &&
                                                    activeConversationId ===
                                                        conv.id
                                                }
                                                tooltip={label.slice(0, 60)}
                                                size="sm"
                                                className="group/conv"
                                            >
                                                <MessageSquare />
                                                <span className="truncate">
                                                    {label.length > 32
                                                        ? label.slice(0, 32) +
                                                          '…'
                                                        : label}
                                                </span>
                                                <div
                                                    role="button"
                                                    tabIndex={0}
                                                    onClick={(e) =>
                                                        handleDeleteConversation(
                                                            e,
                                                            conv.id,
                                                        )
                                                    }
                                                    onKeyDown={(e) => {
                                                        if (
                                                            e.key === 'Enter' ||
                                                            e.key === ' '
                                                        ) {
                                                            handleDeleteConversation(
                                                                e,
                                                                conv.id,
                                                            );
                                                        }
                                                    }}
                                                    className={`ml-auto shrink-0 transition-opacity ${
                                                        deletingConversationId ===
                                                        conv.id
                                                            ? 'opacity-100 pointer-events-none text-muted-foreground'
                                                            : 'opacity-0 group-hover/conv:opacity-100 hover:text-destructive cursor-pointer'
                                                    }`}
                                                    aria-label="Delete conversation"
                                                    aria-disabled={
                                                        deletingConversationId ===
                                                        conv.id
                                                    }
                                                >
                                                    {deletingConversationId ===
                                                    conv.id ? (
                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                    ) : (
                                                        <Trash2 className="h-3 w-3" />
                                                    )}
                                                </div>
                                            </SidebarMenuButton>
                                        </SidebarMenuItem>
                                    );
                                })}
                            </SidebarMenu>
                        )}
                    </SidebarGroupContent>
                </SidebarGroup>

                {/* ── Workspace settings section ── */}
                <SidebarGroup className="px-3 mt-auto group-data-[collapsible=icon]:px-0.5">
                    <SidebarGroupLabel className="group-data-[collapsible=icon]:hidden">
                        Admin
                    </SidebarGroupLabel>
                    <SidebarGroupContent>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    onClick={handleSettings}
                                    isActive={
                                        pathname?.startsWith(
                                            '/user/settings',
                                        ) ||
                                        pathname?.startsWith(
                                            '/organization/settings',
                                        )
                                    }
                                    tooltip="Settings"
                                    className="group-data-[collapsible=icon]:mx-auto"
                                >
                                    <Settings />
                                    <span>Settings</span>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                        </SidebarMenu>
                    </SidebarGroupContent>
                </SidebarGroup>
            </SidebarContent>

            {/* ── Footer: user profile ── */}
            <SidebarFooter className="border-t border-sidebar-border px-3 py-3 group-data-[collapsible=icon]:px-0.5">
                <div className="flex items-center gap-2.5 group-data-[collapsible=icon]:justify-center">
                    <Avatar className="h-8 w-8 rounded-full shrink-0">
                        <AvatarFallback className="rounded-full bg-gray-900 text-[11px] font-semibold text-white">
                            {userInitials}
                        </AvatarFallback>
                    </Avatar>
                    <div className="flex flex-col min-w-0 flex-1 group-data-[collapsible=icon]:hidden">
                        <span className="text-sm font-medium text-[#1A1A18] truncate leading-tight">
                            {userDisplayName}
                        </span>
                        {roleLabel && (
                            <span className="text-[11px] text-[#9C9C95] truncate leading-tight">
                                {roleLabel}
                            </span>
                        )}
                    </div>
                    <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                            <button className="h-7 w-7 flex items-center justify-center rounded-md hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#1A1A18] transition-colors shrink-0 group-data-[collapsible=icon]:hidden">
                                <MoreVertical className="h-4 w-4" />
                            </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                            side="top"
                            align="end"
                            className="w-52"
                        >
                            <DropdownMenuItem
                                className="cursor-pointer text-sm py-2"
                                onClick={() => router.push('/user/settings')}
                            >
                                <User className="mr-2 h-4 w-4" />
                                Profile Settings
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                className="cursor-pointer text-destructive focus:text-destructive text-sm py-2"
                                onClick={handleSignOut}
                            >
                                <LogOut className="mr-2 h-4 w-4" />
                                Sign Out
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                </div>
            </SidebarFooter>

            {/* Create Project Dialog */}
            {createProjectWorkspaceId && (
                <CreateProjectDialog
                    open={!!createProjectWorkspaceId}
                    onOpenChange={(open) => {
                        if (!open) setCreateProjectWorkspaceId(null);
                    }}
                    workspaceId={createProjectWorkspaceId}
                    onSuccess={async () => {
                        const wsId = createProjectWorkspaceId;
                        if (!wsId) return;
                        try {
                            const token = await getTokenRef.current();
                            if (!token) return;
                            const res = await workspaceApi.getWorkspace(
                                token,
                                wsId,
                            );
                            const ws = res.data;
                            if (ws?.workspaceProjects?.length) {
                                setWorkspaceProjects((prev) => ({
                                    ...prev,
                                    [wsId]: ws
                                        .workspaceProjects!.sort(
                                            (a, b) => a.order - b.order,
                                        )
                                        .map((wp) => wp.project),
                                }));
                            }
                            setExpandedWorkspaces((prev) => {
                                const next = new Set(prev);
                                next.add(wsId);
                                return next;
                            });
                        } catch {
                            // ignore
                        }
                    }}
                />
            )}
        </Sidebar>
    );
}
