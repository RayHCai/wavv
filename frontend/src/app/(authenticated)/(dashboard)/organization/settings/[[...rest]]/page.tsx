'use client';

import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Loader2,
    RefreshCw,
    FileText,
    RotateCcw,
    Search,
    Filter,
    Users,
    Building2,
    Database,
    Table,
    X,
    Check,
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
    Pencil,
} from 'lucide-react';
import {
    sharepointApi,
    organizationApi,
    documentsApi,
    OrganizationDocument,
    OrganizationDocumentsResponse,
    OrganizationDetails,
    jobsApi,
    ServiceJob,
    DocumentDetail,
} from '@/lib/api';
import { MembersTab } from '@/components/organization/MembersTab';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { useUser } from '@/contexts/UserContext';
import { PermissionGuard } from '@/components/auth/PermissionGuard';
import { toast } from 'sonner';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

interface SharePointSite {
    id: string;
    name: string;
    displayName: string;
    webUrl: string;
    description?: string;
}

interface SelectedSite {
    id: string;
    siteId: string;
    siteName: string;
    webUrl: string;
}

type TabType = 'documents' | 'users' | 'sharepoint' | 'organization';

export default function SettingsPage() {
    const { isLoaded, getToken } = useAuth();
    const { user, isLoading: isUserLoading } = useUser();

    // Tab state
    const [activeTab, setActiveTab] = useState<TabType>('documents');
    const [indicatorStyle, setIndicatorStyle] = useState({
        left: 0,
        width: 0,
    });
    const tabRefs = useRef<{ [key: string]: HTMLButtonElement | null }>({});
    const [sites, setSites] = useState<SharePointSite[]>([]);
    const [, setSelectedSites] = useState<SelectedSite[]>([]);
    const [selectedSiteIds, setSelectedSiteIds] = useState<Set<string>>(
        new Set(),
    );
    const [isLoadingSites, setIsLoadingSites] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Documents state
    const [documents, setDocuments] = useState<OrganizationDocument[]>([]);
    const [isLoadingDocuments, setIsLoadingDocuments] = useState(false);
    const [retryingDocumentId, setRetryingDocumentId] = useState<string | null>(
        null,
    );
    const [documentSearch, setDocumentSearch] = useState('');
    const [statusFilter, setStatusFilter] = useState<string>('all');
    const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(
        null,
    );

    const organizationId = user?.organization?.id;

    // Update indicator position when active tab changes
    useEffect(() => {
        const activeTabElement = tabRefs.current[activeTab];
        if (activeTabElement) {
            const { offsetLeft, offsetWidth } = activeTabElement;
            setIndicatorStyle({
                left: offsetLeft,
                width: offsetWidth,
            });
        }
    }, [activeTab]);

    useEffect(() => {
        if (isLoaded && organizationId) {
            loadSharePointData();
            loadDocuments(organizationId);
        }
    }, [isLoaded, getToken, organizationId]);

    const loadDocuments = async (orgId?: string) => {
        const targetOrgId = orgId || organizationId;
        if (!targetOrgId) return;

        try {
            setIsLoadingDocuments(true);
            const token = await getToken();
            if (!token) return;

            const response = await documentsApi.getOrganizationDocuments(
                token,
                targetOrgId,
            );
            // Handle both array response and wrapped object response
            const docs = Array.isArray(response.data)
                ? response.data
                : (response.data as OrganizationDocumentsResponse)?.documents ||
                  [];
            setDocuments(docs);
        } catch (err) {
            console.error('Error loading documents:', err);
            const errorMessage =
                err instanceof Error ? err.message : 'Failed to load documents';
            toast.error(errorMessage);
        } finally {
            setIsLoadingDocuments(false);
        }
    };

    const handleRetryDocument = async (documentId: string) => {
        try {
            setRetryingDocumentId(documentId);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await documentsApi.retryDocument(token, documentId);
            toast.success('Document processing restarted successfully');
            // Reload documents to get updated status
            await loadDocuments();
        } catch (err) {
            console.error('Error retrying document:', err);
            const errorMessage =
                err instanceof Error ? err.message : 'Failed to retry document';
            toast.error(errorMessage);
        } finally {
            setRetryingDocumentId(null);
        }
    };

    const handleReembedDocument = async (
        documentId: string,
        resume = false,
    ) => {
        try {
            setRetryingDocumentId(documentId);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            await documentsApi.reembedDocument(token, documentId, resume);
            toast.success(
                resume
                    ? 'Retrying failed chunks started successfully'
                    : 'Document re-embedding started successfully',
            );
            // Reload documents to get updated status
            await loadDocuments();
        } catch (err) {
            console.error('Error re-embedding document:', err);
            const errorMessage =
                err instanceof Error
                    ? err.message
                    : 'Failed to re-embed document';
            toast.error(errorMessage);
        } finally {
            setRetryingDocumentId(null);
        }
    };

    const getStatusBadge = (status: OrganizationDocument['status']) => {
        switch (status) {
            case 'READY':
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]">
                        Ready
                    </span>
                );
            case 'UPLOADING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-muted)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ink-muted)] animate-pulse" />
                        Uploading
                    </span>
                );
            case 'PROCESSING':
            case 'EMBEDDING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-muted)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ink-muted)] animate-pulse" />
                        Processing
                    </span>
                );
            case 'FAILED':
            case 'FAILED_CORRUPTED':
            case 'FAILED_UNSUPPORTED':
            case 'FAILED_TOO_LARGE':
            case 'FAILED_PROCESSING':
            case 'FAILED_EMBEDDING':
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[rgba(185,28,28,0.08)] text-[color:var(--destructive)]">
                        Error
                    </span>
                );
            case 'DELETING':
            case 'DELETED':
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]">
                        {status === 'DELETING' ? 'Deleting' : 'Deleted'}
                    </span>
                );
            default:
                return (
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]">
                        {status}
                    </span>
                );
        }
    };

    const formatFileSize = (bytes: number) => {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    };

    const loadSharePointData = async () => {
        try {
            setIsLoadingSites(true);
            setError(null);
            const token = await getToken();
            if (!token) return;

            // Load available sites and selected sites in parallel
            const [sitesResponse, selectedResponse] = await Promise.all([
                sharepointApi
                    .getSites(token)
                    .catch(() => ({ data: { sites: [] } })),
                sharepointApi
                    .getSelectedSites(token)
                    .catch(() => ({ data: { selectedSites: [] } })),
            ]);

            if (sitesResponse.data?.sites) {
                setSites(sitesResponse.data.sites);
            }

            if (selectedResponse.data?.selectedSites) {
                setSelectedSites(selectedResponse.data.selectedSites);
                setSelectedSiteIds(
                    new Set(
                        selectedResponse.data.selectedSites.map(
                            (s) => s.siteId,
                        ),
                    ),
                );
            }
        } catch (err) {
            console.error('Error loading SharePoint data:', err);
            setError(
                err instanceof Error
                    ? err.message
                    : 'Failed to load SharePoint data',
            );
        } finally {
            setIsLoadingSites(false);
        }
    };

    const toggleSite = (siteId: string) => {
        const newSelected = new Set(selectedSiteIds);
        if (newSelected.has(siteId)) {
            newSelected.delete(siteId);
        } else {
            newSelected.add(siteId);
        }
        setSelectedSiteIds(newSelected);
    };

    const handleSaveSites = async () => {
        try {
            setIsSaving(true);
            setError(null);
            const token = await getToken();
            if (!token) {
                setError('Authentication required');
                return;
            }

            const sitesToSave = sites
                .filter((site) => selectedSiteIds.has(site.id))
                .map((site) => ({
                    id: site.id,
                    name: site.displayName || site.name,
                    webUrl: site.webUrl,
                }));

            await sharepointApi.saveSelectedSites(token, sitesToSave);

            // Reload selected sites
            const selectedResponse =
                await sharepointApi.getSelectedSites(token);
            if (selectedResponse.data?.selectedSites) {
                setSelectedSites(selectedResponse.data.selectedSites);
            }

            toast.success('SharePoint sites updated successfully');
        } catch (err) {
            console.error('Error saving selected sites:', err);
            const message =
                err instanceof Error
                    ? err.message
                    : 'Failed to save selected sites';
            setError(message);
            toast.error(message);
        } finally {
            setIsSaving(false);
        }
    };

    if (!isLoaded || isUserLoading) {
        return null;
    }

    const tabs: { id: TabType; label: string; icon: React.ReactNode }[] = [
        {
            id: 'documents',
            label: 'Documents',
            icon: <FileText className="h-3 w-3" />,
        },
        { id: 'users', label: 'Users', icon: <Users className="h-3 w-3" /> },
        {
            id: 'sharepoint',
            label: 'SharePoint',
            icon: <Building2 className="h-3 w-3" />,
        },
        {
            id: 'organization',
            label: 'Organization',
            icon: <Building2 className="h-3 w-3" />,
        },
    ];

    return (
        <PermissionGuard
            scope="organization"
            permission="ORG_EDIT"
            redirectTo="/home"
        >
            <div className="h-full overflow-auto bg-[var(--paper-bg)] relative">
                {/* Top Tab Bar */}
                <motion.header
                    className="sticky top-0 z-10 flex items-center justify-center h-[43px] bg-[var(--paper-bg)]/85 backdrop-blur-xl border-b border-[color:var(--border)]"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    <nav className="relative flex items-stretch gap-1">
                        {tabs.map((tab) => (
                            <button
                                key={tab.id}
                                ref={(el) => {
                                    tabRefs.current[tab.id] = el;
                                }}
                                onClick={() => setActiveTab(tab.id)}
                                className={`relative flex items-center gap-2 px-5 py-2 text-[11px] font-medium transition-all duration-300 ease-out cursor-pointer rounded-lg ${
                                    activeTab === tab.id
                                        ? 'text-[color:var(--ink)] bg-[var(--surface-subtle)]'
                                        : 'text-[color:var(--ink-muted)] hover:text-[color:var(--ink-soft)] hover:bg-[var(--surface-subtle)]/50'
                                }`}
                            >
                                <span
                                    className={`flex items-center transition-all duration-300 ${activeTab === tab.id ? 'opacity-100 scale-100' : 'opacity-60 scale-95'}`}
                                >
                                    {tab.icon}
                                </span>
                                <span className="relative">{tab.label}</span>
                            </button>
                        ))}
                        {/* Sliding active indicator */}
                        <div
                            className="absolute bottom-0 h-[2px] bg-gradient-to-r from-[var(--primary)] to-[var(--accent-teal)] rounded-full transition-all duration-500 ease-out"
                            style={{
                                left: `${indicatorStyle.left + indicatorStyle.width * 0.15}px`,
                                width: `${indicatorStyle.width * 0.7}px`,
                            }}
                        />
                    </nav>
                </motion.header>

                {/* Tab Content */}
                <motion.div
                    className="w-full pl-6 pr-6 py-6 pb-12 relative z-[1]"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
                >
                    <div className="max-w-[900px] mx-auto">
                        <div className="grid [&>div]:col-start-1 [&>div]:row-start-1">
                            <div
                                className={`transition-opacity duration-200 ease-out ${activeTab === 'documents' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                            >
                                {selectedDocumentId ? (
                                    <DocumentDetailView
                                        documentId={selectedDocumentId}
                                        onBack={() =>
                                            setSelectedDocumentId(null)
                                        }
                                        handleRetryDocument={
                                            handleRetryDocument
                                        }
                                        handleReembedDocument={
                                            handleReembedDocument
                                        }
                                        retryingDocumentId={retryingDocumentId}
                                        getStatusBadge={getStatusBadge}
                                        formatFileSize={formatFileSize}
                                        getToken={getToken}
                                    />
                                ) : (
                                    <DocumentsTab
                                        documents={documents}
                                        isLoadingDocuments={isLoadingDocuments}
                                        organizationId={organizationId}
                                        documentSearch={documentSearch}
                                        setDocumentSearch={setDocumentSearch}
                                        statusFilter={statusFilter}
                                        setStatusFilter={setStatusFilter}
                                        retryingDocumentId={retryingDocumentId}
                                        handleRetryDocument={
                                            handleRetryDocument
                                        }
                                        handleReembedDocument={
                                            handleReembedDocument
                                        }
                                        loadDocuments={loadDocuments}
                                        getStatusBadge={getStatusBadge}
                                        formatFileSize={formatFileSize}
                                        onDocumentClick={(id) =>
                                            setSelectedDocumentId(id)
                                        }
                                    />
                                )}
                            </div>

                            <div
                                className={`transition-opacity duration-200 ease-out ${activeTab === 'users' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                            >
                                <MembersTab organizationId={organizationId} />
                            </div>

                            <div
                                className={`transition-opacity duration-200 ease-out ${activeTab === 'sharepoint' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                            >
                                <SharePointTab
                                    sites={sites}
                                    selectedSiteIds={selectedSiteIds}
                                    isLoadingSites={isLoadingSites}
                                    error={error}
                                    isSaving={isSaving}
                                    toggleSite={toggleSite}
                                    handleSaveSites={handleSaveSites}
                                    loadSharePointData={loadSharePointData}
                                />
                            </div>

                            <div
                                className={`transition-opacity duration-200 ease-out ${activeTab === 'organization' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                            >
                                <OrganizationTab
                                    organizationId={organizationId}
                                />
                            </div>
                        </div>
                    </div>
                </motion.div>
            </div>

            {/* Member removal is now handled within MembersTab */}
        </PermissionGuard>
    );
}

// Tab Components
interface DocumentsTabProps {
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

function DocumentsTab({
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
                color: 'var(--ink-soft)',
                bg: 'var(--surface-subtle)',
            };
        }
        return {
            icon: FileText,
            color: 'var(--ink-muted)',
            bg: 'var(--surface-subtle)',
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
            <div className="mb-5">
                <h2 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)] mb-1">
                    Document Management
                </h2>
                <p className="text-[13px] text-[color:var(--ink-muted)]">
                    View and manage documents uploaded to your organization
                </p>
            </div>

            {/* Documents List Card */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                {/* Card Header */}
                <div className="px-5 py-4 border-b border-[color:var(--border-light)]">
                    {/* Search and Filter */}
                    <div className="flex items-center gap-2">
                        <div className="relative flex-1">
                            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[color:var(--ink-muted)]" />
                            <Input
                                placeholder="Search documents..."
                                value={documentSearch}
                                onChange={(e) =>
                                    setDocumentSearch(e.target.value)
                                }
                                className="pl-9 h-8 rounded-md border border-[color:var(--border)] text-[11px] focus:border-[var(--primary)] focus:ring-1 focus:ring-[rgba(12,74,110,0.2)] bg-[var(--surface-raised)]"
                            />
                        </div>
                        <Select
                            value={statusFilter}
                            onValueChange={setStatusFilter}
                        >
                            <SelectTrigger className="w-[120px] h-8 rounded-md border border-[color:var(--border)] text-[11px] bg-[var(--surface-raised)]">
                                <div className="flex items-center gap-1.5">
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
                <div className="p-1.5">
                    {!organizationId ? (
                        <div className="text-center py-12 text-[color:var(--ink-muted)] text-[11px]">
                            <p>Unable to load organization information.</p>
                        </div>
                    ) : isLoadingDocuments ? null : documents.length === 0 ? (
                        <div className="text-center py-12 text-[color:var(--ink-muted)]">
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
                                    <div className="text-center py-12 text-[color:var(--ink-muted)]">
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
                                    <div className="grid grid-cols-[240px_140px_80px_1fr] gap-3 px-5 py-2.5 border-b border-[color:var(--border-light)]">
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Name
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Source
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Size
                                        </div>
                                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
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
                                                    className="grid grid-cols-[240px_140px_80px_1fr] gap-3 items-center px-5 py-3.5 border-b border-[color:var(--border-light)]/40 hover:bg-[var(--surface-subtle)] transition-colors cursor-pointer"
                                                >
                                                    {/* File Name */}
                                                    <div className="flex items-center gap-3 min-w-0">
                                                        <div
                                                            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 transition-transform hover:scale-105"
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
                                                                className="text-[11px] font-semibold text-[color:var(--ink)] truncate"
                                                                title={
                                                                    doc.originalName
                                                                }
                                                            >
                                                                {
                                                                    doc.originalName
                                                                }
                                                            </div>
                                                            <div className="text-[9px] text-[color:var(--ink-muted)] mt-0.5">
                                                                {getFileType(
                                                                    doc.originalName,
                                                                )}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    {/* Source */}
                                                    <div className="flex items-center gap-1.5 min-w-0">
                                                        <span className="text-[color:var(--ink-muted)] shrink-0">
                                                            <Database
                                                                size={11}
                                                            />
                                                        </span>
                                                        <span
                                                            className="text-[10px] font-medium text-[color:var(--ink-muted)] truncate"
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
                                                    <div className="text-[10px] text-[color:var(--ink-muted)] font-medium tabular-nums">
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
                                                            <div className="flex items-center gap-1.5">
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
                                                                    className="rounded-md h-7 px-2.5 hover:bg-[var(--surface-subtle)] cursor-pointer text-[10px]"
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
                                                                        className="rounded-md h-7 px-2.5 hover:bg-[var(--surface-subtle)] cursor-pointer text-[10px]"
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

// Document Detail View
interface DocumentDetailViewProps {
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

function DocumentDetailView({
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
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--accent-teal)]">
                        <CheckCircle size={10} />
                        Completed
                    </span>
                );
            case 'IN_PROGRESS':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-muted)]">
                        <span className="w-1.5 h-1.5 rounded-full bg-[var(--ink-muted)] animate-pulse" />
                        In Progress
                    </span>
                );
            case 'PENDING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-muted)]">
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
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]">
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
                className={`inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold ${colors[phase] || 'bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]'}`}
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
                color: 'var(--ink-soft)',
                bg: 'var(--surface-subtle)',
            };
        }
        return {
            icon: FileText,
            color: 'var(--ink-muted)',
            bg: 'var(--surface-subtle)',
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
                    className="flex items-center gap-2 text-[11px] font-medium text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors cursor-pointer"
                >
                    <ArrowLeft size={14} />
                    Back to Documents
                </button>
                <div className="text-center py-12 text-[color:var(--ink-muted)]">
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
                className="flex items-center gap-2 text-[11px] font-medium text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors cursor-pointer"
            >
                <ArrowLeft size={14} />
                Back to Documents
            </button>

            {/* Document Info Card */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                <div className="px-5 py-5">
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
                            <h2 className="font-serif font-semibold tracking-[-0.02em] text-[14px] text-[color:var(--ink)] truncate">
                                {document.originalName}
                            </h2>
                            <div className="flex items-center gap-3 mt-1.5 flex-wrap">
                                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-[var(--surface-subtle)] text-[color:var(--ink-muted)]">
                                    {getFileType(document.originalName)}
                                </span>
                                {getStatusBadge(document.status)}
                                <span className="text-[10px] text-[color:var(--ink-muted)] tabular-nums">
                                    {formatFileSize(document.filesize)}
                                </span>
                                <span className="text-[10px] text-[color:var(--ink-muted)] flex items-center gap-1 tabular-nums">
                                    <Clock size={10} />
                                    {formatDate(document.createdAt)}
                                </span>
                            </div>
                        </div>
                        {/* Retry / Re-embed Buttons */}
                        {showRetryProcessing && (
                            <div className="flex items-center gap-1.5 shrink-0">
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    onClick={() =>
                                        handleRetryDocument(document.id)
                                    }
                                    disabled={
                                        retryingDocumentId === document.id
                                    }
                                    className="rounded-md h-7 px-2.5 bg-[var(--surface-subtle)] hover:bg-[var(--surface-subtle)] cursor-pointer text-[10px]"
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
                                            className="rounded-md h-7 px-2.5 bg-[var(--surface-subtle)] hover:bg-[var(--surface-subtle)] cursor-pointer text-[10px]"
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
                                            className="rounded-md h-7 px-2.5 bg-[var(--surface-subtle)] hover:bg-[var(--surface-subtle)] cursor-pointer text-[10px]"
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
                <h3 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)] mb-1">
                    Processing Jobs
                </h3>
                <p className="text-[13px] text-[color:var(--ink-muted)] mb-4">
                    All jobs associated with this document
                </p>
            </div>

            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                {/* Jobs Header */}
                <div className="px-5 py-4 border-b border-[color:var(--border-light)] flex items-center justify-between">
                    <div className="flex items-center gap-2">
                        <Briefcase
                            size={14}
                            className="text-[color:var(--ink-muted)]"
                        />
                        <span className="text-[11px] font-semibold text-[color:var(--ink)]">
                            Jobs
                        </span>
                        {!isLoadingJobs && (
                            <span className="text-[10px] text-[color:var(--ink-muted)]">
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
                <div className="p-1.5">
                    {isLoadingJobs ? null : jobs.length === 0 ? (
                        <div className="text-center py-12 text-[color:var(--ink-muted)]">
                            <Briefcase className="h-10 w-10 mx-auto mb-2.5 opacity-40" />
                            <p className="text-[11px]">
                                No jobs found for this document.
                            </p>
                        </div>
                    ) : (
                        <div className="overflow-hidden">
                            {/* Table Header */}
                            <div className="grid grid-cols-[1fr_140px_100px_120px] gap-3 px-5 py-2.5 border-b border-[color:var(--border-light)]">
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    Job
                                </div>
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    Phase
                                </div>
                                <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    Status
                                </div>
                                <button
                                    onClick={() =>
                                        setJobSortOrder((prev) =>
                                            prev === 'desc' ? 'asc' : 'desc',
                                        )
                                    }
                                    className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors cursor-pointer"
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
                                                    className={`grid grid-cols-[1fr_140px_100px_120px] gap-3 items-center px-5 py-3.5 border-b border-[color:var(--border-light)]/40 hover:bg-[var(--surface-subtle)] transition-colors ${hasChildren ? 'cursor-pointer' : ''}`}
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
                                                            <span className="shrink-0 text-[color:var(--ink-muted)]">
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
                                                            <div className="text-[11px] font-semibold text-[color:var(--ink)] truncate">
                                                                {job.jobName}
                                                            </div>
                                                            <div
                                                                className="text-[9px] text-[color:var(--ink-muted)] mt-0.5 truncate"
                                                                title={
                                                                    job.description
                                                                }
                                                            >
                                                                {isChildJob ? (
                                                                    <>
                                                                        <span className="text-[color:var(--ink-muted)]">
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
                                                    <div className="text-[10px] text-[color:var(--ink-muted)] font-medium tabular-nums">
                                                        {formatDate(
                                                            job.createdAt,
                                                        )}
                                                    </div>
                                                </div>

                                                {/* Expanded Child Jobs */}
                                                {hasChildren && isExpanded && (
                                                    <div className="bg-[var(--surface-subtle)]/60 border-b border-[color:var(--border-light)]/40">
                                                        {job.childJobs.map(
                                                            (child) => (
                                                                <div
                                                                    key={
                                                                        child.id
                                                                    }
                                                                    className="grid grid-cols-[1fr_140px_100px_120px] gap-3 items-center pl-12 pr-5 py-2.5 border-b border-[color:var(--border-light)]/20 last:border-b-0"
                                                                >
                                                                    <div className="text-[10px] text-[color:var(--ink-muted)] truncate">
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
                                                                    <div className="text-[10px] text-[color:var(--ink-muted)] font-medium tabular-nums">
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

interface OrganizationTabProps {
    organizationId?: string;
}

function OrganizationTab({ organizationId }: OrganizationTabProps) {
    const { getToken } = useAuth();
    const { user, refreshUser } = useUser();
    const [orgDetails, setOrgDetails] = useState<OrganizationDetails | null>(
        null,
    );
    const [isLoading, setIsLoading] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [nameInput, setNameInput] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    // Shell limits state
    const [isEditingLimits, setIsEditingLimits] = useState(false);
    const [userLimitInput, setUserLimitInput] = useState('');
    const [documentLimitInput, setDocumentLimitInput] = useState('');
    const [chatLimitInput, setChatLimitInput] = useState('');
    const [isSavingLimits, setIsSavingLimits] = useState(false);

    useEffect(() => {
        if (organizationId) {
            loadOrgDetails();
        }
    }, [organizationId]);

    const loadOrgDetails = async () => {
        if (!organizationId) return;
        try {
            setIsLoading(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.getOrganization(
                token,
                organizationId,
            );
            if (response.data) {
                setOrgDetails(response.data);
                setNameInput(response.data.name);
                setUserLimitInput(
                    response.data.userLimit !== null &&
                        response.data.userLimit !== undefined
                        ? String(response.data.userLimit)
                        : '',
                );
                setDocumentLimitInput(
                    response.data.documentLimit !== null &&
                        response.data.documentLimit !== undefined
                        ? String(response.data.documentLimit)
                        : '',
                );
                setChatLimitInput(
                    response.data.chatLimit !== null &&
                        response.data.chatLimit !== undefined
                        ? String(response.data.chatLimit)
                        : '',
                );
            }
        } catch {
            toast.error('Failed to load organization details');
        } finally {
            setIsLoading(false);
        }
    };

    const handleRename = async () => {
        if (!organizationId || !nameInput.trim()) return;
        try {
            setIsSaving(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.renameOrganization(
                token,
                organizationId,
                nameInput.trim(),
            );
            if (response.data) {
                setOrgDetails(response.data);
                setIsEditing(false);
                await refreshUser();
                toast.success('Organization renamed successfully');
            }
        } catch {
            toast.error('Failed to rename organization');
        } finally {
            setIsSaving(false);
        }
    };

    const handleCancelEdit = () => {
        setIsEditing(false);
        setNameInput(orgDetails?.name || user?.organization?.name || '');
    };

    const handleSaveLimits = async () => {
        if (!organizationId) return;
        try {
            setIsSavingLimits(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.updateLimits(
                token,
                organizationId,
                {
                    userLimit:
                        userLimitInput === '' ? null : Number(userLimitInput),
                    documentLimit:
                        documentLimitInput === ''
                            ? null
                            : Number(documentLimitInput),
                    chatLimit:
                        chatLimitInput === '' ? null : Number(chatLimitInput),
                },
            );
            if (response.data) {
                setOrgDetails((prev) =>
                    prev ? { ...prev, ...response.data } : prev,
                );
                setIsEditingLimits(false);
                toast.success('Limits updated successfully');
            }
        } catch {
            toast.error('Failed to update limits');
        } finally {
            setIsSavingLimits(false);
        }
    };

    const handleCancelLimitsEdit = () => {
        setIsEditingLimits(false);
        setUserLimitInput(
            orgDetails?.userLimit !== null &&
                orgDetails?.userLimit !== undefined
                ? String(orgDetails.userLimit)
                : '',
        );
        setDocumentLimitInput(
            orgDetails?.documentLimit !== null &&
                orgDetails?.documentLimit !== undefined
                ? String(orgDetails.documentLimit)
                : '',
        );
        setChatLimitInput(
            orgDetails?.chatLimit !== null &&
                orgDetails?.chatLimit !== undefined
                ? String(orgDetails.chatLimit)
                : '',
        );
    };

    const displayName =
        orgDetails?.name || user?.organization?.name || '\u2014';
    const memberCount = orgDetails?._count?.users ?? orgDetails?.users?.length;
    const documentCount = orgDetails?._count?.documents;
    const chatCount = orgDetails?._count?.chatConversations;
    const createdAt = orgDetails?.createdAt;

    return (
        <>
            {/* Section Header */}
            <div className="mb-5">
                <h2 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)] mb-1">
                    Organization
                </h2>
                <p className="text-[13px] text-[color:var(--ink-muted)]">
                    General settings for your organization
                </p>
            </div>

            {/* Organization Name Card */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden mb-4">
                <div className="px-5 py-4 border-b border-[color:var(--border-light)]">
                    <h3 className="font-serif font-semibold tracking-[-0.02em] text-[12px] text-[color:var(--ink)] mb-0.5">
                        Organization Name
                    </h3>
                    <p className="text-[10px] text-[color:var(--ink-muted)]">
                        The display name for your organization
                    </p>
                </div>
                <div className="p-5">
                    {isLoading ? (
                        <div className="flex items-center gap-2 text-[color:var(--ink-muted)]">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span className="text-[11px]">Loading...</span>
                        </div>
                    ) : isEditing ? (
                        <div className="flex items-center gap-2">
                            <Input
                                value={nameInput}
                                onChange={(e) => setNameInput(e.target.value)}
                                className="h-8 text-[11px] rounded-lg border-[1.5px] border-[color:var(--border)] focus:border-[var(--primary)] focus:ring-1 focus:ring-[rgba(12,74,110,0.2)] max-w-xs"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleRename();
                                    if (e.key === 'Escape') handleCancelEdit();
                                }}
                                autoFocus
                            />
                            <Button
                                size="sm"
                                onClick={handleRename}
                                disabled={
                                    isSaving ||
                                    !nameInput.trim() ||
                                    nameInput.trim() === displayName
                                }
                                className="h-8 text-[11px]"
                            >
                                {isSaving ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    <Check className="h-3 w-3" />
                                )}
                            </Button>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleCancelEdit}
                                disabled={isSaving}
                                className="h-8 text-[11px]"
                            >
                                <X className="h-3 w-3" />
                            </Button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-3">
                            <span className="text-[13px] font-medium text-[color:var(--ink)]">
                                {displayName}
                            </span>
                            <button
                                onClick={() => setIsEditing(true)}
                                className="text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors cursor-pointer"
                            >
                                <Pencil className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Organization Details Card */}
            {!isLoading && orgDetails && (
                <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                    <div className="px-5 py-4 border-b border-[color:var(--border-light)]">
                        <h3 className="font-serif font-semibold tracking-[-0.02em] text-[12px] text-[color:var(--ink)] mb-0.5">
                            Details
                        </h3>
                        <p className="text-[10px] text-[color:var(--ink-muted)]">
                            Information about your organization
                        </p>
                    </div>
                    <div className="divide-y divide-[color:var(--border-light)]">
                        <div className="flex items-center justify-between px-5 py-3">
                            <span className="text-[11px] text-[color:var(--ink-muted)]">
                                Organization ID
                            </span>
                            <span className="text-[11px] text-[color:var(--ink)]">
                                {organizationId}
                            </span>
                        </div>
                        {memberCount !== undefined && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Members
                                </span>
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {memberCount}
                                </span>
                            </div>
                        )}
                        {documentCount !== undefined && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Documents
                                </span>
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {documentCount}
                                </span>
                            </div>
                        )}
                        {createdAt && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Created
                                </span>
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {new Date(createdAt).toLocaleDateString(
                                        'en-US',
                                        {
                                            year: 'numeric',
                                            month: 'long',
                                            day: 'numeric',
                                        },
                                    )}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Shell Limits Card */}
            {!isLoading && orgDetails && (
                <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden mt-4">
                    <div className="flex items-center justify-between px-5 py-4 border-b border-[color:var(--border-light)]">
                        <div>
                            <h3 className="font-serif font-semibold tracking-[-0.02em] text-[12px] text-[color:var(--ink)] mb-0.5">
                                Shell Limits
                            </h3>
                            <p className="text-[10px] text-[color:var(--ink-muted)]">
                                Maximum resources allowed for this organization
                                (leave blank for unlimited)
                            </p>
                        </div>
                        {!isEditingLimits && (
                            <button
                                onClick={() => setIsEditingLimits(true)}
                                className="text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors cursor-pointer"
                            >
                                <Pencil className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                    <div className="divide-y divide-[color:var(--border-light)]">
                        {/* Users limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Users
                                </span>
                                <span className="ml-2 text-[10px] text-[color:var(--border)]">
                                    {memberCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={userLimitInput}
                                    onChange={(e) =>
                                        setUserLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-lg border-[1.5px] border-[color:var(--border)] tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {orgDetails.userLimit !== null &&
                                    orgDetails.userLimit !== undefined
                                        ? orgDetails.userLimit
                                        : '∞'}
                                </span>
                            )}
                        </div>

                        {/* Documents limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Documents
                                </span>
                                <span className="ml-2 text-[10px] text-[color:var(--border)]">
                                    {documentCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={documentLimitInput}
                                    onChange={(e) =>
                                        setDocumentLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-lg border-[1.5px] border-[color:var(--border)] tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {orgDetails.documentLimit !== null &&
                                    orgDetails.documentLimit !== undefined
                                        ? orgDetails.documentLimit
                                        : '∞'}
                                </span>
                            )}
                        </div>

                        {/* Chats limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                    Chats
                                </span>
                                <span className="ml-2 text-[10px] text-[color:var(--border)]">
                                    {chatCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={chatLimitInput}
                                    onChange={(e) =>
                                        setChatLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-lg border-[1.5px] border-[color:var(--border)] tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-[color:var(--ink)] tabular-nums">
                                    {orgDetails.chatLimit !== null &&
                                    orgDetails.chatLimit !== undefined
                                        ? orgDetails.chatLimit
                                        : '∞'}
                                </span>
                            )}
                        </div>
                    </div>

                    {isEditingLimits && (
                        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[color:var(--border-light)]">
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleCancelLimitsEdit}
                                disabled={isSavingLimits}
                                className="h-7 text-[11px]"
                            >
                                Cancel
                            </Button>
                            <Button
                                size="sm"
                                onClick={handleSaveLimits}
                                disabled={isSavingLimits}
                                className="h-7 text-[11px]"
                            >
                                {isSavingLimits ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    'Save'
                                )}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </>
    );
}

interface SharePointTabProps {
    sites: SharePointSite[];
    selectedSiteIds: Set<string>;
    isLoadingSites: boolean;
    error: string | null;
    isSaving: boolean;
    toggleSite: (siteId: string) => void;
    handleSaveSites: () => void;
    loadSharePointData: () => void;
}

function SharePointTab({
    sites,
    selectedSiteIds,
    isLoadingSites,
    error,
    isSaving,
    toggleSite,
    handleSaveSites,
    loadSharePointData,
}: SharePointTabProps) {
    return (
        <>
            {/* Section Header */}
            <div className="mb-5">
                <h2 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)] mb-1">
                    SharePoint Integration
                </h2>
                <p className="text-[13px] text-[color:var(--ink-muted)]">
                    Configure SharePoint sites for AI auditing
                </p>
            </div>

            {/* SharePoint Sites Card */}
            <div className="bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] shadow-sm overflow-hidden">
                {/* Card Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-[color:var(--border-light)]">
                    <div>
                        <h3 className="font-serif font-semibold tracking-[-0.02em] text-[12px] text-[color:var(--ink)] mb-0.5">
                            SharePoint Sites
                        </h3>
                        <p className="text-[10px] text-[color:var(--ink-muted)]">
                            Select which sites are available for AI auditing
                        </p>
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={loadSharePointData}
                        disabled={isLoadingSites}
                        className="rounded-lg"
                    >
                        <RefreshCw
                            className={`h-3 w-3 mr-2 ${isLoadingSites ? 'animate-spin' : ''}`}
                        />
                        Refresh
                    </Button>
                </div>

                {/* Card Content */}
                <div className="p-1.5">
                    {error && (
                        <div className="mx-1.5 mt-1.5 p-2.5 rounded-lg bg-[rgba(185,28,28,0.05)] text-[color:var(--destructive)] text-[11px]">
                            {error}
                        </div>
                    )}

                    {isLoadingSites ? null : sites.length === 0 ? (
                        <div className="text-center py-10 text-[color:var(--ink-muted)] text-[11px]">
                            <p>
                                No SharePoint sites found. Make sure you have
                                access to SharePoint sites.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-0.5 p-1">
                            {sites.map((site) => {
                                const isSelected = selectedSiteIds.has(site.id);
                                return (
                                    <div
                                        key={site.id}
                                        className={`p-3 rounded-lg cursor-pointer transition-all duration-200 ${
                                            isSelected
                                                ? 'bg-[var(--surface-subtle)]/60'
                                                : 'hover:bg-[var(--surface-subtle)]'
                                        }`}
                                        onClick={() => toggleSite(site.id)}
                                    >
                                        <div className="flex items-start gap-3">
                                            <div className="flex items-center justify-center shrink-0 mt-0.5">
                                                <div
                                                    className={`h-4 w-4 rounded-full border-2 flex items-center justify-center transition-all duration-200 ${
                                                        isSelected
                                                            ? 'border-[var(--primary)] bg-[var(--primary)]'
                                                            : 'border-[color:var(--border)]'
                                                    }`}
                                                >
                                                    {isSelected && (
                                                        <div className="h-1.5 w-1.5 rounded-full bg-[#faf9f6]" />
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <h4 className="text-[11px] font-semibold text-[color:var(--ink)]">
                                                    {site.displayName ||
                                                        site.name}
                                                </h4>
                                                <p className="text-[10px] text-[color:var(--ink-muted)] truncate mt-0.5">
                                                    {site.webUrl}
                                                </p>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Card Footer */}
                {sites.length > 0 && (
                    <div className="flex items-center justify-between px-5 py-3 border-t border-[color:var(--border-light)]">
                        <span className="text-[10px] text-[color:var(--ink-muted)] font-medium tabular-nums">
                            {selectedSiteIds.size} site
                            {selectedSiteIds.size !== 1 ? 's' : ''} selected
                        </span>
                        <Button
                            variant="default"
                            size="sm"
                            onClick={handleSaveSites}
                            disabled={isSaving}
                            className="rounded-lg text-[10px] h-7 px-3"
                        >
                            {isSaving ? (
                                <>
                                    <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                                    Saving...
                                </>
                            ) : (
                                'Save Changes'
                            )}
                        </Button>
                    </div>
                )}
            </div>
        </>
    );
}

// TaxLibraryTab is now imported from @/components/tax-library/TaxLibraryTab
