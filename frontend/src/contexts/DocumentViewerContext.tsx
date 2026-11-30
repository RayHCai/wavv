'use client';

import {
    createContext,
    useContext,
    useState,
    useCallback,
    useRef,
    type ReactNode,
} from 'react';
import { type DocumentSource, documentApi } from '@/lib/api';

/**
 * Location within a document, derived from a Citation record.
 * Citations point INTO a document — they are not a source type.
 */
export interface CitationLocation {
    /** Page number to scroll to (1-indexed, for PDFs) */
    pageNumber: number | null;
    /** Text snippet to highlight / scroll to */
    snippet: string | null;
    /** The citation ID this location came from */
    citationId: string;
}

/** Cached signed URL entry */
interface CachedDownloadUrl {
    signedS3Url: string;
    originalName: string;
    timestamp: number;
    sharepointWebUrl?: string | null;
    source?: DocumentSource | null;
    mimeType?: string | null;
}

/** 10-minute TTL — conservative for S3 signed URLs (typically 1 hour) */
const URL_CACHE_TTL_MS = 10 * 60 * 1000;

export interface DocumentViewerState {
    /** Whether the document viewer panel is open */
    isOpen: boolean;
    /** The document ID currently being viewed */
    documentId: string | null;
    /** The original file name */
    documentName: string | null;
    /** The signed S3 URL for viewing */
    documentUrl: string | null;
    /** The document's source (from Document.source in Prisma) */
    source: DocumentSource | null;
    /** Citation-derived location to scroll/highlight (null = show full doc from top) */
    citationLocation: CitationLocation | null;
    /** Per-file SharePoint browser URL (null for non-SharePoint docs) */
    sharepointWebUrl: string | null;
    /** MIME type of the document (e.g. application/pdf) */
    mimeType: string | null;

    /** Open a document in the viewer panel */
    openDocument: (
        id: string,
        name: string,
        url: string,
        source?: DocumentSource,
        sharepointWebUrl?: string | null,
        mimeType?: string | null,
    ) => void;
    /** Open a document and scroll/highlight to a citation's location */
    openDocumentAtCitation: (
        id: string,
        name: string,
        url: string,
        location: CitationLocation,
        source?: DocumentSource,
        sharepointWebUrl?: string | null,
        mimeType?: string | null,
    ) => void;
    /** Navigate to a different citation within the already-open document */
    navigateToCitation: (location: CitationLocation) => void;
    /** Clear citation highlight but keep document open */
    clearCitationHighlight: () => void;
    /** Close the document viewer */
    closeDocument: () => void;

    /**
     * Fetch a signed download URL for a document, returning a cached copy
     * if one is available and not expired.
     */
    getOrFetchDownloadUrl: (
        token: string,
        documentId: string,
    ) => Promise<{
        signedS3Url: string;
        originalName: string;
        sharepointWebUrl?: string | null;
        source?: DocumentSource | null;
        mimeType?: string | null;
    }>;
}

const DocumentViewerCtx = createContext<DocumentViewerState | null>(null);

export function DocumentViewerProvider({ children }: { children: ReactNode }) {
    const [isOpen, setIsOpen] = useState(false);
    const [documentId, setDocumentId] = useState<string | null>(null);
    const [documentName, setDocumentName] = useState<string | null>(null);
    const [documentUrl, setDocumentUrl] = useState<string | null>(null);
    const [source, setSource] = useState<DocumentSource | null>(null);
    const [citationLocation, setCitationLocation] =
        useState<CitationLocation | null>(null);
    const [sharepointWebUrl, setSharepointWebUrl] = useState<string | null>(
        null,
    );
    const [mimeType, setMimeType] = useState<string | null>(null);

    const urlCacheRef = useRef(new Map<string, CachedDownloadUrl>());

    const getOrFetchDownloadUrl = useCallback(
        async (
            token: string,
            docId: string,
        ): Promise<{
            signedS3Url: string;
            originalName: string;
            sharepointWebUrl?: string | null;
            source?: DocumentSource | null;
            mimeType?: string | null;
        }> => {
            const cached = urlCacheRef.current.get(docId);
            if (cached && Date.now() - cached.timestamp < URL_CACHE_TTL_MS) {
                return {
                    signedS3Url: cached.signedS3Url,
                    originalName: cached.originalName,
                    sharepointWebUrl: cached.sharepointWebUrl,
                    source: cached.source,
                    mimeType: cached.mimeType,
                };
            }

            const response = await documentApi.getDownloadUrl(token, docId);
            if (!response.data) throw new Error('No download URL');

            const spWebUrl =
                ((response.data.metadata as Record<string, unknown> | null)
                    ?.sharepointWebUrl as string | undefined) ?? null;

            urlCacheRef.current.set(docId, {
                signedS3Url: response.data.signedS3Url,
                originalName: response.data.originalName,
                timestamp: Date.now(),
                sharepointWebUrl: spWebUrl,
                source: response.data.source ?? null,
                mimeType: response.data.mimeType ?? null,
            });

            return {
                signedS3Url: response.data.signedS3Url,
                originalName: response.data.originalName,
                sharepointWebUrl: spWebUrl,
                source: response.data.source ?? null,
                mimeType: response.data.mimeType ?? null,
            };
        },
        [],
    );

    const openDocument = useCallback(
        (
            id: string,
            name: string,
            url: string,
            src?: DocumentSource,
            spWebUrl?: string | null,
            mime?: string | null,
        ) => {
            setDocumentId(id);
            setDocumentName(name);
            setDocumentUrl(url);
            setSource(src ?? null);
            setCitationLocation(null);
            setSharepointWebUrl(spWebUrl ?? null);
            setMimeType(mime ?? null);
            setIsOpen(true);
        },
        [],
    );

    const openDocumentAtCitation = useCallback(
        (
            id: string,
            name: string,
            url: string,
            location: CitationLocation,
            src?: DocumentSource,
            spWebUrl?: string | null,
            mime?: string | null,
        ) => {
            setDocumentId(id);
            setDocumentName(name);
            setDocumentUrl(url);
            setSource(src ?? null);
            setCitationLocation(location);
            setSharepointWebUrl(spWebUrl ?? null);
            setMimeType(mime ?? null);
            setIsOpen(true);
        },
        [],
    );

    const navigateToCitation = useCallback((location: CitationLocation) => {
        setCitationLocation(location);
    }, []);

    const clearCitationHighlight = useCallback(() => {
        setCitationLocation(null);
    }, []);

    const closeDocument = useCallback(() => {
        setIsOpen(false);
        setDocumentId(null);
        setDocumentName(null);
        setDocumentUrl(null);
        setSource(null);
        setCitationLocation(null);
        setSharepointWebUrl(null);
        setMimeType(null);
    }, []);

    return (
        <DocumentViewerCtx.Provider
            value={{
                isOpen,
                documentId,
                documentName,
                documentUrl,
                source,
                citationLocation,
                sharepointWebUrl,
                mimeType,
                openDocument,
                openDocumentAtCitation,
                navigateToCitation,
                clearCitationHighlight,
                closeDocument,
                getOrFetchDownloadUrl,
            }}
        >
            {children}
        </DocumentViewerCtx.Provider>
    );
}

export function useDocumentViewer(): DocumentViewerState {
    const ctx = useContext(DocumentViewerCtx);
    if (!ctx) {
        throw new Error(
            'useDocumentViewer must be used within a DocumentViewerProvider',
        );
    }
    return ctx;
}
