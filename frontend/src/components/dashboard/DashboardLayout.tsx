'use client';

import { useState, useRef, useCallback } from 'react';
import { GripVertical } from 'lucide-react';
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
    DocumentViewerProvider,
    useDocumentViewer,
} from '@/contexts/DocumentViewerContext';
import {
    GlobalChatFab,
    GlobalChatPanel,
} from '@/components/chat/GlobalChatPanel';
import { TenantBrandingProvider } from '@/contexts/TenantBrandingContext';
import {
    ImpersonationProvider,
    useImpersonation,
} from '@/contexts/ImpersonationContext';
import { ImpersonationBanner } from '@/components/admin/ImpersonationBanner';
import { ThemeInjector } from '@/components/providers/ThemeInjector';
import { DocumentViewerPanel } from '@/components/documents/DocumentViewerPanel';

interface DashboardLayoutProps {
    children: React.ReactNode;
}

const CHAT_DEFAULT_WIDTH = 380;
const CHAT_MIN_WIDTH = 320;
const CHAT_MAX_WIDTH = 600;

function ResizeHandle({
    onMouseDown,
}: {
    onMouseDown: (e: React.MouseEvent) => void;
}) {
    return (
        <div
            onMouseDown={onMouseDown}
            className="shrink-0 w-px bg-dashboard-border cursor-col-resize relative flex items-center justify-center group hover:bg-[var(--accent)]/30 active:bg-[var(--accent)]/40 transition-colors"
        >
            {/* Wider hit area */}
            <div className="absolute inset-y-0 -left-1.5 -right-1.5" />
            {/* Grip indicator */}
            <div className="absolute z-10 flex h-6 w-3.5 items-center justify-center rounded-sm border border-dashboard-border bg-[var(--surface-raised)] opacity-0 group-hover:opacity-100 transition-opacity">
                <GripVertical className="h-3 w-3 text-dashboard-text-muted" />
            </div>
        </div>
    );
}

function useResizable(
    defaultWidth: number,
    minWidth: number,
    maxWidth: number,
) {
    const [width, setWidth] = useState(defaultWidth);
    const isDraggingRef = useRef(false);

    const onResizeStart = useCallback(
        (e: React.MouseEvent) => {
            e.preventDefault();
            isDraggingRef.current = true;
            const startX = e.clientX;
            const startWidth = width;

            document.body.style.cursor = 'col-resize';
            document.body.style.userSelect = 'none';

            const onMouseMove = (ev: MouseEvent) => {
                const delta = startX - ev.clientX;
                setWidth(
                    Math.max(minWidth, Math.min(maxWidth, startWidth + delta)),
                );
            };

            const onMouseUp = () => {
                isDraggingRef.current = false;
                document.body.style.cursor = '';
                document.body.style.userSelect = '';
                document.removeEventListener('mousemove', onMouseMove);
                document.removeEventListener('mouseup', onMouseUp);
            };

            document.addEventListener('mousemove', onMouseMove);
            document.addEventListener('mouseup', onMouseUp);
        },
        [width, minWidth, maxWidth],
    );

    return { width, onResizeStart };
}

function DashboardContent({ children }: { children: React.ReactNode }) {
    const { isOpen: chatOpen } = useChatPanel();
    const { isOpen: docOpen } = useDocumentViewer();
    const { isImpersonating } = useImpersonation();

    const chat = useResizable(
        CHAT_DEFAULT_WIDTH,
        CHAT_MIN_WIDTH,
        CHAT_MAX_WIDTH,
    );
    const doc = useResizable(600, 400, 1000);

    return (
        <SidebarInset
            className={`min-w-0 overflow-hidden bg-dashboard-bg h-svh flex flex-col ${isImpersonating ? 'pt-8' : ''}`}
        >
            <ImpersonationBanner />
            {/* Mobile sidebar trigger */}
            <div className="md:hidden fixed left-3 top-3 z-40">
                <SidebarTrigger className="h-8 w-8 text-dashboard-text-primary hover:bg-accent-hover rounded-lg" />
            </div>
            <UniversalSearch />

            {/* Desktop layout */}
            <div className="hidden md:flex flex-1 min-h-0 min-w-0 w-full overflow-hidden">
                <div className="flex-1 min-w-0 h-full overflow-auto">
                    {children}
                </div>

                {/* Document viewer panel */}
                {docOpen && (
                    <>
                        <ResizeHandle onMouseDown={doc.onResizeStart} />
                        <div
                            className="shrink-0 h-full"
                            style={{ width: doc.width }}
                        >
                            <DocumentViewerPanel />
                        </div>
                    </>
                )}

                {/* Chat panel */}
                {chatOpen && (
                    <>
                        <ResizeHandle onMouseDown={chat.onResizeStart} />
                        <div
                            className="shrink-0 h-full"
                            style={{ width: chat.width }}
                        >
                            <GlobalChatPanel />
                        </div>
                    </>
                )}
            </div>

            {/* Mobile: main content always full width */}
            <div className="md:hidden flex-1 min-h-0 overflow-auto">
                {children}
            </div>

            {/* Mobile: full-screen overlay when document viewer is open */}
            {docOpen && (
                <div className="md:hidden fixed inset-0 z-50">
                    <DocumentViewerPanel />
                </div>
            )}

            {/* Mobile: full-screen overlay when chat is open */}
            {chatOpen && (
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
                <ImpersonationProvider>
                    <TenantBrandingProvider>
                        <ThemeInjector />
                        <DocumentViewerProvider>
                            <SidebarProvider>
                                <SidebarRefreshProvider>
                                    <AppSidebar />
                                    <DashboardContent>
                                        {children}
                                    </DashboardContent>
                                    <GlobalChatFab />
                                </SidebarRefreshProvider>
                            </SidebarProvider>
                        </DocumentViewerProvider>
                    </TenantBrandingProvider>
                </ImpersonationProvider>
            </ChatPanelProvider>
        </KnockClientProvider>
    );
}
