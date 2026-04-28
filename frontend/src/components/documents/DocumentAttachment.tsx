'use client';

import { useState, useRef, useCallback, useEffect } from 'react';
import { useAuth } from '@clerk/nextjs';
import {
    FileText,
    Upload,
    Search,
    X,
    Paperclip,
    FileUp,
    Loader2,
    Check,
} from 'lucide-react';
import { toast } from 'sonner';
import { documentApi, type DocumentSearchResult } from '@/lib/api';
import { useUser } from '@/contexts/UserContext';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

export interface AttachedDocument {
    id: string;
    filename: string;
    originalName: string;
    mimeType: string;
    filesize: number;
}

interface DocumentAttachmentProps {
    /** Currently attached documents */
    attachedDocuments: AttachedDocument[];
    /** Called when a document is attached (either searched or newly uploaded) */
    onAttach: (doc: AttachedDocument) => void;
    /** Called when a document is removed */
    onRemove: (documentId: string) => void;
    /** Whether to show the attached documents list below the trigger */
    showAttachedList?: boolean;
    /** Custom trigger element. If not provided, uses default button */
    trigger?: React.ReactNode;
    /** Additional class name for the root */
    className?: string;
    /** Disable the component */
    disabled?: boolean;
}

const PAGE_SIZE = 20;

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(mimeType: string) {
    if (mimeType.startsWith('image/')) return FileText;
    if (mimeType.includes('pdf')) return FileText;
    if (mimeType.includes('spreadsheet') || mimeType.includes('excel'))
        return FileText;
    return FileText;
}

export function DocumentAttachment({
    attachedDocuments,
    onAttach,
    onRemove,
    showAttachedList = true,
    trigger,
    className,
    disabled = false,
}: DocumentAttachmentProps) {
    const { getToken } = useAuth();
    const { user } = useUser();
    const [open, setOpen] = useState(false);
    const [activeTab, setActiveTab] = useState<string>('search');

    // Search state
    const [searchQuery, setSearchQuery] = useState('');
    const [searchResults, setSearchResults] = useState<DocumentSearchResult[]>(
        [],
    );
    const [isSearching, setIsSearching] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [hasMore, setHasMore] = useState(true);
    const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);

    // Upload state
    const [isUploading, setIsUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const attachedIds = new Set(attachedDocuments.map((d) => d.id));

    // Search (initial page)
    const performSearch = useCallback(
        async (query: string) => {
            setIsSearching(true);
            setHasMore(true);
            try {
                const token = await getToken();
                if (!token) return;
                const response = await documentApi.search(
                    token,
                    query,
                    PAGE_SIZE,
                    0,
                );
                if (response.data) {
                    setSearchResults(response.data);
                    setHasMore(response.data.length >= PAGE_SIZE);
                } else {
                    setSearchResults([]);
                    setHasMore(false);
                }
            } catch {
                // Silently fail search
            } finally {
                setIsSearching(false);
            }
        },
        [getToken],
    );

    // Load more (next page)
    const loadMore = useCallback(async () => {
        if (isLoadingMore || !hasMore) return;
        setIsLoadingMore(true);
        try {
            const token = await getToken();
            if (!token) return;
            const response = await documentApi.search(
                token,
                searchQuery,
                PAGE_SIZE,
                searchResults.length,
            );
            if (response.data) {
                setSearchResults((prev) => [...prev, ...response.data!]);
                setHasMore(response.data.length >= PAGE_SIZE);
            } else {
                setHasMore(false);
            }
        } catch {
            // Silently fail
        } finally {
            setIsLoadingMore(false);
        }
    }, [getToken, searchQuery, searchResults.length, isLoadingMore, hasMore]);

    // Debounced search on query change
    useEffect(() => {
        if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = setTimeout(() => {
            performSearch(searchQuery);
        }, 300);
        return () => {
            if (searchTimeoutRef.current)
                clearTimeout(searchTimeoutRef.current);
        };
    }, [searchQuery, performSearch]);

    // Load recent documents when opening search tab with empty query
    useEffect(() => {
        if (open && activeTab === 'search') {
            performSearch(searchQuery);
        }
    }, [open, activeTab]);

    // Infinite scroll: load more when near bottom
    const handleScroll = useCallback(() => {
        const el = scrollContainerRef.current;
        if (!el || isLoadingMore || !hasMore || isSearching) return;
        const { scrollTop, scrollHeight, clientHeight } = el;
        if (scrollHeight - scrollTop - clientHeight < 60) {
            loadMore();
        }
    }, [loadMore, isLoadingMore, hasMore, isSearching]);

    const handleFileUpload = async (
        event: React.ChangeEvent<HTMLInputElement>,
    ) => {
        const files = event.target.files;
        if (!files || files.length === 0 || !user?.organizationId) return;

        setIsUploading(true);
        let successCount = 0;
        let failCount = 0;
        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }
            for (const file of Array.from(files)) {
                try {
                    const documentId = await documentApi.uploadForTask(
                        token,
                        user.organizationId,
                        file,
                    );
                    onAttach({
                        id: documentId,
                        filename: file.name,
                        originalName: file.name,
                        mimeType: file.type || 'application/octet-stream',
                        filesize: file.size,
                    });
                    successCount++;
                } catch (error) {
                    console.error(`Upload failed for ${file.name}:`, error);
                    failCount++;
                }
            }
            if (successCount > 0) {
                toast.success(
                    successCount === 1
                        ? `Uploaded ${files[0].name}`
                        : `Uploaded ${successCount} files`,
                );
            }
            if (failCount > 0) {
                toast.error(
                    `Failed to upload ${failCount} file${failCount > 1 ? 's' : ''}`,
                );
            }
            if (successCount > 0) setOpen(false);
        } finally {
            setIsUploading(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    };

    const handleAttachExisting = (doc: DocumentSearchResult) => {
        if (attachedIds.has(doc.id)) return;
        onAttach({
            id: doc.id,
            filename: doc.filename,
            originalName: doc.originalName,
            mimeType: doc.mimeType,
            filesize: doc.filesize,
        });
        toast.success(`Attached ${doc.originalName}`);
    };

    return (
        <div className={cn('flex flex-col gap-1.5', className)}>
            <Popover open={open} onOpenChange={setOpen}>
                <PopoverTrigger asChild>
                    {trigger ?? (
                        <Button
                            variant="outline"
                            size="sm"
                            disabled={disabled}
                            className="gap-1.5 text-xs"
                        >
                            <Paperclip className="h-3.5 w-3.5" />
                            Attach
                            {attachedDocuments.length > 0 && (
                                <Badge
                                    variant="secondary"
                                    className="h-4 min-w-4 px-1 text-[10px]"
                                >
                                    {attachedDocuments.length}
                                </Badge>
                            )}
                        </Button>
                    )}
                </PopoverTrigger>
                <PopoverContent
                    className="w-80 p-0"
                    align="start"
                    sideOffset={4}
                >
                    <Tabs
                        value={activeTab}
                        onValueChange={setActiveTab}
                        className="w-full"
                    >
                        <div className="border-b px-2 pt-3 pb-0">
                            <TabsList className="h-8 w-full">
                                <TabsTrigger
                                    value="search"
                                    className="text-xs gap-1.5"
                                >
                                    <Search className="h-3 w-3" />
                                    Search
                                </TabsTrigger>
                                <TabsTrigger
                                    value="upload"
                                    className="text-xs gap-1.5"
                                >
                                    <Upload className="h-3 w-3" />
                                    Upload
                                </TabsTrigger>
                            </TabsList>
                        </div>

                        <TabsContent value="search" className="mt-0">
                            <div className="p-2 pb-2">
                                <div className="relative">
                                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                                    <Input
                                        placeholder="Search documents..."
                                        value={searchQuery}
                                        onChange={(e) =>
                                            setSearchQuery(e.target.value)
                                        }
                                        className="h-8 pl-8 text-xs"
                                        autoFocus
                                    />
                                </div>
                            </div>
                            <div
                                ref={scrollContainerRef}
                                onScroll={handleScroll}
                                className="max-h-56 overflow-y-auto"
                            >
                                <div className="px-2 pb-2 space-y-0.5">
                                    {isSearching && (
                                        <div className="flex items-center justify-center py-6 text-muted-foreground">
                                            <Loader2 className="h-4 w-4 animate-spin mr-2" />
                                            <span className="text-xs">
                                                Searching...
                                            </span>
                                        </div>
                                    )}
                                    {!isSearching &&
                                        searchResults.length === 0 &&
                                        searchQuery && (
                                            <div className="py-6 text-center text-xs text-muted-foreground">
                                                No documents found
                                            </div>
                                        )}
                                    {!isSearching &&
                                        searchResults.map((doc) => {
                                            const isAttached = attachedIds.has(
                                                doc.id,
                                            );
                                            const Icon = getFileIcon(
                                                doc.mimeType,
                                            );
                                            return (
                                                <button
                                                    key={doc.id}
                                                    onClick={() =>
                                                        handleAttachExisting(
                                                            doc,
                                                        )
                                                    }
                                                    disabled={isAttached}
                                                    className={cn(
                                                        'group w-full flex items-center gap-2 px-2.5 py-1.5 rounded-sm text-left transition-colors',
                                                        isAttached
                                                            ? 'bg-muted/50 cursor-default'
                                                            : 'hover:bg-accent/50 cursor-pointer',
                                                    )}
                                                >
                                                    <div className="flex items-center justify-center h-6 w-6 rounded-sm bg-muted shrink-0">
                                                        <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <p className="text-xs font-medium truncate">
                                                            {doc.originalName}
                                                        </p>
                                                        <p className="text-[10px] text-muted-foreground group-hover:text-white">
                                                            {formatFileSize(
                                                                doc.filesize,
                                                            )}{' '}
                                                            ·{' '}
                                                            {doc.source
                                                                .replace(
                                                                    /_/g,
                                                                    ' ',
                                                                )
                                                                .toLowerCase()}
                                                        </p>
                                                    </div>
                                                    {isAttached && (
                                                        <Check className="h-3.5 w-3.5 text-primary shrink-0" />
                                                    )}
                                                </button>
                                            );
                                        })}
                                    {isLoadingMore && (
                                        <div className="flex items-center justify-center py-3 text-muted-foreground">
                                            <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" />
                                            <span className="text-[11px]">
                                                Loading more...
                                            </span>
                                        </div>
                                    )}
                                </div>
                            </div>
                        </TabsContent>

                        <TabsContent value="upload" className="mt-0">
                            <div className="p-2">
                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    multiple
                                    className="hidden"
                                    onChange={handleFileUpload}
                                    disabled={isUploading}
                                />
                                <button
                                    onClick={() =>
                                        fileInputRef.current?.click()
                                    }
                                    disabled={isUploading}
                                    className="w-full flex flex-col items-center gap-1.5 py-8 border-2 border-dashed border-border rounded-sm hover:border-primary/50 hover:bg-accent/30 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isUploading ? (
                                        <>
                                            <Loader2 className="h-7 w-7 text-muted-foreground animate-spin" />
                                            <span className="text-xs text-muted-foreground">
                                                Uploading...
                                            </span>
                                        </>
                                    ) : (
                                        <>
                                            <FileUp className="h-7 w-7 text-muted-foreground" />
                                            <div className="text-center">
                                                <p className="text-xs font-medium">
                                                    Click to upload
                                                </p>
                                                <p className="text-[10px] text-muted-foreground mt-0.5">
                                                    PDF, XLSX, DOCX, or any
                                                    files
                                                </p>
                                            </div>
                                        </>
                                    )}
                                </button>
                            </div>
                        </TabsContent>
                    </Tabs>
                </PopoverContent>
            </Popover>

            {/* Attached documents list */}
            {showAttachedList && attachedDocuments.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {attachedDocuments.map((doc) => (
                        <div
                            key={doc.id}
                            className="flex items-center gap-1.5 px-2 py-1 rounded-sm bg-muted/60 border border-border/50 text-xs group"
                        >
                            <FileText className="h-3 w-3 text-muted-foreground shrink-0" />
                            <span className="truncate max-w-32">
                                {doc.originalName}
                            </span>
                            <button
                                onClick={() => onRemove(doc.id)}
                                className="ml-0.5 h-3.5 w-3.5 flex items-center justify-center rounded-sm opacity-50 group-hover:opacity-100 hover:bg-destructive/10 hover:text-destructive transition-all"
                            >
                                <X className="h-2.5 w-2.5" />
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    );
}
