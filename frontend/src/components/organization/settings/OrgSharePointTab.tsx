'use client';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Globe, Loader2, RefreshCw, Settings } from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SharePointSite {
    id: string;
    name: string;
    displayName: string;
    webUrl: string;
    description?: string;
}

export interface SharePointConnectionInfo {
    tenantDomain: string | null;
    authorizedBy: string | null;
    connectedAt: string | null;
    isConnected: boolean;
}

export interface SharePointTabProps {
    sites: SharePointSite[];
    selectedSiteIds: Set<string>;
    initialSelectedSiteIds: Set<string>;
    isLoadingSites: boolean;
    error: string | null;
    isSaving: boolean;
    connectionInfo: SharePointConnectionInfo;
    documentCounts?: Record<string, number>;
    toggleSite: (siteId: string) => void;
    handleSaveSites: () => void;
    handleDiscard: () => void;
    loadSharePointData: () => void;
    onReconfigure?: () => void;
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function SharePointSiteIcon() {
    return (
        <div className="h-9 w-9 rounded-md bg-gray-100 flex items-center justify-center shrink-0">
            <svg
                width="16"
                height="16"
                viewBox="0 0 16 16"
                fill="none"
                className="text-gray-500"
            >
                <rect
                    x="2"
                    y="3"
                    width="12"
                    height="10"
                    rx="1.5"
                    stroke="currentColor"
                    strokeWidth="1.3"
                />
                <path
                    d="M5 6.5h6M5 9h4"
                    stroke="currentColor"
                    strokeWidth="1.3"
                    strokeLinecap="round"
                />
            </svg>
        </div>
    );
}

function formatConnectedDate(dateStr: string | null): string {
    if (!dateStr) return '';
    try {
        const d = new Date(dateStr);
        return d.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });
    } catch {
        return '';
    }
}

function getTotalDocCount(
    selectedSiteIds: Set<string>,
    documentCounts?: Record<string, number>,
): number {
    if (!documentCounts) return 0;
    let total = 0;
    for (const siteId of selectedSiteIds) {
        total += documentCounts[siteId] ?? 0;
    }
    return total;
}

// ─── SharePointTab ───────────────────────────────────────────────────────────

export function SharePointTab({
    sites,
    selectedSiteIds,
    initialSelectedSiteIds,
    isLoadingSites,
    error,
    isSaving,
    connectionInfo,
    documentCounts,
    toggleSite,
    handleSaveSites,
    handleDiscard,
    loadSharePointData,
    onReconfigure,
}: SharePointTabProps) {
    const hasChanges =
        selectedSiteIds.size !== initialSelectedSiteIds.size ||
        [...selectedSiteIds].some((id) => !initialSelectedSiteIds.has(id));
    const totalSelectedDocs = getTotalDocCount(selectedSiteIds, documentCounts);

    return (
        <>
            {/* Page Header */}
            <div className="mb-6">
                <p className="text-[11px] font-semibold tracking-[0.08em] uppercase text-gray-400 mb-1">
                    Admin
                </p>
                <h2 className="font-semibold tracking-[-0.02em] text-[24px] text-gray-900">
                    SharePoint integration
                </h2>
            </div>

            {/* Connection Status Card */}
            <div className="bg-card rounded-lg border border-gray-200 p-5 mb-5">
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3.5">
                        <div className="h-10 w-10 rounded-full bg-emerald-50 flex items-center justify-center shrink-0">
                            <Globe className="h-4.5 w-4.5 text-emerald-600" />
                        </div>
                        <div>
                            <div className="flex items-center gap-2.5">
                                <span className="text-[14px] font-semibold text-gray-900">
                                    {connectionInfo.tenantDomain ||
                                        'Microsoft 365'}
                                </span>
                                {connectionInfo.isConnected ? (
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-50 text-emerald-700">
                                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                        Connected
                                    </span>
                                ) : (
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-medium bg-gray-100 text-gray-500">
                                        <span className="w-1.5 h-1.5 rounded-full bg-gray-400" />
                                        Not connected
                                    </span>
                                )}
                            </div>
                            <p className="text-[12px] text-gray-500 mt-0.5">
                                Microsoft 365 tenant
                                {connectionInfo.authorizedBy && (
                                    <>
                                        {' '}
                                        &middot; authorized by{' '}
                                        <span className="font-medium text-gray-700">
                                            {connectionInfo.authorizedBy}
                                        </span>
                                    </>
                                )}
                                {connectionInfo.connectedAt && (
                                    <>
                                        {' '}
                                        &middot; connected{' '}
                                        {formatConnectedDate(
                                            connectionInfo.connectedAt,
                                        )}
                                    </>
                                )}
                            </p>
                        </div>
                    </div>
                    {onReconfigure && (
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={onReconfigure}
                            className="rounded-lg text-[12px] h-8 gap-1.5"
                        >
                            <Settings className="h-3.5 w-3.5" />
                            Reconfigure
                        </Button>
                    )}
                </div>
            </div>

            {/* Available Sites Card */}
            <div className="bg-card rounded-lg border border-gray-200 overflow-hidden">
                {/* Card Header */}
                <div className="flex items-center justify-between px-5 py-4 border-b border-gray-100">
                    <div>
                        <h3 className="font-semibold text-[14px] text-gray-900 mb-0.5">
                            Available sites
                        </h3>
                        <p className="text-[12px] text-gray-500">
                            Select which SharePoint sites Wavv can audit and
                            ingest. Wavv re-syncs selected sites every 6 hours.
                        </p>
                    </div>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={loadSharePointData}
                        disabled={isLoadingSites}
                        className="rounded-lg text-[12px] h-8 gap-1.5 shrink-0 ml-6"
                    >
                        <RefreshCw
                            className={`h-3.5 w-3.5 ${isLoadingSites ? 'animate-spin' : ''}`}
                        />
                        Refresh
                    </Button>
                </div>

                {/* Card Content */}
                <div>
                    {error && (
                        <div className="mx-5 mt-4 p-3 rounded-lg bg-[rgba(185,28,28,0.05)] text-[color:var(--destructive)] text-[12px]">
                            {error}
                        </div>
                    )}

                    {isLoadingSites ? (
                        <div className="flex items-center justify-center py-16">
                            <Loader2 className="h-5 w-5 animate-spin text-gray-400" />
                        </div>
                    ) : sites.length === 0 ? (
                        <div className="text-center py-16 text-gray-500 text-[13px]">
                            <p>
                                No SharePoint sites found. Make sure you have
                                access to SharePoint sites.
                            </p>
                        </div>
                    ) : (
                        <div className="divide-y divide-gray-100">
                            {sites.map((site) => {
                                const isSelected = selectedSiteIds.has(site.id);
                                const isSynced = initialSelectedSiteIds.has(
                                    site.id,
                                );
                                const docCount = documentCounts?.[site.id];

                                return (
                                    <div
                                        key={site.id}
                                        className={`flex items-center gap-4 px-5 py-3.5 cursor-pointer transition-colors duration-150 hover:bg-gray-50/80 ${
                                            isSelected
                                                ? 'border-l-[3px] border-l-emerald-500'
                                                : 'border-l-[3px] border-l-transparent'
                                        }`}
                                        onClick={() => toggleSite(site.id)}
                                    >
                                        {/* Checkbox */}
                                        <Checkbox
                                            checked={isSelected}
                                            onCheckedChange={() =>
                                                toggleSite(site.id)
                                            }
                                            onClick={(e) => e.stopPropagation()}
                                            className="shrink-0"
                                        />

                                        {/* Site Icon */}
                                        <SharePointSiteIcon />

                                        {/* Site Info */}
                                        <div className="flex-1 min-w-0">
                                            <h4 className="text-[13px] font-semibold text-gray-900">
                                                {site.displayName || site.name}
                                            </h4>
                                            <p className="text-[12px] text-gray-500 truncate mt-0.5">
                                                {site.webUrl}
                                            </p>
                                        </div>

                                        {/* Status & Doc Count */}
                                        <div className="flex flex-col items-end shrink-0">
                                            <span
                                                className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                                                    isSynced
                                                        ? 'text-emerald-600'
                                                        : 'text-gray-400'
                                                }`}
                                            >
                                                <span
                                                    className={`w-1.5 h-1.5 rounded-full ${
                                                        isSynced
                                                            ? 'bg-emerald-500'
                                                            : 'bg-gray-300'
                                                    }`}
                                                />
                                                {isSynced
                                                    ? 'Synced'
                                                    : 'Not synced'}
                                            </span>
                                            {docCount !== null &&
                                                docCount !== undefined && (
                                                    <span className="text-[11px] text-gray-400 mt-0.5">
                                                        {docCount.toLocaleString()}{' '}
                                                        docs
                                                        {isSynced
                                                            ? ''
                                                            : ' available'}
                                                    </span>
                                                )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                {/* Card Footer */}
                {sites.length > 0 && (
                    <div className="flex items-center justify-between px-5 py-3.5 border-t border-gray-100 bg-gray-50/40">
                        <span className="text-[12px] text-gray-500 font-medium tabular-nums">
                            {selectedSiteIds.size} site
                            {selectedSiteIds.size !== 1 ? 's' : ''} selected
                            {totalSelectedDocs > 0 && (
                                <>
                                    {' '}
                                    &middot;{' '}
                                    {totalSelectedDocs.toLocaleString()}{' '}
                                    documents will sync every 6 hours
                                </>
                            )}
                        </span>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={handleDiscard}
                                disabled={!hasChanges || isSaving}
                                className="rounded-lg text-[12px] h-8 px-4"
                            >
                                Discard
                            </Button>
                            <Button
                                variant="default"
                                size="sm"
                                onClick={handleSaveSites}
                                disabled={!hasChanges || isSaving}
                                className="rounded-lg text-[12px] h-8 px-4"
                            >
                                {isSaving ? (
                                    <>
                                        <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
                                        Saving...
                                    </>
                                ) : (
                                    'Save changes'
                                )}
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </>
    );
}
