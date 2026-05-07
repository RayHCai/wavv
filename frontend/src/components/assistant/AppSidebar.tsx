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
import { CollapsibleSidebarSection } from '@/components/assistant/CollapsibleSidebarSection';

import {
    Plus,
    Settings,
    LogOut,
    User,
    Home,
    BookOpen,
    LayoutList,
    GripVertical,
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
    type ChatConversation,
    type SidebarItem,
    type SidebarProjectItem,
} from '@/lib/api';
import { sidebarApi } from '@/lib/api/sidebar';

function filterActiveProjects(items: SidebarItem[]): SidebarItem[] {
    return items.filter((item) => !item.project.isArchived);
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
    const [createProjectOpen, setCreateProjectOpen] = useState(false);
    const [conversations, setConversations] = useState<ChatConversation[]>([]);
    const [conversationsLoading, setConversationsLoading] = useState(true);
    const [deletingConversationId, setDeletingConversationId] = useState<
        string | null
    >(null);

    // ── Sortable IDs for top-level items ────────────────────────────────
    const topLevelIds = useMemo(
        () => sidebarItems.map((item) => `tp-${item.membershipId}`),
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
                setSidebarItems(filterActiveProjects(response.data || []));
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

    // ── Drag-and-drop ───────────────────────────────────────────────────
    const handleDragEnd = useCallback(
        async (event: DragEndEvent) => {
            const { active, over } = event;
            if (!over || active.id === over.id) return;

            const aid = active.id as string;
            const oid = over.id as string;

            if (!aid.startsWith('tp-') || !oid.startsWith('tp-')) return;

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
                        id: item.membershipId,
                        order: idx,
                    })),
                );
            } catch {
                /* silent */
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
            icon: BookOpen,
            label: 'Tax Library',
            onClick: () => router.push('/tax-library'),
            isActive: pathname === '/tax-library',
        },
    ];

    /* ------------------------------------------------------------------ */
    /*  Render a project sidebar item                                      */
    /* ------------------------------------------------------------------ */

    const renderProjectItem = (projItem: SidebarProjectItem) => {
        const project = projItem.project;
        const isActive = pathname?.includes(
            `/projects/${project.slug ?? project.id}`,
        );
        const createdBy = project.createdBy;
        const ownerName = createdBy
            ? [createdBy.firstName, createdBy.lastName]
                  .filter(Boolean)
                  .join(' ') || createdBy.email
            : '';

        return (
            <SortableProjectItem
                key={`tp-${projItem.membershipId}`}
                id={`tp-${projItem.membershipId}`}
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
                                    {projItem.isShared && ownerName && (
                                        <span className="text-[10px] text-sidebar-foreground/40 truncate leading-tight">
                                            {ownerName}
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
                                    onClick={() => router.push('/all-projects')}
                                    tooltip="All Projects"
                                    className="group-data-[collapsible=icon]:mx-auto"
                                >
                                    <LayoutList />
                                    <span>Projects</span>
                                </SidebarMenuButton>
                            </SidebarMenuItem>
                            <SidebarMenuItem>
                                <SidebarMenuButton
                                    onClick={() => router.push('/chats')}
                                    tooltip="Conversations"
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
                <CollapsibleSidebarSection
                    label="Projects"
                    onLabelClick={() => router.push('/all-projects')}
                    labelTitle="View all projects"
                    className="group-data-[collapsible=icon]:hidden px-3 mt-2"
                    actions={
                        !isGuest ? (
                            <button
                                onClick={() => setCreateProjectOpen(true)}
                                title="New project"
                                className="h-5 w-5 flex items-center justify-center rounded-sm hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#5A5A56] transition-colors"
                            >
                                <Plus className="h-3 w-3" />
                            </button>
                        ) : undefined
                    }
                >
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
                                        renderProjectItem(item),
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
                </CollapsibleSidebarSection>

                {/* ── Conversations ── */}
                <CollapsibleSidebarSection
                    label="Conversations"
                    onLabelClick={() => router.push('/chats')}
                    labelTitle="View all conversations"
                    className="group-data-[collapsible=icon]:hidden flex-1 px-3 mt-2"
                    actions={
                        <button
                            onClick={handleNewChat}
                            title="New chat"
                            className="h-5 w-5 flex items-center justify-center rounded-sm hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#5A5A56] transition-colors"
                        >
                            <Plus className="h-3 w-3" />
                        </button>
                    }
                >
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
                            {conversations.slice(0, 5).map((conv) => {
                                const label = conversationLabel(conv);
                                return (
                                    <SidebarMenuItem key={conv.id}>
                                        <SidebarMenuButton
                                            onClick={() =>
                                                handleOpenConversation(conv.id)
                                            }
                                            isActive={
                                                isChatOpen &&
                                                activeConversationId === conv.id
                                            }
                                            tooltip={label.slice(0, 60)}
                                            size="sm"
                                            className="group/conv"
                                        >
                                            <MessageSquare />
                                            <span className="truncate">
                                                {label.length > 32
                                                    ? label.slice(0, 32) + '...'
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
                </CollapsibleSidebarSection>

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
            <CreateProjectDialog
                open={createProjectOpen}
                onOpenChange={setCreateProjectOpen}
                onSuccess={async () => {
                    try {
                        const token = await getTokenRef.current();
                        if (!token) return;
                        const response = await sidebarApi.getItems(token);
                        setSidebarItems(
                            filterActiveProjects(response.data || []),
                        );
                    } catch {
                        // ignore
                    }
                }}
            />
        </Sidebar>
    );
}
