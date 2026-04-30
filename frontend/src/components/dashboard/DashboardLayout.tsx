'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import dynamic from 'next/dynamic';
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
import { GlobalChatFab } from '@/components/chat/GlobalChatPanel';
import { TenantBrandingProvider } from '@/contexts/TenantBrandingContext';
import {
    ImpersonationProvider,
    useImpersonation,
} from '@/contexts/ImpersonationContext';
import { ImpersonationBanner } from '@/components/admin/ImpersonationBanner';
import { ThemeInjector } from '@/components/providers/ThemeInjector';
import { ErrorBoundary } from '@/components/error/ErrorBoundary';

const GlobalChatPanel = dynamic(
    () =>
        import('@/components/chat/GlobalChatPanel').then((mod) => ({
            default: mod.GlobalChatPanel,
        })),
    { ssr: false },
);

const DocumentViewerPanel = dynamic(
    () =>
        import('@/components/documents/DocumentViewerPanel').then((mod) => ({
            default: mod.DocumentViewerPanel,
        })),
    { ssr: false },
);

interface DashboardLayoutProps {
    children: React.ReactNode;
}

const CHAT_DEFAULT_WIDTH = 340;
const CHAT_MIN_WIDTH = 300;
const CHAT_MAX_WIDTH = 450;

function ResizeHandle({
    onMouseDown,
}: {
    onMouseDown: (e: React.MouseEvent) => void;
}) {
    return (
        <div
            onMouseDown={onMouseDown}
            className="shrink-0 w-px bg-gray-200 cursor-col-resize relative flex items-center justify-center group hover:bg-accent-500/30 active:bg-accent-500/40 transition-colors"
        >
            {/* Wider hit area */}
            <div className="absolute inset-y-0 -left-1.5 -right-1.5" />
            {/* Grip indicator */}
            <div className="absolute z-10 flex h-6 w-3.5 items-center justify-center rounded-sm border border-gray-200 bg-card opacity-0 group-hover:opacity-100 transition-opacity">
                <GripVertical className="h-3 w-3 text-gray-500" />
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

function DashboardShell({ children }: { children: React.ReactNode }) {
    const pathname = usePathname();
    const isExpandedChat = pathname.startsWith('/chats/');
    const { isOpen: chatOpen, closeChat } = useChatPanel();
    const { isOpen: docOpen, closeDocument } = useDocumentViewer();
    const { isImpersonating } = useImpersonation();

    useEffect(() => {
        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (chatOpen) closeChat();
                if (docOpen) closeDocument();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [chatOpen, docOpen, closeChat, closeDocument]);

    const chat = useResizable(
        CHAT_DEFAULT_WIDTH,
        CHAT_MIN_WIDTH,
        CHAT_MAX_WIDTH,
    );
    const doc = useResizable(450, 300, 750);

    return (
        <SidebarInset
            className={`min-w-0 overflow-hidden bg-background h-dvh flex flex-col ${isImpersonating ? 'pt-8' : ''}`}
        >
            <ImpersonationBanner />
            {/* Mobile sidebar trigger */}
            <div className="md:hidden fixed left-3 top-3 z-30">
                <SidebarTrigger className="h-8 w-8 text-gray-800 hover:bg-gray-100 rounded-lg backdrop-blur-sm bg-background/80" />
            </div>
            <UniversalSearch />

            {/* Desktop layout */}
            <div className="hidden md:flex flex-1 min-h-0 min-w-0 w-full overflow-hidden">
                <div className="flex-1 min-w-0 h-full overflow-auto">
                    <div className="min-w-[600px] h-full">
                        <ErrorBoundary>{children}</ErrorBoundary>
                    </div>
                </div>

                {/* Chat panel (suppressed on expanded chat route) */}
                {chatOpen && !isExpandedChat && (
                    <>
                        <ResizeHandle onMouseDown={chat.onResizeStart} />
                        <div
                            className="shrink-0 h-full overflow-hidden"
                            style={{ width: chat.width }}
                        >
                            <ErrorBoundary>
                                <GlobalChatPanel />
                            </ErrorBoundary>
                        </div>
                    </>
                )}

                {/* Document viewer panel */}
                {docOpen && (
                    <>
                        <ResizeHandle onMouseDown={doc.onResizeStart} />
                        <div
                            className="shrink-0 h-full overflow-hidden"
                            style={{ width: doc.width }}
                        >
                            <ErrorBoundary>
                                <DocumentViewerPanel />
                            </ErrorBoundary>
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
                <div className="md:hidden fixed inset-0 z-50 bg-background">
                    <ErrorBoundary>
                        <DocumentViewerPanel />
                    </ErrorBoundary>
                </div>
            )}

            {/* Mobile: full-screen overlay when chat is open (higher z than doc) */}
            {chatOpen && !isExpandedChat && (
                <div className="md:hidden fixed inset-0 z-[51] bg-background">
                    <ErrorBoundary>
                        <GlobalChatPanel />
                    </ErrorBoundary>
                </div>
            )}
        </SidebarInset>
    );
}

/** Hides the chat FAB when on the expanded chat page. */
function ChatFabGuard() {
    const pathname = usePathname();
    if (pathname.startsWith('/chats/')) return null;
    return <GlobalChatFab />;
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
                                    <DashboardShell>{children}</DashboardShell>
                                    <ChatFabGuard />
                                </SidebarRefreshProvider>
                            </SidebarProvider>
                        </DocumentViewerProvider>
                    </TenantBrandingProvider>
                </ImpersonationProvider>
            </ChatPanelProvider>
        </KnockClientProvider>
    );
}
