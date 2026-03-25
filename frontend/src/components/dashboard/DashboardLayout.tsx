'use client';

import { useRef, useEffect } from 'react';
import { AppSidebar } from '@/components/assistant/AppSidebar';
import {
    SidebarProvider,
    SidebarInset,
    SidebarTrigger,
} from '@/components/ui/sidebar';
import { SidebarRefreshProvider } from '@/contexts/SidebarContext';
import { KnockClientProvider } from '@/components/providers/KnockClientProvider';
import { UniversalSearch } from '@/components/search/UniversalSearch';
import { ChatPanelProvider, useChatPanel } from '@/contexts/ChatPanelContext';
import {
    GlobalChatFab,
    GlobalChatPanel,
} from '@/components/chat/GlobalChatPanel';
import {
    ResizablePanelGroup,
    ResizablePanel,
    ResizableHandle,
} from '@/components/ui/resizable';
import type { PanelImperativeHandle } from 'react-resizable-panels';

interface DashboardLayoutProps {
    children: React.ReactNode;
}

function DashboardContent({ children }: { children: React.ReactNode }) {
    const { isOpen } = useChatPanel();
    const chatPanelRef = useRef<PanelImperativeHandle | null>(null);

    // Expand or collapse the chat panel when isOpen changes
    useEffect(() => {
        const panel = chatPanelRef.current;
        if (!panel) return;

        if (isOpen) {
            panel.expand();
        } else {
            panel.collapse();
        }
    }, [isOpen]);

    return (
        <SidebarInset className="min-w-0 overflow-hidden bg-dashboard-bg h-svh flex flex-col">
            {/* Mobile sidebar trigger */}
            <div className="md:hidden fixed left-3 top-3 z-40">
                <SidebarTrigger className="h-8 w-8 text-dashboard-text-primary hover:bg-accent-hover rounded-lg" />
            </div>
            <UniversalSearch />

            {/* Desktop: resizable panel layout */}
            <div className="hidden md:flex flex-1 min-h-0 min-w-0 w-full overflow-hidden">
                <ResizablePanelGroup orientation="horizontal">
                    <ResizablePanel defaultSize={70} minSize={40}>
                        <div className="h-full overflow-auto">{children}</div>
                    </ResizablePanel>

                    <ResizableHandle
                        withHandle
                        className={
                            isOpen
                                ? 'hover:bg-[var(--accent)]/10 active:bg-[var(--accent)]/20 transition-colors data-[resize-handle-state=drag]:bg-[var(--accent)]/20'
                                : 'hidden'
                        }
                        disabled={!isOpen}
                    />

                    <ResizablePanel
                        panelRef={chatPanelRef}
                        defaultSize={30}
                        minSize={20}
                        maxSize={60}
                        collapsible
                        collapsedSize={0}
                    >
                        {isOpen && <GlobalChatPanel />}
                    </ResizablePanel>
                </ResizablePanelGroup>
            </div>

            {/* Mobile: main content always full width */}
            <div className="md:hidden flex-1 min-h-0 overflow-auto">
                {children}
            </div>

            {/* Mobile: full-screen overlay when chat is open */}
            {isOpen && (
                <div className="md:hidden fixed inset-0 z-50">
                    <GlobalChatPanel />
                </div>
            )}
        </SidebarInset>
    );
}

export function DashboardLayout({ children }: DashboardLayoutProps) {
    return (
        <KnockClientProvider>
            <ChatPanelProvider>
                <SidebarProvider>
                    <SidebarRefreshProvider>
                        <AppSidebar />
                        <DashboardContent>{children}</DashboardContent>
                        <GlobalChatFab />
                    </SidebarRefreshProvider>
                </SidebarProvider>
            </ChatPanelProvider>
        </KnockClientProvider>
    );
}
