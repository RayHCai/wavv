'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Loader2,
    RefreshCw,
    FileText,
    RotateCcw,
    Search,
    Database,
    Table,
    Clock,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    ChevronLeft,
    Briefcase,
    XCircle,
    AlertCircle,
    PlayCircle,
    SlidersHorizontal,
} from 'lucide-react';
import {
    documentsApi,
    OrganizationDocument,
    PaginatedDocumentsResponse,
    ServiceJob,
    DocumentDetail,
    jobsApi,
} from '@/lib/api';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { toast } from 'sonner';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DocumentsTabProps {
    organizationId?: string;
    retryingDocumentId: string | null;
    handleRetryDocument: (documentId: string) => void;
    handleReembedDocument: (documentId: string, resume?: boolean) => void;
    onDocumentClick: (documentId: string, documentName?: string) => void;
    getToken: () => Promise<string | null>;
}

export interface DocumentDetailViewProps {
    documentId: string;
    onBack: () => void;
    handleRetryDocument: (documentId: string) => void;
    handleReembedDocument: (documentId: string, resume?: boolean) => void;
    retryingDocumentId: string | null;
    getStatusBadge: (
        status: OrganizationDocument['status'],
    ) => React.ReactElement;
    formatFileSize: (bytes: number) => string;
    getToken: () => Promise<string | null>;
}

// ─── DocumentsTab ────────────────────────────────────────────────────────────

// ─── Helpers ─────────────────────────────────────────────────────────────────

const FILE_TYPE_CONFIG: Record<
    string,
    { icon: typeof FileText; color: string; bg: string }
> = {
    pdf: { icon: FileText, color: '#dc4a3d', bg: '#fef2f2' },
    doc: { icon: FileText, color: '#4a90d9', bg: '#eff6ff' },
    docx: { icon: FileText, color: '#4a90d9', bg: '#eff6ff' },
    xls: { icon: Table, color: '#22863a', bg: '#f0fdf4' },
    xlsx: { icon: Table, color: '#22863a', bg: '#f0fdf4' },
    csv: { icon: Table, color: '#22863a', bg: '#f0fdf4' },
};

function getFileIcon(fileName: string) {
    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    return (
        FILE_TYPE_CONFIG[ext] ?? {
            icon: FileText,
            color: '#6b7280',
            bg: '#f9fafb',
        }
    );
}

function getFileTypeLabel(fileName: string) {
    const ext = fileName.split('.').pop()?.toLowerCase() || '';
    return ext.toUpperCase();
}

function getSourceLabel(source?: string, sharepointSiteName?: string) {
    if (sharepointSiteName) return sharepointSiteName;
    switch (source) {
        case 'TAX_LIBRARY':
            return 'Tax Library';
        case 'USER_UPLOAD':
            return 'Upload';
        case 'SHAREPOINT':
            return 'SharePoint';
        case 'WAVV':
            return 'Wavv';
        default:
            return 'Upload';
    }
}

function formatFileSize(bytes: number) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
}

function getStatusDisplay(status: OrganizationDocument['status']) {
    if (status === 'READY') {
        return { label: 'Ready', dotColor: '#22c55e' };
    }
    if (['UPLOADING', 'PROCESSING', 'EMBEDDING'].includes(status)) {
        return { label: 'Processing', dotColor: '#eab308', pulse: true };
    }
    if (status.startsWith('FAILED')) {
        return { label: 'Failed', dotColor: '#ef4444' };
    }
    if (status === 'DELETING')
        return { label: 'Deleting', dotColor: '#9ca3af' };
    if (status === 'DELETED') return { label: 'Deleted', dotColor: '#9ca3af' };
    return { label: status, dotColor: '#9ca3af' };
}

const ITEMS_PER_PAGE = 50;

// ─── DocumentsTab ────────────────────────────────────────────────────────────

export function DocumentsTab({
    organizationId,
    retryingDocumentId,
    handleRetryDocument,
    handleReembedDocument,
    onDocumentClick,
    getToken,
}: DocumentsTabProps) {
    const [documents, setDocuments] = useState<OrganizationDocument[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [page, setPage] = useState(1);
    const [totalPages, setTotalPages] = useState(1);
    const [total, setTotal] = useState(0);
    const [statusCounts, setStatusCounts] = useState({
        all: 0,
        ready: 0,
        processing: 0,
        failed: 0,
    });
    const [statusFilter, setStatusFilter] = useState('all');
    const [searchInput, setSearchInput] = useState('');
    const [search, setSearch] = useState('');
    const [sourceFilter, setSourceFilter] = useState<string | undefined>();
    const [typeFilter, setTypeFilter] = useState<string | undefined>();
    const [sortField, setSortField] = useState<string>('createdAt');
    const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');
    const searchTimerRef = useRef<ReturnType<typeof setTimeout>>(null);

    const loadDocuments = useCallback(async () => {
        if (!organizationId) return;
        setIsLoading(true);
        try {
            const token = await getToken();
            if (!token) return;
            const response =
                await documentsApi.getOrganizationDocumentsPaginated(
                    token,
                    organizationId,
                    {
                        page,
                        limit: ITEMS_PER_PAGE,
                        status:
                            statusFilter !== 'all' ? statusFilter : undefined,
                        search: search || undefined,
                        source: sourceFilter,
                        type: typeFilter,
                        sortBy: sortField,
                        sortOrder,
                    },
                );
            if (response.data) {
                const data = response.data as PaginatedDocumentsResponse;
                setDocuments(data.documents);
                setTotal(data.total);
                setTotalPages(data.totalPages);
                setStatusCounts(data.statusCounts);
            }
        } catch (err) {
            console.error('Error loading documents:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load documents',
            );
        } finally {
            setIsLoading(false);
        }
    }, [
        organizationId,
        getToken,
        page,
        statusFilter,
        search,
        sourceFilter,
        typeFilter,
        sortField,
        sortOrder,
    ]);

    useEffect(() => {
        loadDocuments();
    }, [loadDocuments]);

    // Debounce search input
    const handleSearchChange = (value: string) => {
        setSearchInput(value);
        if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
        searchTimerRef.current = setTimeout(() => {
            setSearch(value);
            setPage(1);
        }, 300);
    };

    const handleStatusFilterChange = (newStatus: string) => {
        setStatusFilter(newStatus);
        setPage(1);
    };

    const handleSortToggle = (field: string) => {
        if (sortField === field) {
            setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
        } else {
            setSortField(field);
            setSortOrder('desc');
        }
        setPage(1);
    };

    const statusTabs = [
        { key: 'all', label: 'All', count: statusCounts.all },
        {
            key: 'ready',
            label: 'Ready',
            count: statusCounts.ready,
            dotColor: '#22c55e',
        },
        {
            key: 'processing',
            label: 'Processing',
            count: statusCounts.processing,
            dotColor: '#eab308',
        },
        {
            key: 'failed',
            label: 'Failed',
            count: statusCounts.failed,
            dotColor: '#ef4444',
        },
    ];

    return (
        <>
            {/* Header */}
            <div className="mb-6">
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-gray-400 mb-1">
                    Admin
                </p>
                <h2 className="font-serif font-normal tracking-[-0.02em] text-[28px] sm:text-[32px] text-gray-900">
                    Document management
                </h2>
            </div>

            {/* Status Filter Tabs */}
            <div className="flex items-center gap-1.5 mb-5">
                {statusTabs.map((tab) => (
                    <button
                        key={tab.key}
                        onClick={() => handleStatusFilterChange(tab.key)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors cursor-pointer ${
                            statusFilter === tab.key
                                ? 'bg-gray-900 text-white'
                                : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                        }`}
                    >
                        {tab.dotColor && (
                            <span
                                className="w-2 h-2 rounded-full shrink-0"
                                style={{
                                    backgroundColor:
                                        statusFilter === tab.key
                                            ? '#fff'
                                            : tab.dotColor,
                                }}
                            />
                        )}
                        {tab.label}
                        <span
                            className={`text-[12px] ${
                                statusFilter === tab.key
                                    ? 'text-gray-300'
                                    : 'text-gray-400'
                            }`}
                        >
                            {tab.count}
                        </span>
                    </button>
                ))}
            </div>

            {/* Search + Filter Bar */}
            <div className="flex items-center gap-2.5 mb-4">
                <div className="relative flex-1">
                    <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
                    <Input
                        placeholder="Search by name, source, or content..."
                        value={searchInput}
                        onChange={(e) => handleSearchChange(e.target.value)}
                        className="pl-10 h-10 rounded-lg border border-gray-200 text-[13px] focus:border-gray-300 focus:ring-1 focus:ring-gray-200 bg-white"
                    />
                </div>

                {/* Source Filter */}
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="outline"
                            className={`h-10 rounded-lg border-gray-200 text-[13px] font-medium gap-1.5 ${sourceFilter ? 'bg-gray-100' : ''}`}
                        >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            Source
                            {sourceFilter && (
                                <span className="w-1.5 h-1.5 rounded-full bg-gray-900" />
                            )}
                            <ChevronDown className="h-3 w-3 text-gray-400" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-44 p-1">
                        {[
                            { value: undefined, label: 'All sources' },
                            { value: 'SHAREPOINT', label: 'SharePoint' },
                            { value: 'TAX_LIBRARY', label: 'Tax Library' },
                            { value: 'USER_UPLOAD', label: 'Upload' },
                            { value: 'WAVV', label: 'Wavv' },
                        ].map((opt) => (
                            <button
                                key={opt.label}
                                onClick={() => {
                                    setSourceFilter(opt.value);
                                    setPage(1);
                                }}
                                className={`w-full text-left px-3 py-2 text-[13px] rounded-md transition-colors cursor-pointer ${
                                    sourceFilter === opt.value
                                        ? 'bg-gray-100 font-medium'
                                        : 'hover:bg-gray-50'
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </PopoverContent>
                </Popover>

                {/* Type Filter */}
                <Popover>
                    <PopoverTrigger asChild>
                        <Button
                            variant="outline"
                            className={`h-10 rounded-lg border-gray-200 text-[13px] font-medium gap-1.5 ${typeFilter ? 'bg-gray-100' : ''}`}
                        >
                            <FileText className="h-3.5 w-3.5" />
                            Type
                            {typeFilter && (
                                <span className="w-1.5 h-1.5 rounded-full bg-gray-900" />
                            )}
                            <ChevronDown className="h-3 w-3 text-gray-400" />
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-36 p-1">
                        {[
                            { value: undefined, label: 'All types' },
                            { value: 'pdf', label: 'PDF' },
                            { value: 'docx', label: 'DOCX' },
                            { value: 'xlsx', label: 'XLSX' },
                            { value: 'csv', label: 'CSV' },
                        ].map((opt) => (
                            <button
                                key={opt.label}
                                onClick={() => {
                                    setTypeFilter(opt.value);
                                    setPage(1);
                                }}
                                className={`w-full text-left px-3 py-2 text-[13px] rounded-md transition-colors cursor-pointer ${
                                    typeFilter === opt.value
                                        ? 'bg-gray-100 font-medium'
                                        : 'hover:bg-gray-50'
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </PopoverContent>
                </Popover>

                {/* Refresh */}
                <Button
                    variant="outline"
                    className="h-10 rounded-lg border-gray-200 text-[13px] font-medium gap-1.5"
                    onClick={() => loadDocuments()}
                    disabled={isLoading || !organizationId}
                >
                    <RefreshCw
                        className={`h-3.5 w-3.5 ${isLoading ? 'animate-spin' : ''}`}
                    />
                    Refresh
                </Button>
            </div>

            {/* Table */}
            <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
                {/* Table Header */}
                <div className="grid grid-cols-[1fr_140px_100px_100px_auto] gap-3 px-5 py-3 border-b border-gray-100">
                    <button
                        onClick={() => handleSortToggle('originalName')}
                        className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-gray-500 hover:text-gray-700 transition-colors cursor-pointer"
                    >
                        Name
                        {sortField === 'originalName' && (
                            <ChevronDown
                                className={`h-3 w-3 transition-transform ${sortOrder === 'asc' ? 'rotate-180' : ''}`}
                            />
                        )}
                    </button>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-gray-500">
                        Source
                    </div>
                    <button
                        onClick={() => handleSortToggle('filesize')}
                        className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.1em] text-gray-500 hover:text-gray-700 transition-colors cursor-pointer"
                    >
                        Size
                        {sortField === 'filesize' && (
                            <ChevronDown
                                className={`h-3 w-3 transition-transform ${sortOrder === 'asc' ? 'rotate-180' : ''}`}
                            />
                        )}
                    </button>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-gray-500">
                        Status
                    </div>
                    <div className="w-[120px]" />
                </div>

                {/* Table Body */}
                {!organizationId ? (
                    <div className="text-center py-16 text-gray-500 text-[13px]">
                        Unable to load organization information.
                    </div>
                ) : isLoading ? (
                    <div className="flex items-center justify-center py-16">
                        <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                    </div>
                ) : documents.length === 0 ? (
                    <div className="text-center py-16 text-gray-500">
                        <FileText className="h-10 w-10 mx-auto mb-3 opacity-30" />
                        <p className="text-[13px]">
                            {search || statusFilter !== 'all'
                                ? 'No documents match your search or filter.'
                                : 'No documents found.'}
                        </p>
                    </div>
                ) : (
                    <div>
                        {documents.map((doc) => {
                            const fileIcon = getFileIcon(doc.originalName);
                            const FileIconComponent = fileIcon.icon;
                            const statusInfo = getStatusDisplay(doc.status);
                            const sourceLabel = getSourceLabel(
                                doc.source,
                                doc.sharepointSite?.siteName,
                            );
                            const showRetry = [
                                'FAILED_PROCESSING',
                                'PROCESSING',
                                'FAILED',
                                'FAILED_EMBEDDING',
                                'READY',
                                'EMBEDDING',
                            ].includes(doc.status);
                            const showReembed = [
                                'FAILED',
                                'FAILED_EMBEDDING',
                                'READY',
                                'EMBEDDING',
                            ].includes(doc.status);

                            return (
                                <div
                                    key={doc.id}
                                    onClick={() =>
                                        onDocumentClick(
                                            doc.id,
                                            doc.originalName,
                                        )
                                    }
                                    className="grid grid-cols-[1fr_140px_100px_100px_auto] gap-3 items-center px-5 py-4 border-b border-gray-50 hover:bg-gray-50/60 transition-colors cursor-pointer"
                                >
                                    {/* Name */}
                                    <div className="flex items-center gap-3.5 min-w-0">
                                        <div
                                            className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0"
                                            style={{
                                                background: fileIcon.bg,
                                                color: fileIcon.color,
                                            }}
                                        >
                                            <FileIconComponent size={18} />
                                        </div>
                                        <div className="min-w-0">
                                            <div
                                                className="text-[13px] font-semibold text-gray-900 truncate"
                                                title={doc.originalName}
                                            >
                                                {doc.originalName}
                                            </div>
                                            <div className="text-[11px] text-gray-400 mt-0.5">
                                                {getFileTypeLabel(
                                                    doc.originalName,
                                                )}
                                            </div>
                                        </div>
                                    </div>

                                    {/* Source */}
                                    <div>
                                        <span
                                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-gray-50 border border-gray-100 text-[11px] font-medium text-gray-600 max-w-full truncate"
                                            title={sourceLabel}
                                        >
                                            <Database
                                                size={10}
                                                className="shrink-0 text-gray-400"
                                            />
                                            {sourceLabel}
                                        </span>
                                    </div>

                                    {/* Size */}
                                    <div className="text-[13px] text-gray-500 font-medium tabular-nums">
                                        {formatFileSize(doc.filesize)}
                                    </div>

                                    {/* Status */}
                                    <div className="flex items-center gap-2">
                                        <span
                                            className={`w-2 h-2 rounded-full shrink-0 ${statusInfo.pulse ? 'animate-pulse' : ''}`}
                                            style={{
                                                backgroundColor:
                                                    statusInfo.dotColor,
                                            }}
                                        />
                                        <span className="text-[13px] font-medium text-gray-700">
                                            {statusInfo.label}
                                        </span>
                                    </div>

                                    {/* Actions (visible on hover) */}
                                    <div className="w-[120px] flex items-center justify-end gap-1">
                                        {showRetry && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleRetryDocument(doc.id);
                                                }}
                                                disabled={
                                                    retryingDocumentId ===
                                                    doc.id
                                                }
                                                className="h-7 px-2 text-[11px] text-gray-500 hover:text-gray-900 cursor-pointer"
                                            >
                                                {retryingDocumentId ===
                                                doc.id ? (
                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                ) : (
                                                    <RotateCcw size={12} />
                                                )}
                                                Retry
                                            </Button>
                                        )}
                                        {showReembed && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                onClick={(e) => {
                                                    e.stopPropagation();
                                                    handleReembedDocument(
                                                        doc.id,
                                                        false,
                                                    );
                                                }}
                                                disabled={
                                                    retryingDocumentId ===
                                                    doc.id
                                                }
                                                className="h-7 px-2 text-[11px] text-gray-500 hover:text-gray-900 cursor-pointer"
                                            >
                                                {retryingDocumentId ===
                                                doc.id ? (
                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                ) : (
                                                    <RefreshCw size={12} />
                                                )}
                                                Re-embed
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
                <div className="flex items-center justify-between mt-4">
                    <p className="text-[12px] text-gray-500">
                        Showing{' '}
                        {Math.min((page - 1) * ITEMS_PER_PAGE + 1, total)}
                        {' - '}
                        {Math.min(page * ITEMS_PER_PAGE, total)} of {total}{' '}
                        documents
                    </p>
                    <div className="flex items-center gap-1">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPage(1)}
                            disabled={page === 1 || isLoading}
                            className="h-8 w-8 p-0 rounded-md border-gray-200"
                        >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            <ChevronLeft className="h-3.5 w-3.5 -ml-2" />
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPage((p) => Math.max(1, p - 1))}
                            disabled={page === 1 || isLoading}
                            className="h-8 w-8 p-0 rounded-md border-gray-200"
                        >
                            <ChevronLeft className="h-3.5 w-3.5" />
                        </Button>

                        {/* Page numbers */}
                        {(() => {
                            const pages: number[] = [];
                            const start = Math.max(1, page - 2);
                            const end = Math.min(totalPages, page + 2);
                            for (let i = start; i <= end; i++) pages.push(i);
                            return pages.map((p) => (
                                <Button
                                    key={p}
                                    variant={p === page ? 'default' : 'outline'}
                                    size="sm"
                                    onClick={() => setPage(p)}
                                    disabled={isLoading}
                                    className={`h-8 w-8 p-0 rounded-md text-[12px] font-medium ${
                                        p === page
                                            ? 'bg-gray-900 text-white border-gray-900'
                                            : 'border-gray-200'
                                    }`}
                                >
                                    {p}
                                </Button>
                            ));
                        })()}

                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                setPage((p) => Math.min(totalPages, p + 1))
                            }
                            disabled={page === totalPages || isLoading}
                            className="h-8 w-8 p-0 rounded-md border-gray-200"
                        >
                            <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setPage(totalPages)}
                            disabled={page === totalPages || isLoading}
                            className="h-8 w-8 p-0 rounded-md border-gray-200"
                        >
                            <ChevronRight className="h-3.5 w-3.5" />
                            <ChevronRight className="h-3.5 w-3.5 -ml-2" />
                        </Button>
                    </div>
                </div>
            )}
        </>
    );
}

// ─── DocumentDetailView ──────────────────────────────────────────────────────

export function DocumentDetailView({
    documentId,
    onBack: _onBack,
    handleRetryDocument,
    handleReembedDocument,
    retryingDocumentId,
    getStatusBadge,
    formatFileSize,
    getToken,
}: DocumentDetailViewProps) {
    const [document, setDocument] = useState<DocumentDetail | null>(null);
    const [jobs, setJobs] = useState<ServiceJob[]>([]);
    const [isLoadingDocument, setIsLoadingDocument] = useState(true);
    const [isLoadingJobs, setIsLoadingJobs] = useState(true);
    const [expandedJobIds, setExpandedJobIds] = useState<Set<string>>(
        new Set(),
    );
    const [jobSortOrder, setJobSortOrder] = useState<'desc' | 'asc'>('desc');

    useEffect(() => {
        loadDocument();
        loadJobs();
    }, [documentId]);

    const loadDocument = async () => {
        try {
            setIsLoadingDocument(true);
            const token = await getToken();
            if (!token) return;
            const response = await documentsApi.getDocument(token, documentId);
            if (response.data) {
                setDocument(response.data.document);
            }
        } catch (err) {
            console.error('Error loading document:', err);
            const errorMessage =
                err instanceof Error ? err.message : 'Failed to load document';
            toast.error(errorMessage);
        } finally {
            setIsLoadingDocument(false);
        }
    };

    const loadJobs = async () => {
        try {
            setIsLoadingJobs(true);
            const token = await getToken();
            if (!token) return;
            const response = await jobsApi.getJobsByDocument(token, documentId);
            if (response.data) {
                const jobsData = Array.isArray(response.data)
                    ? response.data
                    : [];
                setJobs(jobsData);
            }
        } catch (err) {
            console.error('Error loading jobs:', err);
            const errorMessage =
                err instanceof Error ? err.message : 'Failed to load jobs';
            toast.error(errorMessage);
        } finally {
            setIsLoadingJobs(false);
        }
    };

    const toggleJobExpanded = (jobId: string) => {
        setExpandedJobIds((prev) => {
            const next = new Set(prev);
            if (next.has(jobId)) {
                next.delete(jobId);
            } else {
                next.add(jobId);
            }
            return next;
        });
    };

    const getJobStatusBadge = (status: ServiceJob['status']) => {
        switch (status) {
            case 'COMPLETED':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-green-700">
                        <span className="w-1.5 h-1.5 rounded-full bg-green-500" />
                        Completed
                    </span>
                );
            case 'IN_PROGRESS':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-gray-500">
                        <span className="w-1.5 h-1.5 rounded-full bg-gray-400 animate-pulse" />
                        In Progress
                    </span>
                );
            case 'PENDING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-gray-500">
                        <Clock size={10} />
                        Pending
                    </span>
                );
            case 'FAILED':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold text-[color:var(--destructive)]">
                        <XCircle size={10} />
                        Failed
                    </span>
                );
            default:
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-semibold text-gray-800">
                        {status}
                    </span>
                );
        }
    };

    const getPhaseBadge = (phase: ServiceJob['documentStatusPhase']) => {
        if (!phase) return null;
        const colors: Record<string, string> = {
            UPLOADING: 'bg-blue-50 text-blue-700',
            PROCESSING: 'bg-amber-50 text-amber-700',
            EMBEDDING: 'bg-violet-50 text-violet-700',
        };
        return (
            <span
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[10px] font-semibold ${colors[phase] || 'bg-gray-50 text-gray-800'}`}
            >
                <span
                    className={`w-1.5 h-1.5 rounded-full ${
                        phase === 'UPLOADING'
                            ? 'bg-blue-500'
                            : phase === 'PROCESSING'
                              ? 'bg-amber-500'
                              : 'bg-violet-500'
                    }`}
                />
                {phase.charAt(0) + phase.slice(1).toLowerCase()}
            </span>
        );
    };

    const getFileIcon = (fileName: string) => {
        const ext = fileName.split('.').pop()?.toLowerCase() || '';
        if (['xls', 'xlsx', 'csv'].includes(ext)) {
            return {
                icon: Table,
                color: 'var(--gray-800)',
                bg: 'var(--gray-50)',
            };
        }
        return {
            icon: FileText,
            color: 'var(--gray-500)',
            bg: 'var(--gray-50)',
        };
    };

    const formatDate = (dateString: string) => {
        const date = new Date(dateString);
        return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} \u00b7 ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    };

    const formatDateFull = (dateString: string) => {
        const date = new Date(dateString);
        return `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })} \u00b7 ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true })}`;
    };

    // Compute job stats
    const completedJobs = jobs.filter((j) => j.status === 'COMPLETED').length;
    const failedJobs = jobs.filter((j) => j.status === 'FAILED').length;
    const totalJobs = jobs.length;
    const successRate =
        totalJobs > 0 ? Math.round((completedJobs / totalJobs) * 100) : 0;
    const lastActivity =
        jobs.length > 0
            ? [...jobs].sort(
                  (a, b) =>
                      new Date(b.createdAt).getTime() -
                      new Date(a.createdAt).getTime(),
              )[0].createdAt
            : null;

    // Compute elapsed time for total jobs
    const getElapsedTime = () => {
        if (jobs.length === 0) return '';
        const sorted = [...jobs].sort(
            (a, b) =>
                new Date(a.createdAt).getTime() -
                new Date(b.createdAt).getTime(),
        );
        const earliest = new Date(sorted[0].createdAt).getTime();
        const latest = new Date(sorted[sorted.length - 1].createdAt).getTime();
        const diffMs = latest - earliest;
        const mins = Math.round(diffMs / 60000);
        if (mins < 1) return 'under a minute';
        return `over ${mins} minute${mins !== 1 ? 's' : ''}`;
    };

    if (isLoadingDocument) {
        return null;
    }

    if (!document) {
        return (
            <div className="space-y-5">
                <div className="text-center py-12 text-gray-500">
                    <AlertCircle className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                    <p className="text-[12px]">Document not found.</p>
                </div>
            </div>
        );
    }

    const fileIcon = getFileIcon(document.originalName);
    const FileIconComponent = fileIcon.icon;
    const showRetryProcessing =
        document.status === 'FAILED_PROCESSING' ||
        document.status === 'PROCESSING' ||
        document.status === 'FAILED' ||
        document.status === 'FAILED_EMBEDDING' ||
        document.status === 'READY' ||
        document.status === 'EMBEDDING';
    const showReembed =
        document.status === 'FAILED' ||
        document.status === 'FAILED_EMBEDDING' ||
        document.status === 'READY' ||
        document.status === 'EMBEDDING';

    return (
        <div className="space-y-6">
            {/* Document Info Card */}
            <div className="bg-card rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-6 py-5">
                    <div className="flex items-start gap-4">
                        <div
                            className="w-10 h-10 rounded-lg flex items-center justify-center shrink-0"
                            style={{
                                background: fileIcon.bg,
                                color: fileIcon.color,
                            }}
                        >
                            <FileIconComponent size={20} />
                        </div>
                        <div className="flex-1 min-w-0">
                            <h2 className="font-semibold tracking-[-0.02em] text-[15px] text-gray-900 truncate">
                                {document.originalName}
                            </h2>
                            <div className="flex items-center gap-2.5 mt-1.5 flex-wrap">
                                {getStatusBadge(document.status)}
                                <span className="text-[11px] text-gray-400">
                                    &middot;
                                </span>
                                <span className="text-[11px] text-gray-500 tabular-nums">
                                    {formatFileSize(document.filesize)}
                                </span>
                                <span className="text-[11px] text-gray-400">
                                    &middot;
                                </span>
                                <span className="text-[11px] text-gray-500 tabular-nums">
                                    {formatDateFull(document.createdAt)}
                                </span>
                            </div>
                        </div>
                        {/* Action Buttons */}
                        {showRetryProcessing && (
                            <div className="flex items-center gap-2 shrink-0">
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={() =>
                                        handleRetryDocument(document.id)
                                    }
                                    disabled={
                                        retryingDocumentId === document.id
                                    }
                                    className="rounded-md h-8 px-3 cursor-pointer text-[11px] gap-1.5"
                                >
                                    {retryingDocumentId === document.id ? (
                                        <Loader2 className="h-3 w-3 animate-spin" />
                                    ) : (
                                        <RotateCcw size={12} />
                                    )}
                                    Retry
                                </Button>
                                {showReembed && (
                                    <>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() =>
                                                handleReembedDocument(
                                                    document.id,
                                                    false,
                                                )
                                            }
                                            disabled={
                                                retryingDocumentId ===
                                                document.id
                                            }
                                            className="rounded-md h-8 px-3 cursor-pointer text-[11px] gap-1.5"
                                        >
                                            {retryingDocumentId ===
                                            document.id ? (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                                <RefreshCw size={12} />
                                            )}
                                            Re-embed
                                        </Button>
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            onClick={() =>
                                                handleReembedDocument(
                                                    document.id,
                                                    true,
                                                )
                                            }
                                            disabled={
                                                retryingDocumentId ===
                                                document.id
                                            }
                                            className="rounded-md h-8 px-3 cursor-pointer text-[11px] gap-1.5"
                                        >
                                            {retryingDocumentId ===
                                            document.id ? (
                                                <Loader2 className="h-3 w-3 animate-spin" />
                                            ) : (
                                                <PlayCircle size={12} />
                                            )}
                                            Retry chunks
                                        </Button>
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* ACTIVITY Section Header */}
            <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-gray-400 mb-1.5">
                    Activity
                </p>
                <div className="flex items-center justify-between">
                    <h3 className="font-semibold tracking-[-0.02em] text-[22px] text-gray-900">
                        Processing jobs
                    </h3>
                    {!isLoadingJobs && jobs.length > 0 && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={loadJobs}
                            disabled={isLoadingJobs}
                            className="rounded-xl h-7 px-2.5 text-[11px] gap-1.5"
                        >
                            <RefreshCw
                                className={`h-3 w-3 ${isLoadingJobs ? 'animate-spin' : ''}`}
                            />
                            Refresh
                        </Button>
                    )}
                </div>
                <p className="text-[13px] text-gray-500 mt-1">
                    Every operation associated with this document, from initial
                    upload through chunking, embedding, and re-processing.
                </p>
            </div>

            {!isLoadingJobs && jobs.length > 0 && (
                <div className="grid grid-cols-4 gap-px bg-gray-200 rounded-xl border border-gray-200 overflow-hidden">
                    {/* Total Jobs */}
                    <div className="bg-card px-5 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400 mb-2">
                            Total Jobs
                        </p>
                        <p className="text-[28px] font-bold text-gray-900 leading-none tabular-nums">
                            {totalJobs}
                        </p>
                        <p className="text-[11px] text-gray-500 mt-1.5">
                            {getElapsedTime()}
                        </p>
                    </div>
                    {/* Completed */}
                    <div className="bg-card px-5 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400 mb-2">
                            Completed
                        </p>
                        <p className="text-[28px] font-bold text-green-600 leading-none tabular-nums">
                            {completedJobs}
                        </p>
                        <p className="text-[11px] text-gray-500 mt-1.5">
                            {successRate}% success rate
                        </p>
                    </div>
                    {/* Failed */}
                    <div className="bg-card px-5 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400 mb-2">
                            Failed
                        </p>
                        <p
                            className={`text-[28px] font-bold leading-none tabular-nums ${failedJobs > 0 ? 'text-red-600' : 'text-gray-900'}`}
                        >
                            {failedJobs}
                        </p>
                        <p className="text-[11px] text-gray-500 mt-1.5">
                            {failedJobs > 0 ? 'resolved on retry' : 'none'}
                        </p>
                    </div>
                    {/* Last Activity */}
                    <div className="bg-card px-5 py-4">
                        <p className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400 mb-2">
                            Last Activity
                        </p>
                        {lastActivity ? (
                            <>
                                <p className="text-[28px] font-bold text-gray-900 leading-none tabular-nums">
                                    {new Date(lastActivity).toLocaleTimeString(
                                        'en-US',
                                        {
                                            hour: 'numeric',
                                            minute: '2-digit',
                                            hour12: true,
                                        },
                                    )}
                                </p>
                                <p className="text-[11px] text-gray-500 mt-1.5">
                                    {new Date(lastActivity).toLocaleDateString(
                                        'en-US',
                                        {
                                            month: 'short',
                                            day: 'numeric',
                                            year: 'numeric',
                                        },
                                    )}
                                </p>
                            </>
                        ) : (
                            <p className="text-[28px] font-bold text-gray-900 leading-none">
                                --
                            </p>
                        )}
                    </div>
                </div>
            )}

            {/* Jobs Table */}
            <div className="bg-card rounded-xl border border-gray-200 shadow-sm overflow-hidden">
                {/* Jobs Table Header */}
                <div className="px-5 py-3 border-b border-gray-100">
                    <div className="grid grid-cols-[1fr_120px_110px_140px] gap-3 items-center">
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400">
                            Job
                        </div>
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400">
                            Phase
                        </div>
                        <div className="text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400">
                            Status
                        </div>
                        <button
                            onClick={() =>
                                setJobSortOrder((prev) =>
                                    prev === 'desc' ? 'asc' : 'desc',
                                )
                            }
                            className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-gray-400 hover:text-gray-900 transition-colors cursor-pointer"
                        >
                            Date
                            {jobSortOrder === 'desc' ? (
                                <ChevronDown size={10} />
                            ) : (
                                <ChevronUp size={10} />
                            )}
                        </button>
                    </div>
                </div>

                {/* Jobs Content */}
                <div>
                    {isLoadingJobs ? null : jobs.length === 0 ? (
                        <div className="text-center py-12 text-gray-500">
                            <Briefcase className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                            <p className="text-[12px]">
                                No jobs found for this document.
                            </p>
                        </div>
                    ) : (
                        <div className="max-h-[500px] overflow-y-auto">
                            {[...jobs]
                                .sort((a, b) => {
                                    const diff =
                                        new Date(a.createdAt).getTime() -
                                        new Date(b.createdAt).getTime();
                                    return jobSortOrder === 'asc'
                                        ? diff
                                        : -diff;
                                })
                                .map((job) => {
                                    const hasChildren =
                                        job.childJobs.length > 0;
                                    const isChildJob = job.parentJob !== null;
                                    const isExpanded = expandedJobIds.has(
                                        job.id,
                                    );

                                    return (
                                        <div key={job.id}>
                                            <div
                                                className={`grid grid-cols-[1fr_120px_110px_140px] gap-3 items-center px-5 py-3.5 border-b border-gray-100 hover:bg-gray-50/50 transition-colors ${hasChildren ? 'cursor-pointer' : ''}`}
                                                onClick={
                                                    hasChildren
                                                        ? () =>
                                                              toggleJobExpanded(
                                                                  job.id,
                                                              )
                                                        : undefined
                                                }
                                            >
                                                {/* Job Name & Parent */}
                                                <div className="flex items-center gap-2.5 min-w-0">
                                                    {hasChildren && (
                                                        <span className="shrink-0 text-gray-400">
                                                            {isExpanded ? (
                                                                <ChevronDown
                                                                    size={12}
                                                                />
                                                            ) : (
                                                                <ChevronRight
                                                                    size={12}
                                                                />
                                                            )}
                                                        </span>
                                                    )}
                                                    <div className="min-w-0">
                                                        <div className="text-[12px] font-medium text-gray-900 truncate font-mono">
                                                            {job.jobName}
                                                        </div>
                                                        <div
                                                            className="text-[10px] text-gray-500 mt-0.5 truncate"
                                                            title={
                                                                job.description
                                                            }
                                                        >
                                                            {isChildJob ? (
                                                                <>
                                                                    Parent:{' '}
                                                                    {
                                                                        job
                                                                            .parentJob!
                                                                            .jobName
                                                                    }
                                                                </>
                                                            ) : (
                                                                job.description
                                                            )}
                                                        </div>
                                                    </div>
                                                </div>

                                                {/* Phase */}
                                                <div>
                                                    {getPhaseBadge(
                                                        job.documentStatusPhase,
                                                    )}
                                                </div>

                                                {/* Status */}
                                                <div>
                                                    {getJobStatusBadge(
                                                        job.status,
                                                    )}
                                                </div>

                                                {/* Date */}
                                                <div className="text-[11px] text-gray-500 font-medium tabular-nums">
                                                    {formatDate(job.createdAt)}
                                                </div>
                                            </div>

                                            {/* Expanded Child Jobs */}
                                            {hasChildren && isExpanded && (
                                                <div className="bg-gray-50/60 border-b border-gray-100">
                                                    {job.childJobs.map(
                                                        (child) => (
                                                            <div
                                                                key={child.id}
                                                                className="grid grid-cols-[1fr_120px_110px_140px] gap-3 items-center pl-12 pr-5 py-2.5 border-b border-gray-50 last:border-b-0"
                                                            >
                                                                <div className="text-[11px] text-gray-600 truncate font-mono">
                                                                    {
                                                                        child.jobName
                                                                    }
                                                                </div>
                                                                <div />
                                                                <div>
                                                                    {getJobStatusBadge(
                                                                        child.status,
                                                                    )}
                                                                </div>
                                                                <div className="text-[11px] text-gray-500 font-medium tabular-nums">
                                                                    {formatDate(
                                                                        child.createdAt,
                                                                    )}
                                                                </div>
                                                            </div>
                                                        ),
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
