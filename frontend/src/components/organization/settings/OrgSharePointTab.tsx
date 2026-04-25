'use client';

import { Button } from '@/components/ui/button';
import { Loader2, RefreshCw } from 'lucide-react';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SharePointSite {
    id: string;
    name: string;
    displayName: string;
    webUrl: string;
    description?: string;
}

export interface SharePointTabProps {
    sites: SharePointSite[];
    selectedSiteIds: Set<string>;
    isLoadingSites: boolean;
    error: string | null;
    isSaving: boolean;
    toggleSite: (siteId: string) => void;
    handleSaveSites: () => void;
    loadSharePointData: () => void;
}

// ─── SharePointTab ───────────────────────────────────────────────────────────

export function SharePointTab({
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
            <div className="mb-4">
                <h2 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900 mb-1">
                    SharePoint Integration
                </h2>
                <p className="text-[13px] text-gray-500">
                    Configure SharePoint sites for AI auditing
                </p>
            </div>

            {/* SharePoint Sites Card */}
            <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden">
                {/* Card Header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-[color:var(--gray-100)]">
                    <div>
                        <h3 className="font-semibold tracking-[-0.02em] text-[12px] text-gray-900 mb-0.5">
                            SharePoint Sites
                        </h3>
                        <p className="text-[10px] text-gray-500">
                            Select which sites are available for AI auditing
                        </p>
                    </div>
                    <Button
                        variant="secondary"
                        size="sm"
                        onClick={loadSharePointData}
                        disabled={isLoadingSites}
                        className="rounded-md"
                    >
                        <RefreshCw
                            className={`h-3 w-3 mr-2 ${isLoadingSites ? 'animate-spin' : ''}`}
                        />
                        Refresh
                    </Button>
                </div>

                {/* Card Content */}
                <div className="p-1">
                    {error && (
                        <div className="mx-1.5 mt-1.5 p-2.5 rounded-md bg-[rgba(185,28,28,0.05)] text-[color:var(--destructive)] text-[11px]">
                            {error}
                        </div>
                    )}

                    {isLoadingSites ? null : sites.length === 0 ? (
                        <div className="text-center py-10 text-gray-500 text-[11px]">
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
                                        className={`p-3 rounded-md cursor-pointer transition-all duration-200 ${
                                            isSelected
                                                ? 'bg-gray-50/60'
                                                : 'hover:bg-gray-50'
                                        }`}
                                        onClick={() => toggleSite(site.id)}
                                    >
                                        <div className="flex items-start gap-3">
                                            <div className="flex items-center justify-center shrink-0 mt-0.5">
                                                <div
                                                    className={`h-4 w-4 rounded-full border-2 flex items-center justify-center transition-all duration-200 ${
                                                        isSelected
                                                            ? 'border-primary bg-primary'
                                                            : 'border-gray-200'
                                                    }`}
                                                >
                                                    {isSelected && (
                                                        <div className="h-1.5 w-1.5 rounded-full bg-white" />
                                                    )}
                                                </div>
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <h4 className="text-[11px] font-semibold text-gray-900">
                                                    {site.displayName ||
                                                        site.name}
                                                </h4>
                                                <p className="text-[10px] text-gray-500 truncate mt-0.5">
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
                    <div className="flex items-center justify-between px-5 py-3 border-t border-[color:var(--gray-100)]">
                        <span className="text-[10px] text-gray-500 font-medium tabular-nums">
                            {selectedSiteIds.size} site
                            {selectedSiteIds.size !== 1 ? 's' : ''} selected
                        </span>
                        <Button
                            variant="default"
                            size="sm"
                            onClick={handleSaveSites}
                            disabled={isSaving}
                            className="rounded-md text-[10px] h-7 px-3"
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
