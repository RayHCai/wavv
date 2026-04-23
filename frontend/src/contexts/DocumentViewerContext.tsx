'use client';

import {
    createContext,
    useContext,
    useState,
    useCallback,
    type ReactNode,
} from 'react';
import { type DocumentSource } from '@/lib/api';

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

    /** Open a document in the viewer panel */
    openDocument: (
        id: string,
        name: string,
        url: string,
        source?: DocumentSource,
    ) => void;
    /** Open a document and scroll/highlight to a citation's location */
    openDocumentAtCitation: (
        id: string,
        name: string,
        url: string,
        location: CitationLocation,
        source?: DocumentSource,
    ) => void;
    /** Navigate to a different citation within the already-open document */
    navigateToCitation: (location: CitationLocation) => void;
    /** Clear citation highlight but keep document open */
    clearCitationHighlight: () => void;
    /** Close the document viewer */
    closeDocument: () => void;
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

    const openDocument = useCallback(
        (id: string, name: string, url: string, src?: DocumentSource) => {
            setDocumentId(id);
            setDocumentName(name);
            setDocumentUrl(url);
            setSource(src ?? null);
            setCitationLocation(null);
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
        ) => {
            setDocumentId(id);
            setDocumentName(name);
            setDocumentUrl(url);
            setSource(src ?? null);
            setCitationLocation(location);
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
                openDocument,
                openDocumentAtCitation,
                navigateToCitation,
                clearCitationHighlight,
                closeDocument,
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
