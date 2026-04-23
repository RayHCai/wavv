'use client';

import { useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import { motion } from 'framer-motion';
import {
    FileText,
    FileSpreadsheet,
    FileCode,
    File,
    Download,
    Eye,
    Loader2,
} from 'lucide-react';
import { toast } from 'sonner';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { type Document, documentApi } from '@/lib/api';
import { useDocumentViewer } from '@/contexts/DocumentViewerContext';
import { phaseEntrance, noMotion } from './chat-animations';

interface DocumentCardProps {
    document: Document;
    reduceMotion?: boolean;
}

function formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileTypeLabel(mimeType: string): string {
    if (mimeType.includes('pdf')) return 'PDF';
    if (
        mimeType.includes('spreadsheet') ||
        mimeType.includes('excel') ||
        mimeType.includes('csv')
    )
        return 'Spreadsheet';
    if (mimeType.includes('word') || mimeType.includes('document'))
        return 'Document';
    if (mimeType.includes('presentation') || mimeType.includes('powerpoint'))
        return 'Presentation';
    if (mimeType.includes('text/plain')) return 'Text';
    if (mimeType.includes('text/csv')) return 'CSV';
    if (mimeType.includes('json')) return 'JSON';
    if (mimeType.includes('image/')) return 'Image';
    return 'File';
}

function FileIcon({ mimeType }: { mimeType: string }) {
    const className = 'h-5 w-5 text-(--accent)';
    if (
        mimeType.includes('pdf') ||
        mimeType.includes('word') ||
        mimeType.includes('document')
    )
        return <FileText className={className} />;
    if (
        mimeType.includes('spreadsheet') ||
        mimeType.includes('excel') ||
        mimeType.includes('csv')
    )
        return <FileSpreadsheet className={className} />;
    if (mimeType.includes('json') || mimeType.includes('code'))
        return <FileCode className={className} />;
    return <File className={className} />;
}

export function DocumentCard({
    document: doc,
    reduceMotion = false,
}: DocumentCardProps) {
    const { getToken } = useAuth();
    const { openDocument } = useDocumentViewer();
    const [isLoading, setIsLoading] = useState(false);
    const [isDownloading, setIsDownloading] = useState(false);
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    const fetchSignedUrl = async () => {
        const token = await getToken();
        if (!token) {
            toast.error('Authentication required');
            return null;
        }
        const response = await documentApi.getDownloadUrl(token, doc.id);
        if (!response.data) throw new Error('No download URL');
        return response.data;
    };

    const handlePreview = async () => {
        if (isLoading) return;
        setIsLoading(true);
        try {
            const data = await fetchSignedUrl();
            if (!data) return;
            openDocument(
                doc.id,
                data.originalName || doc.originalName,
                data.signedS3Url,
                doc.source,
            );
        } catch {
            toast.error('Failed to load document');
        } finally {
            setIsLoading(false);
        }
    };

    const handleDownload = async (e: React.MouseEvent) => {
        e.stopPropagation();
        if (isDownloading) return;
        setIsDownloading(true);
        try {
            const data = await fetchSignedUrl();
            if (!data) return;
            const link = window.document.createElement('a');
            link.href = data.signedS3Url;
            link.download = data.originalName || doc.originalName;
            link.rel = 'noopener noreferrer';
            window.document.body.appendChild(link);
            link.click();
            window.document.body.removeChild(link);
        } catch {
            toast.error('Failed to download document');
        } finally {
            setIsDownloading(false);
        }
    };

    return (
        <motion.div {...entrance}>
            <button
                type="button"
                onClick={handlePreview}
                disabled={isLoading}
                className="group w-full text-left rounded-xl border border-gray-200 bg-white hover:bg-gray-50 hover:border-gray-300 transition-all duration-150 cursor-pointer disabled:cursor-wait"
            >
                <div className="flex items-center gap-3 px-4 py-3">
                    {/* File icon */}
                    <div className="flex items-center justify-center h-9 w-9 rounded-lg bg-accent-500/8 shrink-0">
                        <FileIcon mimeType={doc.mimeType} />
                    </div>

                    {/* File info */}
                    <div className="flex-1 min-w-0">
                        <p className="text-[13px] font-medium text-gray-800 truncate leading-snug">
                            {doc.originalName}
                        </p>
                        <p className="text-[11px] text-gray-500 mt-0.5">
                            {fileTypeLabel(doc.mimeType)}
                            {doc.filesize > 0 && (
                                <span>
                                    {' '}
                                    &middot;{' '}
                                    {formatFileSize(Number(doc.filesize))}
                                </span>
                            )}
                        </p>
                    </div>

                    {/* Actions */}
                    <div className="flex items-center gap-1 shrink-0">
                        {isLoading ? (
                            <Loader2 className="h-4 w-4 animate-spin text-gray-500" />
                        ) : (
                            <Eye className="h-4 w-4 text-gray-500 group-hover:text-(--accent) transition-colors" />
                        )}
                        <TooltipProvider delayDuration={300}>
                            <Tooltip>
                                <TooltipTrigger asChild>
                                    <span
                                        role="button"
                                        tabIndex={0}
                                        onClick={handleDownload}
                                        onKeyDown={(e) => {
                                            if (
                                                e.key === 'Enter' ||
                                                e.key === ' '
                                            ) {
                                                handleDownload(
                                                    e as unknown as React.MouseEvent,
                                                );
                                            }
                                        }}
                                        className="p-1 rounded hover:bg-gray-200 transition-colors opacity-0 group-hover:opacity-100"
                                    >
                                        {isDownloading ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin text-gray-500" />
                                        ) : (
                                            <Download className="h-3.5 w-3.5 text-gray-500" />
                                        )}
                                    </span>
                                </TooltipTrigger>
                                <TooltipContent side="top">
                                    Download
                                </TooltipContent>
                            </Tooltip>
                        </TooltipProvider>
                    </div>
                </div>
            </button>
        </motion.div>
    );
}
