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
    BookOpen,
    Folder,
    ChevronRight,
    LayoutList,
    GripVertical,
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
    chatApi,
    getOwnerDisplayName,
    type ChatConversation,
    type SidebarItem,
    type SidebarProjectItem,
    type SidebarWorkspaceItem,
    type SidebarProject,
} from '@/lib/api';
import { sidebarApi } from '@/lib/api/sidebar';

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
    const style: React.CSSProperties = {
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        position: 'relative' as const,
        ...(isDragging && {
            scale: '1.02',
            boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
            borderRadius: '6px',
            background: 'var(--sidebar)',
        }),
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
    const style: React.CSSProperties = {
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 10 : undefined,
        position: 'relative' as const,
        ...(isDragging && {
            scale: '1.02',
            boxShadow: '0 2px 8px rgba(0,0,0,0.12)',
            borderRadius: '6px',
            background: 'var(--sidebar)',
        }),
    };
    return (
        <div ref={setNodeRef} style={style} {...attributes} {...listeners}>
            {children(isDragging)}
        </div>
    );
}

/** Wrapper that makes a workspace's project list a droppable target for cross-container moves */
function DroppableWorkspaceProjects({
    workspaceId,
    children,
}: {
    workspaceId: string;
    children: React.ReactNode;
}) {
    const { setNodeRef, isOver } = useDroppable({
        id: `drop-ws-${workspaceId}`,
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

    // ── Sidebar state ────────────────────────────────────────────────────
    const [sidebarItems, setSidebarItems] = useState<SidebarItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
        new Set(),
    );
    const [createProjectTarget, setCreateProjectTarget] = useState<
        string | 'top-level' | null
    >(null);
    const [conversations, setConversations] = useState<ChatConversation[]>([]);
    const [conversationsLoading, setConversationsLoading] = useState(true);
    const [deletingConversationId, setDeletingConversationId] = useState<
        string | null
    >(null);

    // ── Sortable IDs for top-level items ────────────────────────────────
    const topLevelIds = useMemo(
        () =>
            sidebarItems.map((item) =>
                item.type === 'workspace'
                    ? `ws-${item.workspace.id}`
                    : `tp-${item.workspaceProjectId}`,
            ),
        [sidebarItems],
    );

    const sensors = useSensors(
        useSensor(PointerSensor, {
            activationConstraint: { distance: 6 },
        }),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );

    // ── Fetch sidebar data ──────────────────────────────────────────────
    useEffect(() => {
        const fetchData = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;

                const response = await sidebarApi.getItems(token);
                const items = response.data || [];
                setSidebarItems(items);

                // Auto-expand workspace if URL matches
                for (const item of items) {
                    if (
                        item.type === 'workspace' &&
                        pathname?.includes(`/workspaces/${item.workspace.id}`)
                    ) {
                        setExpandedWorkspaces((prev) => {
                            const next = new Set(prev);
                            next.add(item.workspace.id);
                            return next;
                        });
                    }
                }
            } catch (error) {
                console.error('Failed to fetch sidebar:', error);
            } finally {
                setLoading(false);
            }
        };

        fetchData();
    }, [refreshTrigger]);

    // ── Chat panel ──────────────────────────────────────────────────────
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

    // ── Workspace helpers ───────────────────────────────────────────────
    const handleWorkspaceClick = (workspaceId: string) =>
        router.push(`/workspaces/${workspaceId}`);

    const handleToggleWorkspace = (workspaceId: string) => {
        setExpandedWorkspaces((prev) => {
            const next = new Set(prev);
            if (next.has(workspaceId)) next.delete(workspaceId);
            else next.add(workspaceId);
            return next;
        });
    };

    // ── Drag-and-drop ───────────────────────────────────────────────────
    const handleDragEnd = useCallback(
        async (event: DragEndEvent) => {
            const { active, over } = event;
            if (!over || active.id === over.id) return;

            const aid = active.id as string;
            const oid = over.id as string;

            const isTopLevelActive =
                aid.startsWith('ws-') || aid.startsWith('tp-');
            const isTopLevelOver =
                oid.startsWith('ws-') || oid.startsWith('tp-');
            const isWsProjectActive = aid.startsWith('wp-');
            const isWsProjectOver = oid.startsWith('wp-');
            const isWsDropTarget = oid.startsWith('drop-ws-');

            // ── Case 1: Top-level reorder ──
            if (isTopLevelActive && isTopLevelOver) {
                let newItems: SidebarItem[] = [];
                setSidebarItems((prev) => {
                    const oldIdx = topLevelIds.indexOf(aid);
                    const newIdx = topLevelIds.indexOf(oid);
                    if (oldIdx === -1 || newIdx === -1) return prev;
                    newItems = arrayMove(prev, oldIdx, newIdx);
                    return newItems;
                });
                try {
                    const token = await getTokenRef.current();
                    if (!token || !newItems.length) return;
                    await sidebarApi.reorderTopLevel(
                        token,
                        newItems.map((item, idx) => ({
                            type: item.type,
                            id:
                                item.type === 'workspace'
                                    ? item.workspace.id
                                    : item.workspaceProjectId,
                            order: idx,
                        })),
                    );
                } catch {
                    /* silent */
                }
                return;
            }

            // ── Case 2: Within-workspace reorder ──
            if (isWsProjectActive && isWsProjectOver) {
                const activeWpId = aid.slice(3);
                const overWpId = oid.slice(3);

                let wsId: string | null = null;
                for (const item of sidebarItems) {
                    if (item.type !== 'workspace') continue;
                    const hasA = item.workspace.projects.some(
                        (p) => p.workspaceProjectId === activeWpId,
                    );
                    const hasO = item.workspace.projects.some(
                        (p) => p.workspaceProjectId === overWpId,
                    );
                    if (hasA && hasO) {
                        wsId = item.workspace.id;
                        break;
                    }
                }

                if (wsId) {
                    const targetWsId = wsId;
                    let newProjects: SidebarProject[] = [];
                    setSidebarItems((prev) =>
                        prev.map((item) => {
                            if (
                                item.type !== 'workspace' ||
                                item.workspace.id !== targetWsId
                            )
                                return item;
                            const projs = item.workspace.projects;
                            const oi = projs.findIndex(
                                (p) => p.workspaceProjectId === activeWpId,
                            );
                            const ni = projs.findIndex(
                                (p) => p.workspaceProjectId === overWpId,
                            );
                            if (oi === -1 || ni === -1) return item;
                            newProjects = arrayMove(projs, oi, ni);
                            return {
                                ...item,
                                workspace: {
                                    ...item.workspace,
                                    projects: newProjects,
                                },
                            };
                        }),
                    );
                    try {
                        const token = await getTokenRef.current();
                        if (!token || !newProjects.length) return;
                        await sidebarApi.reorderWorkspaceProjects(
                            token,
                            targetWsId,
                            newProjects.map((p, idx) => ({
                                projectId: p.project.id,
                                order: idx,
                            })),
                        );
                    } catch {
                        /* silent */
                    }
                    return;
                }
            }

            // ── Case 3: Cross-container move — project dropped into a workspace ──
            if ((isTopLevelActive || isWsProjectActive) && isWsDropTarget) {
                const targetWsId = oid.slice(8); // 'drop-ws-'.length = 8
                let projectId: string | null = null;
                let sourceWsId: string | null = null;

                if (aid.startsWith('tp-')) {
                    const wpId = aid.slice(3);
                    const item = sidebarItems.find(
                        (i) =>
                            i.type === 'project' &&
                            i.workspaceProjectId === wpId,
                    ) as SidebarProjectItem | undefined;
                    projectId = item?.project.id ?? null;
                    sourceWsId = null;
                } else if (aid.startsWith('wp-')) {
                    const wpId = aid.slice(3);
                    for (const item of sidebarItems) {
                        if (item.type !== 'workspace') continue;
                        const proj = item.workspace.projects.find(
                            (p) => p.workspaceProjectId === wpId,
                        );
                        if (proj) {
                            sourceWsId = item.workspace.id;
                            projectId = proj.project.id;
                            break;
                        }
                    }
                }

                if (!projectId || sourceWsId === targetWsId) return;

                try {
                    const token = await getTokenRef.current();
                    if (!token) return;
                    const wsItem = sidebarItems.find(
                        (i) =>
                            i.type === 'workspace' &&
                            i.workspace.id === targetWsId,
                    ) as SidebarWorkspaceItem | undefined;
                    const targetOrder = wsItem?.workspace.projects.length ?? 0;
                    await sidebarApi.moveProject(
                        token,
                        projectId,
                        sourceWsId,
                        targetWsId,
                        targetOrder,
                    );
                    const response = await sidebarApi.getItems(token);
                    setSidebarItems(response.data || []);
                } catch {
                    /* silent */
                }
                return;
            }

            // ── Case 4: Workspace project moved to top-level ──
            if (isWsProjectActive && isTopLevelOver) {
                const wpId = aid.slice(3);
                let projectId: string | null = null;
                let sourceWsId: string | null = null;

                for (const item of sidebarItems) {
                    if (item.type !== 'workspace') continue;
                    const proj = item.workspace.projects.find(
                        (p) => p.workspaceProjectId === wpId,
                    );
                    if (proj) {
                        sourceWsId = item.workspace.id;
                        projectId = proj.project.id;
                        break;
                    }
                }

                if (!projectId || !sourceWsId) return;

                try {
                    const token = await getTokenRef.current();
                    if (!token) return;
                    await sidebarApi.moveProject(
                        token,
                        projectId,
                        sourceWsId,
                        null,
                        sidebarItems.length,
                    );
                    const response = await sidebarApi.getItems(token);
                    setSidebarItems(response.data || []);
                } catch {
                    /* silent */
                }
            }
        },
        [sidebarItems, topLevelIds, getTokenRef],
    );

    // ── Navigation ──────────────────────────────────────────────────────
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
        {
            icon: BookOpen,
            label: 'Tax Library',
            onClick: () => router.push('/tax-library'),
            isActive: pathname === '/tax-library',
        },
    ];

    /* ------------------------------------------------------------------ */
    /*  Render a workspace sidebar item                                    */
    /* ------------------------------------------------------------------ */

    const renderWorkspaceItem = (wsItem: SidebarWorkspaceItem) => {
        const ws = wsItem.workspace;
        const isExpanded = expandedWorkspaces.has(ws.id);
        const isWorkspaceActive = pathname?.includes(`/workspaces/${ws.id}`);
        const projects = ws.projects;

        return (
            <SortableWorkspaceItem key={`ws-${ws.id}`} id={`ws-${ws.id}`}>
                {() => (
                    <>
                        <SidebarMenuItem>
                            <div className="flex items-center gap-0 group/ws cursor-grab active:cursor-grabbing">
                                <div className="shrink-0 h-7 w-4 flex items-center justify-center opacity-0 group-hover/ws:opacity-100 transition-opacity text-[#9C9C95]">
                                    <GripVertical className="h-3 w-3" />
                                </div>
                                <SidebarMenuButton
                                    onClick={() => handleWorkspaceClick(ws.id)}
                                    isActive={!!isWorkspaceActive}
                                    className="flex-1 min-w-0"
                                >
                                    <Folder />
                                    <span className="truncate tracking-tight leading-tight">
                                        {ws.name}
                                    </span>
                                </SidebarMenuButton>
                                {!isGuest && (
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
                                                    setCreateProjectTarget(
                                                        ws.id,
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
                                    onClick={() => handleToggleWorkspace(ws.id)}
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
                                {projects.length > 0 ? (
                                    <DroppableWorkspaceProjects
                                        workspaceId={ws.id}
                                    >
                                        <SortableContext
                                            items={projects.map(
                                                (p) =>
                                                    `wp-${p.workspaceProjectId}`,
                                            )}
                                            strategy={
                                                verticalListSortingStrategy
                                            }
                                        >
                                            {projects.map((sp) => (
                                                <SortableProjectItem
                                                    key={`wp-${sp.workspaceProjectId}`}
                                                    id={`wp-${sp.workspaceProjectId}`}
                                                >
                                                    {() => (
                                                        <SidebarMenuItem>
                                                            <div className="flex items-center group/proj cursor-grab active:cursor-grabbing">
                                                                <div className="shrink-0 h-7 w-4 flex items-center justify-center opacity-0 group-hover/proj:opacity-100 transition-opacity text-[#9C9C95]">
                                                                    <GripVertical className="h-3 w-3" />
                                                                </div>
                                                                <SidebarMenuButton
                                                                    onClick={() =>
                                                                        router.push(
                                                                            `/projects/${sp.project.slug ?? sp.project.id}`,
                                                                        )
                                                                    }
                                                                    size="sm"
                                                                    className="pl-5 flex-1"
                                                                >
                                                                    <LayoutList />
                                                                    <div className="flex flex-col min-w-0">
                                                                        <span className="truncate">
                                                                            {
                                                                                sp
                                                                                    .project
                                                                                    .name
                                                                            }
                                                                        </span>
                                                                        {sp.isShared &&
                                                                            sp
                                                                                .project
                                                                                .createdBy && (
                                                                                <span className="text-[10px] text-sidebar-foreground/40 truncate leading-tight">
                                                                                    {getOwnerDisplayName(
                                                                                        sp
                                                                                            .project
                                                                                            .createdBy,
                                                                                    )}
                                                                                </span>
                                                                            )}
                                                                    </div>
                                                                </SidebarMenuButton>
                                                            </div>
                                                        </SidebarMenuItem>
                                                    )}
                                                </SortableProjectItem>
                                            ))}
                                        </SortableContext>
                                    </DroppableWorkspaceProjects>
                                ) : (
                                    <DroppableWorkspaceProjects
                                        workspaceId={ws.id}
                                    >
                                        <SidebarMenuItem>
                                            <div className="pl-9 py-1 text-[11px] text-[#9C9C95] italic">
                                                No projects
                                            </div>
                                        </SidebarMenuItem>
                                    </DroppableWorkspaceProjects>
                                )}
                                {!isGuest && (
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
                                                        setCreateProjectTarget(
                                                            ws.id,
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
            </SortableWorkspaceItem>
        );
    };

    /* ------------------------------------------------------------------ */
    /*  Render a top-level project sidebar item                            */
    /* ------------------------------------------------------------------ */

    const renderProjectItem = (projItem: SidebarProjectItem) => {
        const project = projItem.project;
        const isActive = pathname?.includes(
            `/projects/${project.slug ?? project.id}`,
        );

        return (
            <SortableProjectItem
                key={`tp-${projItem.workspaceProjectId}`}
                id={`tp-${projItem.workspaceProjectId}`}
            >
                {() => (
                    <SidebarMenuItem>
                        <div className="flex items-center group/proj cursor-grab active:cursor-grabbing">
                            <div className="shrink-0 h-7 w-4 flex items-center justify-center opacity-0 group-hover/proj:opacity-100 transition-opacity text-[#9C9C95]">
                                <GripVertical className="h-3 w-3" />
                            </div>
                            <SidebarMenuButton
                                onClick={() =>
                                    router.push(
                                        `/projects/${project.slug ?? project.id}`,
                                    )
                                }
                                isActive={!!isActive}
                                className="flex-1 min-w-0"
                            >
                                <LayoutList />
                                <div className="flex flex-col min-w-0">
                                    <span className="truncate tracking-tight leading-tight">
                                        {project.name}
                                    </span>
                                    {projItem.isShared && project.createdBy && (
                                        <span className="text-[10px] text-sidebar-foreground/40 truncate leading-tight">
                                            {getOwnerDisplayName(
                                                project.createdBy,
                                            )}
                                        </span>
                                    )}
                                </div>
                            </SidebarMenuButton>
                        </div>
                    </SidebarMenuItem>
                )}
            </SortableProjectItem>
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

                {/* ── Projects/Chats icon shortcut (collapsed mode only) ── */}
                <SidebarGroup className="hidden group-data-[collapsible=icon]:block px-0.5 mt-2">
                    <SidebarGroupContent>
                        <SidebarMenu>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    onClick={() => router.push('/home')}
                                    tooltip="Projects"
                                    className="group-data-[collapsible=icon]:mx-auto"
                                >
                                    <LayoutList />
                                    <span>Projects</span>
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

                {/* ── Projects (unified sidebar — expanded mode) ── */}
                <SidebarGroup className="group-data-[collapsible=icon]:hidden px-3 mt-2">
                    <SidebarGroupLabel>
                        <div className="flex items-center justify-between w-full">
                            <button
                                onClick={() => router.push('/home')}
                                className="hover:text-[#5A5A56] transition-colors text-[inherit] uppercase tracking-[inherit] font-[inherit]"
                            >
                                Projects
                            </button>
                            {!isGuest && (
                                <button
                                    onClick={() =>
                                        setCreateProjectTarget('top-level')
                                    }
                                    title="New project"
                                    className="h-5 w-5 flex items-center justify-center rounded-sm hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#5A5A56] transition-colors"
                                >
                                    <Plus className="h-3 w-3" />
                                </button>
                            )}
                        </div>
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
                            ) : sidebarItems.length > 0 ? (
                                <DndContext
                                    sensors={sensors}
                                    collisionDetection={closestCenter}
                                    onDragEnd={handleDragEnd}
                                >
                                    <SortableContext
                                        items={topLevelIds}
                                        strategy={verticalListSortingStrategy}
                                    >
                                        {sidebarItems.map((item) =>
                                            item.type === 'workspace'
                                                ? renderWorkspaceItem(item)
                                                : renderProjectItem(item),
                                        )}
                                    </SortableContext>

                                    <DragOverlay dropAnimation={null} />
                                </DndContext>
                            ) : (
                                <Empty
                                    icon={<LayoutList className="h-5 w-5" />}
                                    title="No projects"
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
                                                          '...'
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

                {/* ── Settings section ── */}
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
            {createProjectTarget && (
                <CreateProjectDialog
                    open={!!createProjectTarget}
                    onOpenChange={(open) => {
                        if (!open) setCreateProjectTarget(null);
                    }}
                    workspaceId={
                        createProjectTarget !== 'top-level'
                            ? createProjectTarget
                            : undefined
                    }
                    onSuccess={async () => {
                        try {
                            const token = await getTokenRef.current();
                            if (!token) return;
                            const response = await sidebarApi.getItems(token);
                            setSidebarItems(response.data || []);
                            // Auto-expand workspace if project was created in one
                            if (
                                createProjectTarget &&
                                createProjectTarget !== 'top-level'
                            ) {
                                setExpandedWorkspaces((prev) => {
                                    const next = new Set(prev);
                                    next.add(createProjectTarget);
                                    return next;
                                });
                            }
                        } catch {
                            // ignore
                        }
                    }}
                />
            )}
        </Sidebar>
    );
}
