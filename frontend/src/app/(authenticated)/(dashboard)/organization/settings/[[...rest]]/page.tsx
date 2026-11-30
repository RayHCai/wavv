'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@clerk/nextjs';
import { FileText, Users, Building2, Search, Bell } from 'lucide-react';
import {
    sharepointApi,
    documentsApi,
    organizationApi,
    OrganizationDocument,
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
    SharePointConnectionInfo,
} from '@/components/organization/settings/OrgSharePointTab';
import { useUser } from '@/contexts/UserContext';
import { PermissionGuard } from '@/components/auth/PermissionGuard';
import { getErrorMessage } from '@/lib/errorUtils';
import { toast } from 'sonner';
import { motion } from 'framer-motion';
import { EASING } from '@/lib/animation';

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
    const [sites, setSites] = useState<SharePointSite[]>([]);
    const [, setSelectedSites] = useState<SelectedSite[]>([]);
    const [selectedSiteIds, setSelectedSiteIds] = useState<Set<string>>(
        new Set(),
    );
    const [initialSelectedSiteIds, setInitialSelectedSiteIds] = useState<
        Set<string>
    >(new Set());
    const [isLoadingSites, setIsLoadingSites] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Documents state
    const [retryingDocumentId, setRetryingDocumentId] = useState<string | null>(
        null,
    );
    const [selectedDocumentId, setSelectedDocumentId] = useState<string | null>(
        null,
    );
    const [selectedDocumentName, setSelectedDocumentName] = useState<
        string | null
    >(null);

    // Counts for tab badges
    const [memberCount, setMemberCount] = useState<number | null>(null);

    const organizationId = user?.organization?.id;

    const loadMemberCount = useCallback(async () => {
        if (!organizationId) return;
        try {
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.getMembers(
                token,
                organizationId,
            );
            if (response.data) {
                const members = Array.isArray(response.data)
                    ? response.data
                    : (response.data as { members?: unknown[] })?.members || [];
                setMemberCount(members.length);
            }
        } catch {
            // Silently fail — count is non-critical
        }
    }, [organizationId, getToken]);

    useEffect(() => {
        if (isLoaded && organizationId) {
            loadSharePointData();
            loadMemberCount();
        }
    }, [isLoaded, getToken, organizationId, loadMemberCount]);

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
        } catch (err) {
            console.error('Error retrying document:', err);
            const errorMessage = getErrorMessage(
                err,
                'Failed to retry document',
            );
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
                const ids = new Set(
                    selectedResponse.data.selectedSites.map((s) => s.siteId),
                );
                setSelectedSiteIds(ids);
                setInitialSelectedSiteIds(ids);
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
                const ids = new Set(
                    selectedResponse.data.selectedSites.map((s) => s.siteId),
                );
                setInitialSelectedSiteIds(ids);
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

    const handleDiscard = () => {
        setSelectedSiteIds(new Set(initialSelectedSiteIds));
    };

    // Derive connection info from available data
    const connectionInfo = useMemo<SharePointConnectionInfo>(() => {
        // Extract tenant domain from the first site URL (e.g., wavvtax.sharepoint.com → wavvtax.onmicrosoft.com)
        let tenantDomain: string | null = null;
        if (sites.length > 0) {
            try {
                const hostname = new URL(sites[0].webUrl).hostname;
                // sharepoint.com URLs look like "tenant.sharepoint.com"
                const match = hostname.match(/^([^.]+)\.sharepoint\.com$/);
                tenantDomain = match ? `${match[1]}.onmicrosoft.com` : hostname;
            } catch {
                // ignore parse errors
            }
        }

        return {
            tenantDomain,
            authorizedBy: user?.email ?? null,
            connectedAt: null, // Not currently tracked by the backend
            isConnected: sites.length > 0 || initialSelectedSiteIds.size > 0,
        };
    }, [sites, user?.email, initialSelectedSiteIds.size]);

    if (!isLoaded || isUserLoading) {
        return null;
    }

    const tabs: {
        id: TabType;
        label: string;
        icon: React.ReactNode;
        count?: number | null;
    }[] = [
        {
            id: 'documents',
            label: 'Documents',
            icon: <FileText className="h-3.5 w-3.5" />,
        },
        {
            id: 'users',
            label: 'Users',
            icon: <Users className="h-3.5 w-3.5" />,
            count: memberCount,
        },
        {
            id: 'sharepoint',
            label: 'SharePoint',
            icon: <Building2 className="h-3.5 w-3.5" />,
            count: selectedSiteIds.size || null,
        },
        {
            id: 'organization',
            label: 'Organization',
            icon: <Building2 className="h-3.5 w-3.5" />,
        },
    ];

    return (
        <PermissionGuard redirectTo="/home">
            <div className="h-full overflow-auto bg-background relative">
                {/* Top Navigation Bar */}
                <motion.header
                    className="sticky top-0 z-10 bg-background border-b border-gray-200"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    {/* Breadcrumb + Actions Row */}
                    {selectedDocumentId ? (
                        <div className="flex items-center justify-between px-6 h-[52px]">
                            <nav className="flex items-center gap-1.5 text-[13px] min-w-0">
                                <button
                                    onClick={() => {
                                        setSelectedDocumentId(null);
                                        setSelectedDocumentName(null);
                                    }}
                                    className="text-gray-500 hover:text-gray-900 transition-colors cursor-pointer font-medium shrink-0"
                                >
                                    Documents
                                </button>
                                <span className="text-gray-300">/</span>
                                <span className="text-gray-900 font-semibold truncate">
                                    {selectedDocumentName || 'Document'}
                                </span>
                            </nav>
                            <div className="flex items-center gap-2 shrink-0">
                                <button className="p-2 rounded-md hover:bg-gray-100 transition-colors text-gray-500">
                                    <Search className="h-4 w-4" />
                                </button>
                                <button className="p-2 rounded-md hover:bg-gray-100 transition-colors text-gray-500">
                                    <Bell className="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center justify-between px-6 h-[52px]">
                            {/* Tab Navigation */}
                            <nav className="relative flex items-stretch gap-1 h-full">
                                {tabs.map((tab) => (
                                    <button
                                        key={tab.id}
                                        onClick={() => setActiveTab(tab.id)}
                                        className={`relative flex items-center gap-2 px-4 text-[13px] font-medium transition-all duration-200 ease-out cursor-pointer border-b-2 ${
                                            activeTab === tab.id
                                                ? 'text-gray-900 border-gray-900'
                                                : 'text-gray-500 border-transparent hover:text-gray-700'
                                        }`}
                                    >
                                        <span className="flex items-center">
                                            {tab.icon}
                                        </span>
                                        <span>{tab.label}</span>
                                        {tab.count !== null &&
                                            tab.count !== undefined &&
                                            tab.count > 0 && (
                                                <span
                                                    className={`inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full text-[11px] font-semibold ${
                                                        activeTab === tab.id
                                                            ? 'bg-gray-100 text-gray-900'
                                                            : 'bg-gray-100 text-gray-500'
                                                    }`}
                                                >
                                                    {tab.count}
                                                </span>
                                            )}
                                    </button>
                                ))}
                            </nav>
                            {/* Right-side actions */}
                            <div className="flex items-center gap-2 shrink-0">
                                <button className="p-2 rounded-md hover:bg-gray-100 transition-colors text-gray-500">
                                    <Search className="h-4 w-4" />
                                </button>
                                <button className="p-2 rounded-md hover:bg-gray-100 transition-colors text-gray-500">
                                    <Bell className="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </motion.header>

                {/* Tab Content */}
                <motion.div
                    className="w-full px-6 py-6 pb-10 relative z-[1]"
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
                                        organizationId={organizationId}
                                        retryingDocumentId={retryingDocumentId}
                                        handleRetryDocument={
                                            handleRetryDocument
                                        }
                                        handleReembedDocument={
                                            handleReembedDocument
                                        }
                                        onDocumentClick={(id, name) => {
                                            setSelectedDocumentId(id);
                                            setSelectedDocumentName(
                                                name || null,
                                            );
                                        }}
                                        getToken={getToken}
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
                                    initialSelectedSiteIds={
                                        initialSelectedSiteIds
                                    }
                                    isLoadingSites={isLoadingSites}
                                    error={error}
                                    isSaving={isSaving}
                                    connectionInfo={connectionInfo}
                                    toggleSite={toggleSite}
                                    handleSaveSites={handleSaveSites}
                                    handleDiscard={handleDiscard}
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
        </PermissionGuard>
    );
}

// TaxLibraryTab is now imported from @/components/tax-library/TaxLibraryTab
