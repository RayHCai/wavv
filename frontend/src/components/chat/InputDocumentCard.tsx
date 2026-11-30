'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@clerk/nextjs';
import { documentsApi, type Document, type DocumentSource } from '@/lib/api';
import { DocumentCard } from './DocumentCard';

interface InputDocumentCardProps {
    documentId: string;
    reduceMotion?: boolean;
}

/**
 * Lazily fetches document metadata by ID and renders a DocumentCard.
 * Shows a compact skeleton placeholder while loading.
 */
export function InputDocumentCard({
    documentId,
    reduceMotion = false,
}: InputDocumentCardProps) {
    const { getToken } = useAuth();
    const [doc, setDoc] = useState<Document | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const token = await getToken();
                if (!token || cancelled) return;
                const res = await documentsApi.getDocument(token, documentId);
                if (cancelled) return;
                if (res.data?.document) {
                    const d = res.data.document;
                    setDoc({
                        id: d.id,
                        filename: d.filename,
                        originalName: d.originalName,
                        filesize: d.filesize,
                        mimeType: d.mimeType,
                        status: d.status,
                        source: (d.source ?? 'USER_UPLOAD') as DocumentSource,
                    });
                } else {
                    setFailed(true);
                }
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [documentId, getToken]);

    if (failed) return null;

    if (!doc) {
        // Compact skeleton matching DocumentCard dimensions
        return (
            <div className="w-full rounded-lg border border-gray-200 bg-white">
                <div className="flex items-center gap-2 px-3 py-2 animate-pulse">
                    <div className="h-8 w-8 rounded-md bg-gray-100 shrink-0" />
                    <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="h-2.5 w-32 rounded bg-gray-100" />
                        <div className="h-2 w-20 rounded bg-gray-100" />
                    </div>
                </div>
            </div>
        );
    }

    return <DocumentCard document={doc} reduceMotion={reduceMotion} />;
}
