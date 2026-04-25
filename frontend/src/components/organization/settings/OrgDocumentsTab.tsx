'use client';

import { useState, useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Loader2,
    RefreshCw,
    FileText,
    RotateCcw,
    Search,
    Filter,
    Database,
    Table,
    ArrowLeft,
    Clock,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Briefcase,
    CheckCircle,
    XCircle,
    AlertCircle,
    PlayCircle,
} from 'lucide-react';
import {
    documentsApi,
    OrganizationDocument,
    ServiceJob,
    DocumentDetail,
    jobsApi,
} from '@/lib/api';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { toast } from 'sonner';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface DocumentsTabProps {
    documents: OrganizationDocument[];
    isLoadingDocuments: boolean;
    organizationId?: string;
    documentSearch: string;
    setDocumentSearch: (value: string) => void;
    statusFilter: string;
    setStatusFilter: (value: string) => void;
    retryingDocumentId: string | null;
    handleRetryDocument: (documentId: string) => void;
    handleReembedDocument: (documentId: string, resume?: boolean) => void;
    loadDocuments: () => void;
    getStatusBadge: (
        status: OrganizationDocument['status'],
    ) => React.ReactElement;
    formatFileSize: (bytes: number) => string;
    onDocumentClick: (documentId: string) => void;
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

export function DocumentsTab({
    documents,
    isLoadingDocuments,
    organizationId,
    documentSearch,
    setDocumentSearch,
    statusFilter,
    setStatusFilter,
    retryingDocumentId,
    handleRetryDocument,
    handleReembedDocument,
    loadDocuments,
    getStatusBadge,
    formatFileSize,
    onDocumentClick,
}: DocumentsTabProps) {
    // Helper to get file icon and colors based on file type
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

    // Helper to get file type label
    const getFileType = (fileName: string) => {
        const ext = fileName.split('.').pop()?.toLowerCase() || '';
        return ext.toUpperCase();
    };

    const getSourceLabel = (source?: string) => {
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
    };

    return (
        <>
            {/* Section Header */}
            <div className="mb-4">
                <h2 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900 mb-1">
                    Document Management
                </h2>
                <p className="text-[13px] text-gray-500">
                    View and manage documents uploaded to your organization
                </p>
            </div>

            {/* Documents List Card */}
            <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden">
                {/* Card Header */}
                <div className="px-4 py-3 border-b border-[color:var(--gray-100)]">
                    {/* Search and Filter */}
                    <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-500" />
                            <Input
                                placeholder="Search documents..."
                                value={documentSearch}
                                onChange={(e) =>
                                    setDocumentSearch(e.target.value)
                                }
                                className="pl-9 h-8 rounded-md border border-gray-200 text-[11px] focus:border-primary focus:ring-1 focus:ring-[rgba(0,0,0,0.1)] bg-card"
                            />
                        </div>
                        <Select
                            value={statusFilter}
                            onValueChange={setStatusFilter}
                        >
                            <SelectTrigger className="w-[120px] h-8 rounded-md border border-gray-200 text-[11px] bg-card">
                                <div className="flex items-center gap-1">
                                    <Filter className="h-3 w-3" />
                                    <SelectValue />
                                </div>
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All</SelectItem>
                                <SelectItem value="ready">Ready</SelectItem>
                                <SelectItem value="in-progress">
                                    In Progress
                                </SelectItem>
                                <SelectItem value="failed">Failed</SelectItem>
                            </SelectContent>
                        </Select>
                        <Button
                            variant="secondary"
                            size="sm"
                            onClick={() => loadDocuments()}
                            disabled={isLoadingDocuments || !organizationId}
                            className="rounded-md h-8"
                        >
                            <RefreshCw
                                className={`h-3 w-3 mr-2 ${isLoadingDocuments ? 'animate-spin' : ''}`}
                            />
                            Refresh
                        </Button>
                    </div>
                </div>

                {/* Card Content */}
                <div className="p-1">
                    {!organizationId ? (
                        <div className="text-center py-12 text-gray-500 text-[11px]">
                            <p>Unable to load organization information.</p>
                        </div>
                    ) : isLoadingDocuments ? null : documents.length === 0 ? (
                        <div className="text-center py-12 text-gray-500">
                            <FileText className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                            <p className="text-[11px]">
                                No documents found in your organization.
                            </p>
                        </div>
                    ) : (
                        (() => {
                            const filteredDocuments = documents.filter(
                                (doc) => {
                                    const matchesSearch =
                                        documentSearch === '' ||
                                        doc.originalName
                                            .toLowerCase()
                                            .includes(
                                                documentSearch.toLowerCase(),
                                            );

                                    // Map filter categories to actual statuses
                                    let matchesStatus = true;
                                    if (statusFilter === 'ready') {
                                        matchesStatus = doc.status === 'READY';
                                    } else if (statusFilter === 'in-progress') {
                                        matchesStatus = [
                                            'UPLOADING',
                                            'PROCESSING',
                                            'EMBEDDING',
                                        ].includes(doc.status);
                                    } else if (statusFilter === 'failed') {
                                        matchesStatus = [
                                            'FAILED',
                                            'FAILED_CORRUPTED',
                                            'FAILED_UNSUPPORTED',
                                            'FAILED_TOO_LARGE',
                                            'FAILED_PROCESSING',
                                            'FAILED_EMBEDDING',
                                        ].includes(doc.status);
                                    }
                                    // 'all' filter shows everything

                                    return matchesSearch && matchesStatus;
                                },
                            );

                            if (filteredDocuments.length === 0) {
                                return (
                                    <div className="text-center py-12 text-gray-500">
                                        <Search className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                                        <p className="text-[11px]">
                                            No documents match your search or
                                            filter criteria.
                                        </p>
                                    </div>
                                );
                            }

                            return (
                                <div className="overflow-hidden">
                                    {/* Table Header */}
                                    <div className="grid grid-cols-[240px_140px_80px_1fr] gap-3 px-5 py-2.5 border-b border-[color:var(--gray-100)]">
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Name
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Source
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Size
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Status
                                        </div>
                                    </div>

                                    {/* Table Body */}
                                    <div className="max-h-[400px] overflow-y-auto">
                                        {filteredDocuments.map((doc) => {
                                            const fileIcon = getFileIcon(
                                                doc.originalName,
                                            );
                                            const FileIconComponent =
                                                fileIcon.icon;

                                            return (
                                                <div
                                                    key={doc.id}
                                                    onClick={() =>
                                                        onDocumentClick(doc.id)
                                                    }
                                                    className="grid grid-cols-[240px_140px_80px_1fr] gap-3 items-center px-5 py-3.5 border-b border-[color:var(--gray-100)]/40 hover:bg-gray-50 transition-colors cursor-pointer"
                                                >
                                                    {/* File Name */}
                                                    <div className="flex items-center gap-3 min-w-0">
                                                        <div
                                                            className="w-7 h-7 rounded-md flex items-center justify-center shrink-0 transition-transform hover:scale-105"
                                                            style={{
                                                                background:
                                                                    fileIcon.bg,
                                                                color: fileIcon.color,
                                                            }}
                                                        >
                                                            <FileIconComponent
                                                                size={14}
                                                            />
                                                        </div>
                                                        <div className="min-w-0">
                                                            <div
                                                                className="text-[11px] font-semibold text-gray-900 truncate"
                                                                title={
                                                                    doc.originalName
                                                                }
                                                            >
                                                                {
                                                                    doc.originalName
                                                                }
                                                            </div>
                                                            <div className="text-[9px] text-gray-500 mt-0.5">
                                                                {getFileType(
                                                                    doc.originalName,
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {/* Source */}
                                                    <div className="flex items-center gap-1 min-w-0">
                                                        <span className="text-gray-500 shrink-0">
                                                            <Database
                                                                size={11}
                                                            />
                                                        </span>
                                                        <span
                                                            className="text-[10px] font-medium text-gray-500 truncate"
                                                            title={
                                                                doc
                                                                    .sharepointSite
                                                                    ?.siteName ||
                                                                getSourceLabel(
                                                                    doc.source,
                                                                )
                                                            }
                                                        >
                                                            {doc.sharepointSite
                                                                ?.siteName ||
                                                                getSourceLabel(
                                                                    doc.source,
                                                                )}
                                                        </span>
                                                    </div>

                                                    {/* Size */}
                                                    <div className="text-[10px] text-gray-500 font-medium tabular-nums">
                                                        {formatFileSize(
                                                            doc.filesize,
                                                        )}
                                                    </div>

                                                    {/* Status with Action Buttons */}
                                                    <div className="flex items-center gap-2">
                                                        {getStatusBadge(
                                                            doc.status,
                                                        )}
                                                        {(doc.status ===
                                                            'FAILED_PROCESSING' ||
                                                            doc.status ===
                                                                'PROCESSING' ||
                                                            doc.status ===
                                                                'FAILED' ||
                                                            doc.status ===
                                                                'FAILED_EMBEDDING' ||
                                                            doc.status ===
                                                                'READY' ||
                                                            doc.status ===
                                                                'EMBEDDING') && (
                                                            <div className="flex items-center gap-1">
                                                                <Button
                                                                    variant="ghost"
                                                                    size="sm"
                                                                    onClick={(
                                                                        e,
                                                                    ) => {
                                                                        e.stopPropagation();
                                                                        handleRetryDocument(
                                                                            doc.id,
                                                                        );
                                                                    }}
                                                                    disabled={
                                                                        retryingDocumentId ===
                                                                        doc.id
                                                                    }
                                                                    className="rounded-md h-7 px-2.5 hover:bg-gray-50 cursor-pointer text-[10px]"
                                                                >
                                                                    {retryingDocumentId ===
                                                                    doc.id ? (
                                                                        <>
                                                                            <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                                                                            <span>
                                                                                Processing...
                                                                            </span>
                                                                        </>
                                                                    ) : (
                                                                        <>
                                                                            <RotateCcw
                                                                                size={
                                                                                    12
                                                                                }
                                                                                className="mr-1.5"
                                                                            />
                                                                            <span>
                                                                                Retry
                                                                            </span>
                                                                        </>
                                                                    )}
                                                                </Button>
                                                                {(doc.status ===
                                                                    'FAILED' ||
                                                                    doc.status ===
                                                                        'FAILED_EMBEDDING' ||
                                                                    doc.status ===
                                                                        'READY' ||
                                                                    doc.status ===
                                                                        'EMBEDDING') && (
                                                                    <Button
                                                                        variant="ghost"
                                                                        size="sm"
                                                                        onClick={(
                                                                            e,
                                                                        ) => {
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
                                                                        className="rounded-md h-7 px-2.5 hover:bg-gray-50 cursor-pointer text-[10px]"
                                                                    >
                                                                        {retryingDocumentId ===
                                                                        doc.id ? (
                                                                            <>
                                                                                <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                                                                                <span>
                                                                                    Embedding...
                                                                                </span>
                                                                            </>
                                                                        ) : (
                                                                            <>
                                                                                <RefreshCw
                                                                                    size={
                                                                                        12
                                                                                    }
                                                                                    className="mr-1.5"
                                                                                />
                                                                                <span>
                                                                                    Re-embed
                                                                                </span>
                                                                            </>
                                                                        )}
                                                                    </Button>
                                                                )}
                                                            </div>
                                                        )}
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })()
                    )}
                </div>
            </div>
        </>
    );
}

// ─── DocumentDetailView ──────────────────────────────────────────────────────

export function DocumentDetailView({
    documentId,
    onBack,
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
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-[color:var(--accent-teal)]">
                        <CheckCircle size={10} />
                        Completed
                    </span>
                );
            case 'IN_PROGRESS':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-500">
                        <span className="w-1.5 h-1.5 rounded-full bg-gray-500 animate-pulse" />
                        In Progress
                    </span>
                );
            case 'PENDING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-500">
                        <Clock size={10} />
                        Pending
                    </span>
                );
            case 'FAILED':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[rgba(185,28,28,0.08)] text-[color:var(--destructive)]">
                        <XCircle size={10} />
                        Failed
                    </span>
                );
            default:
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-800">
                        {status}
                    </span>
                );
        }
    };

    const getPhaseBadge = (phase: ServiceJob['documentStatusPhase']) => {
        if (!phase) return null;
        const colors: Record<string, string> = {
            UPLOADING:
                'bg-[rgba(2,132,199,0.08)] text-[color:var(--accent-sky)]',
            PROCESSING: 'bg-amber-50 text-amber-700',
            EMBEDDING: 'bg-violet-50 text-violet-700',
        };
        return (
            <span
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold ${colors[phase] || 'bg-gray-50 text-gray-800'}`}
            >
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

    const getFileType = (fileName: string) => {
        return (fileName.split('.').pop()?.toLowerCase() || '').toUpperCase();
    };

    const formatDate = (dateString: string) => {
        return new Date(dateString).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
        });
    };

    if (isLoadingDocument) {
        return null;
    }

    if (!document) {
        return (
            <div className="space-y-5">
                <button
                    onClick={onBack}
                    className="flex items-center gap-2 text-[11px] font-medium text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                >
                    <ArrowLeft size={14} />
                    Back to Documents
                </button>
                <div className="text-center py-12 text-gray-500">
                    <AlertCircle className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                    <p className="text-[11px]">Document not found.</p>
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
        <div className="space-y-5">
            {/* Back Button */}
            <button
                onClick={onBack}
                className="flex items-center gap-2 text-[11px] font-medium text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
            >
                <ArrowLeft size={14} />
                Back to Documents
            </button>

            {/* Document Info Card */}
            <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden">
                <div className="px-5 py-5">
                    <div className="flex items-start gap-4">
                        <div
                            className="w-10 h-10 rounded-md flex items-center justify-center shrink-0"
                            style={{
                                background: fileIcon.bg,
                                color: fileIcon.color,
                            }}
                        >
                            <FileIconComponent size={20} />
                        </div>
                        <div className="flex-1 min-w-0">
                            <h2 className="font-semibold tracking-[-0.02em] text-[14px] text-gray-900 truncate">
                                {document.originalName}
                            </h2>
                            <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold bg-gray-50 text-gray-500">
                                    {getFileType(document.originalName)}
                                </span>
                                {getStatusBadge(document.status)}
                                <span className="text-[10px] text-gray-500 tabular-nums">
                                    {formatFileSize(document.filesize)}
                                </span>
                                <span className="text-[10px] text-gray-500 flex items-center gap-1 tabular-nums">
                                    <Clock size={10} />
                                    {formatDate(document.createdAt)}
                                </span>
                            </div>
                        </div>
                        {/* Retry / Re-embed Buttons */}
                        {showRetryProcessing && (
                            <div className="flex items-center gap-1 shrink-0">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                        handleRetryDocument(document.id)
                                    }
                                    disabled={
                                        retryingDocumentId === document.id
                                    }
                                    className="rounded-md h-7 px-2.5 bg-gray-50 hover:bg-gray-50 cursor-pointer text-[10px]"
                                >
                                    {retryingDocumentId === document.id ? (
                                        <>
                                            <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                                            <span>Processing...</span>
                                        </>
                                    ) : (
                                        <>
                                            <RotateCcw
                                                size={12}
                                                className="mr-1.5"
                                            />
                                            <span>Retry</span>
                                        </>
                                    )}
                                </Button>
                                {showReembed && (
                                    <>
                                        <Button
                                            variant="ghost"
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
                                            className="rounded-md h-7 px-2.5 bg-gray-50 hover:bg-gray-50 cursor-pointer text-[10px]"
                                        >
                                            {retryingDocumentId ===
                                            document.id ? (
                                                <>
                                                    <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                                                    <span>Embedding...</span>
                                                </>
                                            ) : (
                                                <>
                                                    <RefreshCw
                                                        size={12}
                                                        className="mr-1.5"
                                                    />
                                                    <span>Re-embed</span>
                                                </>
                                            )}
                                        </Button>
                                        <Button
                                            variant="ghost"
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
                                            className="rounded-md h-7 px-2.5 bg-gray-50 hover:bg-gray-50 cursor-pointer text-[10px]"
                                        >
                                            {retryingDocumentId ===
                                            document.id ? (
                                                <>
                                                    <Loader2 className="h-3 w-3 animate-spin mr-1.5" />
                                                    <span>Retrying...</span>
                                                </>
                                            ) : (
                                                <>
                                                    <PlayCircle
                                                        size={12}
                                                        className="mr-1.5"
                                                    />
                                                    <span>Retry chunks</span>
                                                </>
                                            )}
                                        </Button>
                                    </>
                                )}
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* Jobs Section */}
            <div>
                <h3 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900 mb-1">
                    Processing Jobs
                </h3>
                <p className="text-[13px] text-gray-500 mb-4">
                    All jobs associated with this document
                </p>
            </div>

            <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden">
                {/* Jobs Header */}
                <div className="px-4 py-3 border-b border-[color:var(--gray-100)] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <Briefcase size={14} className="text-gray-500" />
                        <span className="text-[11px] font-semibold text-gray-900">
                            Jobs
                        </span>
                        {!isLoadingJobs && (
                            <span className="text-[10px] text-gray-500">
                                ({jobs.length})
                            </span>
                        )}
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={loadJobs}
                        disabled={isLoadingJobs}
                        className="rounded-md h-8"
                    >
                        <RefreshCw
                            className={`h-3 w-3 mr-2 ${isLoadingJobs ? 'animate-spin' : ''}`}
                        />
                        Refresh
                    </Button>
                </div>

                {/* Jobs Content */}
                <div className="p-1">
                    {isLoadingJobs ? null : jobs.length === 0 ? (
                        <div className="text-center py-12 text-gray-500">
                            <Briefcase className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                            <p className="text-[11px]">
                                No jobs found for this document.
                            </p>
                        </div>
                    ) : (
                        <div className="overflow-hidden">
                            {/* Table Header */}
                            <div className="grid grid-cols-[1fr_140px_100px_120px] gap-3 px-5 py-2.5 border-b border-[color:var(--gray-100)]">
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                    Job
                                </div>
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                    Phase
                                </div>
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                    Status
                                </div>
                                <button
                                    onClick={() =>
                                        setJobSortOrder((prev) =>
                                            prev === 'desc' ? 'asc' : 'desc',
                                        )
                                    }
                                    className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                                >
                                    Date
                                    {jobSortOrder === 'desc' ? (
                                        <ChevronDown size={10} />
                                    ) : (
                                        <ChevronUp size={10} />
                                    )}
                                </button>
                            </div>

                            {/* Table Body */}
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
                                        const isChildJob =
                                            job.parentJob !== null;
                                        const isExpanded = expandedJobIds.has(
                                            job.id,
                                        );

                                        return (
                                            <div key={job.id}>
                                                <div
                                                    className={`grid grid-cols-[1fr_140px_100px_120px] gap-3 items-center px-5 py-3.5 border-b border-[color:var(--gray-100)]/40 hover:bg-gray-50 transition-colors ${hasChildren ? 'cursor-pointer' : ''}`}
                                                    onClick={
                                                        hasChildren
                                                            ? () =>
                                                                  toggleJobExpanded(
                                                                      job.id,
                                                                  )
                                                            : undefined
                                                    }
                                                >
                                                    {/* Task Name & Description */}
                                                    <div className="flex items-center gap-2.5 min-w-0">
                                                        {hasChildren && (
                                                            <span className="shrink-0 text-gray-500">
                                                                {isExpanded ? (
                                                                    <ChevronDown
                                                                        size={
                                                                            12
                                                                        }
                                                                    />
                                                                ) : (
                                                                    <ChevronRight
                                                                        size={
                                                                            12
                                                                        }
                                                                    />
                                                                )}
                                                            </span>
                                                        )}
                                                        <div className="min-w-0">
                                                            <div className="text-[11px] font-semibold text-gray-900 truncate">
                                                                {job.jobName}
                                                            </div>
                                                            <div
                                                                className="text-[9px] text-gray-500 mt-0.5 truncate"
                                                                title={
                                                                    job.description
                                                                }
                                                            >
                                                                {isChildJob ? (
                                                                    <>
                                                                        <span className="text-gray-500">
                                                                            Parent:{' '}
                                                                        </span>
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
                                                    <div className="text-[10px] text-gray-500 font-medium tabular-nums">
                                                        {formatDate(
                                                            job.createdAt,
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Expanded Child Jobs */}
                                                {hasChildren && isExpanded && (
                                                    <div className="bg-gray-50/60 border-b border-[color:var(--gray-100)]/40">
                                                        {job.childJobs.map(
                                                            (child) => (
                                                                <div
                                                                    key={
                                                                        child.id
                                                                    }
                                                                    className="grid grid-cols-[1fr_140px_100px_120px] gap-3 items-center pl-12 pr-5 py-2.5 border-b border-[color:var(--gray-100)]/20 last:border-b-0"
                                                                >
                                                                    <div className="text-[10px] text-gray-500 truncate">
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
                                                                    <div className="text-[10px] text-gray-500 font-medium tabular-nums">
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
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
}
