'use client';

import { X, Download, FileText, Maximize2, Minimize2 } from 'lucide-react';
import { useState } from 'react';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import { Button } from '@/components/ui/button';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';

const OFFICE_EXTENSIONS = ['.xlsx', '.xls', '.docx', '.doc', '.pptx', '.ppt'];

function getFileCategory(
    name: string | null,
): 'pdf' | 'image' | 'office' | 'other' {
    if (!name) return 'other';
    const lower = name.toLowerCase();
    if (lower.endsWith('.pdf')) return 'pdf';
    if (
        lower.endsWith('.png') ||
        lower.endsWith('.jpg') ||
        lower.endsWith('.jpeg') ||
        lower.endsWith('.gif') ||
        lower.endsWith('.webp') ||
        lower.endsWith('.svg')
    )
        return 'image';
    if (OFFICE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return 'office';
    return 'other';
}

/**
 * Build an embed URL for Microsoft Office Online viewer.
 * This renders xlsx/docx/pptx files inline via iframe.
 */
function getOfficeEmbedUrl(fileUrl: string): string {
    return `https://view.officeapps.live.com/op/embed.aspx?src=${encodeURIComponent(fileUrl)}`;
}

export function DocumentViewerPanel() {
    const { documentName, documentUrl, closeDocument } = useDocumentViewer();
    const [isFullscreen, setIsFullscreen] = useState(false);

    if (!documentUrl) return null;

    const category = getFileCategory(documentName);

    const handleDownload = () => {
        window.open(documentUrl, '_blank');
    };

    const renderContent = () => {
        switch (category) {
            case 'pdf':
                return (
                    <iframe
                        src={documentUrl}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Document viewer'}
                    />
                );
            case 'image':
                return (
                    <iframe
                        src={documentUrl}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Image viewer'}
                    />
                );
            case 'office':
                return (
                    <iframe
                        src={getOfficeEmbedUrl(documentUrl)}
                        className="w-full h-full border-0"
                        title={documentName ?? 'Office document viewer'}
                    />
                );
            default:
                return (
                    <div className="w-full h-full flex flex-col items-center justify-center gap-3 text-white/70">
                        <FileText className="h-12 w-12" />
                        <p className="text-sm">
                            Preview not available for this file type
                        </p>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={handleDownload}
                            className="text-white border-white/30 hover:bg-white/10"
                        >
                            <Download className="h-3.5 w-3.5 mr-1.5" />
                            Download to view
                        </Button>
                    </div>
                );
        }
    };

    return (
        <div className="flex flex-col h-full bg-white border-l border-dashboard-border">
            {/* Header */}
            <div className="flex items-center gap-2 px-3 py-2 border-b border-dashboard-border bg-[#fafafa] shrink-0">
                <div className="h-6 w-6 bg-[#5a7f9a]/10 rounded flex items-center justify-center shrink-0">
                    <FileText className="h-3.5 w-3.5 text-[#5a7f9a]" />
                </div>
                <span className="text-sm font-medium text-[#27272a] truncate flex-1">
                    {documentName}
                </span>

                <TooltipProvider delayDuration={300}>
                    <div className="flex items-center gap-0.5">
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                    onClick={handleDownload}
                                >
                                    <Download className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                Download
                            </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                    onClick={() => setIsFullscreen((v) => !v)}
                                >
                                    {isFullscreen ? (
                                        <Minimize2 className="h-3.5 w-3.5" />
                                    ) : (
                                        <Maximize2 className="h-3.5 w-3.5" />
                                    )}
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">
                                {isFullscreen
                                    ? 'Exit fullscreen'
                                    : 'Fullscreen'}
                            </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon"
                                    className="h-7 w-7 text-[#71717a] hover:text-[#27272a]"
                                    onClick={closeDocument}
                                >
                                    <X className="h-3.5 w-3.5" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="bottom">Close</TooltipContent>
                        </Tooltip>
                    </div>
                </TooltipProvider>
            </div>

            {/* Document content */}
            <div className="flex-1 min-h-0 bg-[#525659]">{renderContent()}</div>
        </div>
    );
}
