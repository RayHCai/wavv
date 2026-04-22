'use client';

import { useState, useEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { Loader2, Search, Trash2, Upload, X, Check } from 'lucide-react';
import { taxLibraryApi, TaxLibraryDocument } from '@/lib/api';
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

interface TaxDocument {
    id: string;
    name: string;
    type: string;
    size: string;
    date: string;
}

export interface TaxLibraryTabProps {
    organizationId?: string;
    getToken: () => Promise<string | null>;
}

const FILE_TYPES: Record<string, { label: string; color: string; bg: string }> =
    {
        pdf: {
            label: 'PDF',
            color: 'var(--primary)',
            bg: 'var(--surface-subtle)',
        },
        docx: {
            label: 'DOCX',
            color: 'var(--accent-sky)',
            bg: 'var(--surface-subtle)',
        },
        xlsx: {
            label: 'XLSX',
            color: 'var(--accent-teal)',
            bg: 'var(--surface-subtle)',
        },
        csv: {
            label: 'CSV',
            color: 'var(--ink-muted)',
            bg: 'var(--surface-subtle)',
        },
        txt: {
            label: 'TXT',
            color: 'var(--ink-muted)',
            bg: 'var(--surface-subtle)',
        },
    };

type SortBy = 'name' | 'size' | 'date';
type SortDir = 'asc' | 'desc';

export function TaxLibraryTab({
    organizationId,
    getToken,
}: TaxLibraryTabProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [dragOver, setDragOver] = useState(false);
    const [taxDocs, setTaxDocs] = useState<TaxDocument[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [isUploading, setIsUploading] = useState(false);
    const [searchQuery, setSearchQuery] = useState('');
    const [selectedDocs, setSelectedDocs] = useState<Set<string>>(new Set());
    const [deleteConfirm, setDeleteConfirm] = useState<Set<string> | null>(
        null,
    );
    const [sortBy, setSortBy] = useState<SortBy>('name');
    const [sortDir, setSortDir] = useState<SortDir>('asc');

    // Load documents on mount
    useEffect(() => {
        if (organizationId) {
            loadDocuments();
        }
    }, [organizationId]);

    const loadDocuments = async () => {
        if (!organizationId) return;

        try {
            setIsLoading(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            const response = await taxLibraryApi.getOrganizationDocuments(
                token,
                organizationId,
            );

            // Map API response to TaxDocument format
            const docs: TaxDocument[] = (
                response.data?.taxLibraryDocuments || []
            ).map((doc: TaxLibraryDocument) => ({
                id: doc.id,
                name: doc.document.originalName,
                type: doc.document.mimeType,
                size: formatBytes(doc.document.filesize),
                date: doc.createdAt.split('T')[0],
            }));
            setTaxDocs(docs);
        } catch (err) {
            console.error('Error loading tax library documents:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to load documents',
            );
        } finally {
            setIsLoading(false);
        }
    };

    const handleFileDrop = async (e: React.DragEvent | React.ChangeEvent) => {
        e.preventDefault();
        setDragOver(false);

        if (!organizationId) {
            toast.error('Organization ID not found');
            return;
        }

        let files: FileList | null = null;
        if ('dataTransfer' in e) {
            files = e.dataTransfer.files;
        } else if ('target' in e && e.target instanceof HTMLInputElement) {
            files = e.target.files;
        }

        if (files && files.length > 0) {
            setIsUploading(true);
            let successCount = 0;
            let errorCount = 0;

            for (const file of Array.from(files)) {
                try {
                    const token = await getToken();
                    if (!token) {
                        toast.error('Authentication required');
                        errorCount++;
                        continue;
                    }

                    await taxLibraryApi.uploadDocument(
                        token,
                        organizationId,
                        file,
                    );
                    successCount++;
                } catch (err) {
                    console.error('Error uploading file:', file.name, err);
                    errorCount++;
                }
            }

            setIsUploading(false);

            if (successCount > 0) {
                toast.success(
                    `${successCount} file${successCount !== 1 ? 's' : ''} uploaded successfully`,
                );
                await loadDocuments();
            }

            if (errorCount > 0) {
                toast.error(
                    `Failed to upload ${errorCount} file${errorCount !== 1 ? 's' : ''}`,
                );
            }

            // Reset file input
            if (fileInputRef.current) {
                fileInputRef.current.value = '';
            }
        }
    };

    const formatBytes = (bytes: number) => {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
    };

    const formatDate = (dateStr: string) => {
        const date = new Date(dateStr);
        return date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });
    };

    const toggleDocSelect = (docId: string) => {
        const newSelected = new Set(selectedDocs);
        if (newSelected.has(docId)) {
            newSelected.delete(docId);
        } else {
            newSelected.add(docId);
        }
        setSelectedDocs(newSelected);
    };

    const selectAll = () => {
        if (
            selectedDocs.size === filteredDocs.length &&
            filteredDocs.length > 0
        ) {
            setSelectedDocs(new Set());
        } else {
            setSelectedDocs(new Set(filteredDocs.map((d) => d.id)));
        }
    };

    const toggleSort = (field: SortBy) => {
        if (sortBy === field) {
            setSortDir(sortDir === 'asc' ? 'desc' : 'asc');
        } else {
            setSortBy(field);
            setSortDir('asc');
        }
    };

    const handleDelete = async () => {
        if (!deleteConfirm) return;

        try {
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            let successCount = 0;
            let errorCount = 0;

            for (const docId of Array.from(deleteConfirm)) {
                try {
                    await taxLibraryApi.deleteDocument(token, docId);
                    successCount++;
                } catch (err) {
                    console.error('Error deleting document:', docId, err);
                    errorCount++;
                }
            }

            if (successCount > 0) {
                toast.success(
                    `${successCount} document${successCount !== 1 ? 's' : ''} deleted`,
                );
                await loadDocuments();
            }

            if (errorCount > 0) {
                toast.error(
                    `Failed to delete ${errorCount} document${errorCount !== 1 ? 's' : ''}`,
                );
            }

            setSelectedDocs(new Set());
            setDeleteConfirm(null);
        } catch (err) {
            console.error('Error in handleDelete:', err);
            toast.error('Failed to delete documents');
            setDeleteConfirm(null);
        }
    };

    // Filter documents
    const filteredDocs = taxDocs
        .filter(
            (doc) =>
                searchQuery === '' ||
                doc.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                doc.type.toLowerCase().includes(searchQuery.toLowerCase()),
        )
        .sort((a, b) => {
            let compareA: string | number = '';
            let compareB: string | number = '';

            if (sortBy === 'name') {
                compareA = a.name.toLowerCase();
                compareB = b.name.toLowerCase();
            } else if (sortBy === 'size') {
                compareA = parseSize(a.size);
                compareB = parseSize(b.size);
            } else if (sortBy === 'date') {
                compareA = new Date(a.date).getTime();
                compareB = new Date(b.date).getTime();
            }

            if (compareA < compareB) return sortDir === 'asc' ? -1 : 1;
            if (compareA > compareB) return sortDir === 'asc' ? 1 : -1;
            return 0;
        });

    const parseSize = (sizeStr: string): number => {
        const match = sizeStr.match(/(\d+\.?\d*)\s*(Bytes|KB|MB|GB)/);
        if (!match) return 0;
        const value = parseFloat(match[1]);
        const unit = match[2];
        const multipliers = {
            Bytes: 1,
            KB: 1024,
            MB: 1024 ** 2,
            GB: 1024 ** 3,
        };
        return value * (multipliers[unit as keyof typeof multipliers] || 1);
    };

    const allSelected =
        selectedDocs.size === filteredDocs.length && filteredDocs.length > 0;

    return (
        <>
            <div className="mb-4">
                <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                    Upload and manage your organization&apos;s tax reference
                    library
                </p>
            </div>

            {!organizationId ? (
                <div className="bg-[var(--surface-raised)] border border-[color:var(--border)] rounded-lg shadow-sm p-12 text-center">
                    <p className="text-[13px] text-[color:var(--ink-muted)]">
                        Unable to load organization information.
                    </p>
                </div>
            ) : (
                <>
                    {/* Upload Zone */}
                    <motion.div
                        className="bg-[var(--surface-raised)] border border-[color:var(--border)] rounded-lg shadow-sm overflow-visible mb-4"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.5,
                            ease: EASING,
                            delay: 0.15,
                        }}
                    >
                        <input
                            ref={fileInputRef}
                            type="file"
                            multiple
                            accept=".pdf,.docx,.xlsx,.csv,.txt"
                            className="hidden"
                            onChange={handleFileDrop}
                            disabled={isUploading}
                        />
                        <div
                            className={`p-8 border-2 border-dashed rounded-lg text-center transition-all duration-200 m-0 ${
                                dragOver
                                    ? 'border-[color:var(--primary)] bg-[var(--surface-subtle)]'
                                    : 'border-[color:var(--border)] hover:border-[color:var(--primary-light)] hover:bg-[var(--surface-subtle)]'
                            }`}
                            onClick={() =>
                                !isUploading && fileInputRef.current?.click()
                            }
                            onDragOver={(e) => {
                                if (!isUploading) {
                                    e.preventDefault();
                                    setDragOver(true);
                                }
                            }}
                            onDragLeave={() => setDragOver(false)}
                            onDrop={(e) => !isUploading && handleFileDrop(e)}
                            style={{
                                opacity: isUploading ? 0.6 : 1,
                                cursor: isUploading ? 'not-allowed' : 'pointer',
                            }}
                        >
                            <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] flex items-center justify-center mx-auto mb-4 text-[color:var(--primary)]">
                                {isUploading ? (
                                    <Loader2
                                        size={24}
                                        className="animate-spin"
                                    />
                                ) : (
                                    <Upload size={24} />
                                )}
                            </div>
                            <div className="mb-3">
                                <strong className="block text-[14px] font-semibold text-[color:var(--ink)] mb-1">
                                    {isUploading
                                        ? 'Uploading...'
                                        : dragOver
                                          ? 'Drop files here'
                                          : 'Upload to Tax Library'}
                                </strong>
                                {!isUploading && (
                                    <span className="text-[13px] text-[color:var(--ink-muted)]">
                                        Drag and drop files, or{' '}
                                        <span className="text-[color:var(--primary-light)] font-semibold underline">
                                            browse
                                        </span>
                                    </span>
                                )}
                            </div>
                            {!isUploading && (
                                <div className="flex gap-1.5 justify-center flex-wrap">
                                    {Object.entries(FILE_TYPES).map(
                                        ([ext, ft]) => (
                                            <span
                                                key={ext}
                                                className="px-2 py-1 rounded text-[11px] font-bold uppercase"
                                                style={{
                                                    background: ft.bg,
                                                    color: ft.color,
                                                }}
                                            >
                                                {ft.label}
                                            </span>
                                        ),
                                    )}
                                </div>
                            )}
                        </div>
                    </motion.div>

                    {/* Document Library */}
                    <motion.div
                        className="bg-[var(--surface-raised)] border border-[color:var(--border)] rounded-lg shadow-sm overflow-hidden"
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.5,
                            ease: EASING,
                            delay: 0.21,
                        }}
                    >
                        {/* Card Header */}
                        <div className="px-5 py-4 border-b border-[color:var(--border)] flex items-center justify-between">
                            <div className="flex-1">
                                <h3 className="font-serif font-semibold tracking-[-0.02em] text-[15px] text-[color:var(--ink)] mb-1">
                                    Library Documents
                                </h3>
                                <p className="text-[12px] text-[color:var(--ink-muted)]">
                                    {taxDocs.length} document
                                    {taxDocs.length !== 1 ? 's' : ''} in your
                                    tax library
                                </p>
                            </div>
                        </div>

                        {/* Toolbar */}
                        <div className="px-5 py-4 border-b border-[color:var(--border)]">
                            <div className="relative">
                                <div className="absolute left-3 top-1/2 -translate-y-1/2 text-[color:var(--ink-muted)] pointer-events-none">
                                    <Search size={15} />
                                </div>
                                <input
                                    className="w-full h-8 pl-9 pr-3 border border-[color:var(--border)] rounded-lg text-[13px] text-[color:var(--ink)] bg-[var(--surface-raised)] transition-all duration-200 focus:outline-none focus:border-[color:var(--primary-light)] focus:ring-2 focus:ring-[color:var(--primary-light)]/10 placeholder:text-[color:var(--ink-muted)]"
                                    type="text"
                                    placeholder="Search documents by name or type..."
                                    value={searchQuery}
                                    onChange={(e) =>
                                        setSearchQuery(e.target.value)
                                    }
                                />
                            </div>
                        </div>

                        {/* Bulk actions */}
                        {selectedDocs.size > 0 && (
                            <div className="px-5 py-3 bg-[var(--surface-subtle)] border-b border-[color:var(--border)] flex items-center justify-between text-[12px] text-[color:var(--ink-soft)] font-semibold">
                                <span>
                                    {selectedDocs.size} document
                                    {selectedDocs.size !== 1 ? 's' : ''}{' '}
                                    selected
                                </span>
                                <div className="flex gap-2">
                                    <button
                                        className="px-3 py-1.5 border-none rounded-md text-[12px] font-semibold cursor-pointer flex items-center gap-1.5 transition-all duration-200 bg-[var(--surface-raised)] text-[color:var(--ink-muted)] hover:bg-[var(--surface-subtle)]"
                                        onClick={() =>
                                            setSelectedDocs(new Set())
                                        }
                                    >
                                        <X size={13} /> Clear
                                    </button>
                                    <button
                                        className="px-3 py-1.5 border-none rounded-md text-[12px] font-semibold cursor-pointer flex items-center gap-1.5 transition-all duration-200 bg-[var(--primary)] text-[#faf9f6] hover:bg-[var(--primary-hover)]"
                                        onClick={() =>
                                            setDeleteConfirm(selectedDocs)
                                        }
                                    >
                                        <Trash2 size={13} /> Delete
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Loading State */}
                        {isLoading ? (
                            <div className="p-12 text-center">
                                <Loader2
                                    size={32}
                                    className="animate-spin mx-auto mb-3 text-[color:var(--ink-muted)]"
                                />
                                <p className="text-[13px] text-[color:var(--ink-muted)]">
                                    Loading documents...
                                </p>
                            </div>
                        ) : (
                            <>
                                {/* List Header */}
                                <div className="grid grid-cols-[32px_1fr_100px_100px_48px] gap-3 px-5 py-3 border-b border-[color:var(--border)] items-center">
                                    <div
                                        className={`w-4 h-4 border-2 rounded cursor-pointer flex items-center justify-center transition-all duration-200 ${
                                            allSelected
                                                ? 'bg-[var(--primary)] border-[color:var(--primary)]'
                                                : 'border-[color:var(--border)] hover:border-[color:var(--primary-light)]'
                                        }`}
                                        onClick={selectAll}
                                    >
                                        {allSelected && (
                                            <Check
                                                size={12}
                                                stroke="#faf9f6"
                                                strokeWidth={2.5}
                                            />
                                        )}
                                    </div>
                                    <button
                                        className={`bg-transparent border-none text-[11px] font-semibold uppercase tracking-[0.2em] cursor-pointer flex items-center gap-1 p-0 text-left transition-colors duration-200 ${
                                            sortBy === 'name'
                                                ? 'text-[color:var(--ink)]'
                                                : 'text-[color:var(--ink-muted)] hover:text-[color:var(--ink-soft)]'
                                        }`}
                                        onClick={() => toggleSort('name')}
                                    >
                                        Name
                                        {sortBy === 'name' && (
                                            <span
                                                className={`text-[8px] transition-transform duration-200 ${
                                                    sortDir === 'desc'
                                                        ? 'rotate-180'
                                                        : ''
                                                }`}
                                            >
                                                &#9650;
                                            </span>
                                        )}
                                    </button>
                                    <button
                                        className={`bg-transparent border-none text-[11px] font-semibold uppercase tracking-[0.2em] cursor-pointer flex items-center gap-1 p-0 justify-self-end transition-colors duration-200 ${
                                            sortBy === 'size'
                                                ? 'text-[color:var(--ink)]'
                                                : 'text-[color:var(--ink-muted)] hover:text-[color:var(--ink-soft)]'
                                        }`}
                                        onClick={() => toggleSort('size')}
                                    >
                                        Size
                                        {sortBy === 'size' && (
                                            <span
                                                className={`text-[8px] transition-transform duration-200 ${
                                                    sortDir === 'desc'
                                                        ? 'rotate-180'
                                                        : ''
                                                }`}
                                            >
                                                &#9650;
                                            </span>
                                        )}
                                    </button>
                                    <button
                                        className={`bg-transparent border-none text-[11px] font-semibold uppercase tracking-[0.2em] cursor-pointer flex items-center gap-1 p-0 justify-self-end transition-colors duration-200 ${
                                            sortBy === 'date'
                                                ? 'text-[color:var(--ink)]'
                                                : 'text-[color:var(--ink-muted)] hover:text-[color:var(--ink-soft)]'
                                        }`}
                                        onClick={() => toggleSort('date')}
                                    >
                                        Date
                                        {sortBy === 'date' && (
                                            <span
                                                className={`text-[8px] transition-transform duration-200 ${
                                                    sortDir === 'desc'
                                                        ? 'rotate-180'
                                                        : ''
                                                }`}
                                            >
                                                &#9650;
                                            </span>
                                        )}
                                    </button>
                                    <div />
                                </div>

                                {/* Document List */}
                                <div className="max-h-[500px] overflow-y-auto">
                                    {filteredDocs.length === 0 ? (
                                        <div className="p-12 text-center">
                                            <div className="w-12 h-12 rounded-xl bg-[var(--surface-subtle)] flex items-center justify-center mx-auto mb-3 text-[color:var(--ink-muted)]">
                                                <Search size={22} />
                                            </div>
                                            <strong className="block text-[13px] text-[color:var(--ink)] mb-1">
                                                No documents found
                                            </strong>
                                            <span className="text-[12px] text-[color:var(--ink-muted)]">
                                                Try adjusting your search
                                            </span>
                                        </div>
                                    ) : (
                                        filteredDocs.map((doc) => {
                                            const ft =
                                                FILE_TYPES[doc.type] ||
                                                FILE_TYPES.txt;
                                            const isSel = selectedDocs.has(
                                                doc.id,
                                            );
                                            return (
                                                <div
                                                    key={doc.id}
                                                    className={`grid grid-cols-[32px_1fr_100px_100px_48px] gap-3 px-5 py-3 border-b border-[color:var(--border-light)]/40 items-center transition-colors duration-200 ${
                                                        isSel
                                                            ? 'bg-[var(--surface-subtle)]'
                                                            : 'hover:bg-[var(--surface-subtle)]'
                                                    }`}
                                                >
                                                    <div
                                                        className={`w-4 h-4 border-2 rounded cursor-pointer flex items-center justify-center transition-all duration-200 ${
                                                            isSel
                                                                ? 'bg-[var(--primary)] border-[color:var(--primary)]'
                                                                : 'border-[color:var(--border)] hover:border-[color:var(--primary-light)]'
                                                        }`}
                                                        onClick={() =>
                                                            toggleDocSelect(
                                                                doc.id,
                                                            )
                                                        }
                                                    >
                                                        {isSel && (
                                                            <Check
                                                                size={11}
                                                                stroke="#faf9f6"
                                                                strokeWidth={
                                                                    2.5
                                                                }
                                                            />
                                                        )}
                                                    </div>
                                                    <div className="flex items-center gap-3 min-w-0">
                                                        <span
                                                            className="px-2 py-1 rounded text-[11px] font-bold uppercase shrink-0"
                                                            style={{
                                                                background:
                                                                    ft.bg,
                                                                color: ft.color,
                                                            }}
                                                        >
                                                            {ft.label}
                                                        </span>
                                                        <div className="min-w-0 flex-1">
                                                            <div className="text-[13px] font-semibold text-[color:var(--ink)] truncate">
                                                                {doc.name}
                                                            </div>
                                                            <div className="text-[11px] text-[color:var(--ink-muted)] mt-0.5 flex items-center gap-1.5">
                                                                <span>
                                                                    {doc.type.toUpperCase()}
                                                                </span>
                                                            </div>
                                                        </div>
                                                    </div>
                                                    <div className="text-[12px] text-[color:var(--ink-muted)] font-medium text-right tabular-nums">
                                                        {doc.size}
                                                    </div>
                                                    <div className="text-[12px] text-[color:var(--ink-muted)] font-medium text-right tabular-nums">
                                                        {formatDate(doc.date)}
                                                    </div>
                                                    <div className="flex justify-end">
                                                        <button
                                                            className="p-1.5 border-none rounded-md bg-transparent cursor-pointer text-[color:var(--ink-muted)] transition-all duration-200 flex items-center justify-center hover:bg-[var(--surface-subtle)] hover:text-[color:var(--destructive)]"
                                                            onClick={() =>
                                                                setDeleteConfirm(
                                                                    new Set([
                                                                        doc.id,
                                                                    ]),
                                                                )
                                                            }
                                                            title="Delete"
                                                        >
                                                            <Trash2 size={14} />
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })
                                    )}
                                </div>
                            </>
                        )}
                    </motion.div>
                </>
            )}

            {/* Delete Confirmation Dialog */}
            <Dialog
                open={!!deleteConfirm}
                onOpenChange={(open) => !open && setDeleteConfirm(null)}
            >
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Delete Documents</DialogTitle>
                        <DialogDescription>
                            Are you sure you want to delete{' '}
                            {deleteConfirm?.size || 0} document
                            {deleteConfirm && deleteConfirm.size !== 1
                                ? 's'
                                : ''}
                            ? This action cannot be undone.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <Button
                            variant="outline"
                            onClick={() => setDeleteConfirm(null)}
                        >
                            Cancel
                        </Button>
                        <Button variant="destructive" onClick={handleDelete}>
                            Delete
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
