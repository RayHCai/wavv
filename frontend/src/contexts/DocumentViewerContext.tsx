'use client';

import {
    createContext,
    useContext,
    useState,
    useCallback,
    type ReactNode,
} from 'react';

export interface DocumentViewerState {
    /** Whether the document viewer panel is open */
    isOpen: boolean;
    /** The document ID currently being viewed */
    documentId: string | null;
    /** The original file name */
    documentName: string | null;
    /** The signed S3 URL for viewing */
    documentUrl: string | null;
    /** Open a document in the viewer panel */
    openDocument: (id: string, name: string, url: string) => void;
    /** Close the document viewer */
    closeDocument: () => void;
}

const DocumentViewerCtx = createContext<DocumentViewerState | null>(null);

export function DocumentViewerProvider({ children }: { children: ReactNode }) {
    const [isOpen, setIsOpen] = useState(false);
    const [documentId, setDocumentId] = useState<string | null>(null);
    const [documentName, setDocumentName] = useState<string | null>(null);
    const [documentUrl, setDocumentUrl] = useState<string | null>(null);

    const openDocument = useCallback(
        (id: string, name: string, url: string) => {
            setDocumentId(id);
            setDocumentName(name);
            setDocumentUrl(url);
            setIsOpen(true);
        },
        [],
    );

    const closeDocument = useCallback(() => {
        setIsOpen(false);
        setDocumentId(null);
        setDocumentName(null);
        setDocumentUrl(null);
    }, []);

    return (
        <DocumentViewerCtx.Provider
            value={{
                isOpen,
                documentId,
                documentName,
                documentUrl,
                openDocument,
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
