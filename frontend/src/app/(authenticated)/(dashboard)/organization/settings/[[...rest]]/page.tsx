'use client';

import { useState, useEffect, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { FileText, Users, Building2 } from 'lucide-react';
import {
    sharepointApi,
    documentsApi,
    OrganizationDocument,
    OrganizationDocumentsResponse,
} from '@/lib/api';
import { MembersTab } from '@/components/organization/MembersTab';
import {
    DocumentsTab,
    DocumentDetailView,
} from '@/components/organization/settings/OrgDocumentsTab';
import { OrganizationTab } from '@/components/organization/settings/OrgBrandingTab';
import {
    SharePointTab,
    SharePointSite,
} from '@/components/organization/settings/OrgSharePointTab';
import { useUser } from '@/contexts/UserContext';
import { PermissionGuard } from '@/components/auth/PermissionGuard';
import { toast } from 'sonner';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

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
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-800">
                        Ready
                    </span>
                );
            case 'UPLOADING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-500">
                        <span className="w-1.5 h-1.5 rounded-full bg-gray-500 animate-pulse" />
                        Uploading
                    </span>
                );
            case 'PROCESSING':
            case 'EMBEDDING':
                return (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-500">
                        <span className="w-1.5 h-1.5 rounded-full bg-gray-500 animate-pulse" />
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
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[9px] font-semibold bg-gray-50 text-gray-800">
                        {status === 'DELETING' ? 'Deleting' : 'Deleted'}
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
        <PermissionGuard redirectTo="/home">
            <div className="h-full overflow-auto bg-background relative">
                {/* Top Tab Bar */}
                <motion.header
                    className="sticky top-0 z-10 flex items-center justify-center h-[32px] bg-background/85 backdrop-blur-xl border-b border-gray-200"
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
                                className={`relative flex items-center gap-1 px-4 py-1.5 text-[11px] font-medium transition-all duration-300 ease-out cursor-pointer rounded-md ${
                                    activeTab === tab.id
                                        ? 'text-gray-900 bg-gray-50'
                                        : 'text-gray-500 hover:text-gray-800 hover:bg-gray-50/50'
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
                    className="w-full pl-6 pr-6 py-6 pb-10 relative z-[1]"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
                >
                    <div className="max-w-[675px] mx-auto">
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

// TaxLibraryTab is now imported from @/components/tax-library/TaxLibraryTab
