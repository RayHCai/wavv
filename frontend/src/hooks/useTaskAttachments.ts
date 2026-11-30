'use client';

import { useState, useRef, useCallback } from 'react';
import { type Document, taskApi, documentApi } from '@/lib/api';
import { toast } from 'sonner';

// ─── Types ──────────────────────────────────────────────────────────────────────

interface UseTaskAttachmentsParams {
    taskId: string;
    projectId: string;
    organizationId: string | undefined;
    getToken: () => Promise<string | null>;
    initialLinkedFiles: Document[];
    onUploadSuccess?: () => void;
}

interface UseTaskAttachmentsReturn {
    stagedFiles: File[];
    setStagedFiles: React.Dispatch<React.SetStateAction<File[]>>;
    linkedFiles: Document[];
    setLinkedFiles: React.Dispatch<React.SetStateAction<Document[]>>;
    orgDocuments: Document[];
    setOrgDocuments: React.Dispatch<React.SetStateAction<Document[]>>;
    isLoadingOrgDocs: boolean;
    docSearch: string;
    setDocSearch: React.Dispatch<React.SetStateAction<string>>;
    isUploading: boolean;
    fileInputRef: React.RefObject<HTMLInputElement | null>;
    addStagedFiles: (files: File[]) => void;
    removeStagedFile: (index: number) => void;
    handleUploadStagedFiles: () => Promise<void>;
    handleRemoveFile: (documentId: string) => Promise<void>;
    fetchOrgDocuments: () => Promise<void>;
    handleLinkDocument: (doc: Document) => Promise<void>;
}

// ─── Hook ───────────────────────────────────────────────────────────────────────

export function useTaskAttachments({
    taskId,
    projectId,
    organizationId,
    getToken,
    initialLinkedFiles,
    onUploadSuccess,
}: UseTaskAttachmentsParams): UseTaskAttachmentsReturn {
    const [stagedFiles, setStagedFiles] = useState<File[]>([]);
    const [linkedFiles, setLinkedFiles] = useState<Document[]>(
        initialLinkedFiles ?? [],
    );
    const [orgDocuments, setOrgDocuments] = useState<Document[]>([]);
    const [isLoadingOrgDocs, setIsLoadingOrgDocs] = useState(false);
    const [docSearch, setDocSearch] = useState('');
    const [isUploading, setIsUploading] = useState(false);
    const fileInputRef = useRef<HTMLInputElement>(null);

    const addStagedFiles = useCallback((files: File[]) => {
        setStagedFiles((prev) => {
            const existingNames = new Set(prev.map((f) => f.name));
            const newFiles = files.filter((f) => !existingNames.has(f.name));
            return [...prev, ...newFiles];
        });
    }, []);

    const removeStagedFile = useCallback((index: number) => {
        setStagedFiles((prev) => prev.filter((_, i) => i !== index));
    }, []);

    const handleUploadStagedFiles = useCallback(async () => {
        if (!organizationId || !projectId || stagedFiles.length === 0) return;
        setIsUploading(true);
        let successCount = 0;
        try {
            const token = await getToken();
            if (!token) return;
            for (const file of stagedFiles) {
                try {
                    const documentId = await documentApi.uploadForTask(
                        token,
                        organizationId,
                        file,
                    );
                    const result = await taskApi.attachFile(
                        token,
                        projectId,
                        taskId,
                        documentId,
                    );
                    if (result.data)
                        setLinkedFiles(result.data.linkedFiles ?? []);
                    successCount++;
                } catch {
                    toast.error(`Failed to upload ${file.name}`);
                }
            }
            if (successCount > 0) {
                setStagedFiles([]);
                onUploadSuccess?.();
            }
        } catch {
            toast.error('Failed to upload files');
        } finally {
            setIsUploading(false);
        }
    }, [
        organizationId,
        projectId,
        taskId,
        stagedFiles,
        getToken,
        onUploadSuccess,
    ]);

    const handleRemoveFile = useCallback(
        async (documentId: string) => {
            if (!projectId) return;
            const prev = linkedFiles;
            setLinkedFiles((f) => f.filter((d) => d.id !== documentId));
            try {
                const token = await getToken();
                if (!token) {
                    setLinkedFiles(prev);
                    return;
                }
                await taskApi.removeFile(token, projectId, taskId, documentId);
            } catch {
                setLinkedFiles(prev);
                toast.error('Failed to remove file');
            }
        },
        [projectId, taskId, getToken, linkedFiles],
    );

    const fetchOrgDocuments = useCallback(async () => {
        if (orgDocuments.length > 0) return;
        if (!organizationId) return;
        setIsLoadingOrgDocs(true);
        try {
            const token = await getToken();
            if (!token) return;
            const result = await documentApi.listForOrganization(
                token,
                organizationId,
            );
            setOrgDocuments(result.data?.documents ?? []);
        } catch {
            toast.error('Failed to load documents');
        } finally {
            setIsLoadingOrgDocs(false);
        }
    }, [organizationId, getToken, orgDocuments.length]);

    const handleLinkDocument = useCallback(
        async (doc: Document) => {
            if (!projectId) return;
            if (linkedFiles.some((f) => f.id === doc.id)) return;
            setLinkedFiles((prev) => [...prev, doc]);
            try {
                const token = await getToken();
                if (!token) return;
                await taskApi.attachFile(token, projectId, taskId, doc.id);
            } catch {
                setLinkedFiles((prev) => prev.filter((f) => f.id !== doc.id));
                toast.error('Failed to link document');
            }
        },
        [projectId, taskId, getToken, linkedFiles],
    );

    return {
        stagedFiles,
        setStagedFiles,
        linkedFiles,
        setLinkedFiles,
        orgDocuments,
        setOrgDocuments,
        isLoadingOrgDocs,
        docSearch,
        setDocSearch,
        isUploading,
        fileInputRef,
        addStagedFiles,
        removeStagedFile,
        handleUploadStagedFiles,
        handleRemoveFile,
        fetchOrgDocuments,
        handleLinkDocument,
    };
}
