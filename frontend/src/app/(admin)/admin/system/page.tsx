'use client';

import { useEffect, useState, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { AdminNav } from '@/components/admin-dashboard/AdminNav';
import {
    adminDashboardApi,
    AdminDashboardServiceJob,
    AdminDashboardCrawlSource,
    AdminDashboardCrawlCycle,
    AdminDashboardUrlRegistryEntry,
    AdminDashboardIdempotencyToken,
    AdminDocument,
} from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';
import { Skeleton } from '@/components/ui/skeleton';
import { RotateCcw, Trash2, Pencil, Plus, Play, Loader2 } from 'lucide-react';

function statusVariant(
    status: string,
): 'default' | 'secondary' | 'destructive' | 'outline' {
    switch (status) {
        case 'READY':
        case 'COMPLETED':
            return 'default';
        case 'PROCESSING':
        case 'EMBEDDING':
        case 'IN_PROGRESS':
        case 'PENDING':
        case 'RUNNING':
            return 'secondary';
        case 'FAILED':
        case 'CANCELLED':
            return 'destructive';
        default:
            return 'outline';
    }
}

function formatBytes(bytes: number | string): string {
    const n = typeof bytes === 'string' ? parseInt(bytes, 10) : bytes;
    if (n === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(n) / Math.log(k));
    return `${parseFloat((n / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function SystemPage() {
    const { token } = useAdminAuth();
    const [activeTab, setActiveTab] = useState('service-jobs');

    // Data states
    const [jobs, setJobs] = useState<AdminDashboardServiceJob[]>([]);
    const [wavvDocs, setWavvDocs] = useState<AdminDocument[]>([]);
    const [crawlSources, setCrawlSources] = useState<
        AdminDashboardCrawlSource[]
    >([]);
    const [crawlCycles, setCrawlCycles] = useState<AdminDashboardCrawlCycle[]>(
        [],
    );
    const [urlRegistry, setUrlRegistry] = useState<
        AdminDashboardUrlRegistryEntry[]
    >([]);
    const [idempotencyTokens, setIdempotencyTokens] = useState<
        AdminDashboardIdempotencyToken[]
    >([]);
    const [loading, setLoading] = useState<Record<string, boolean>>({});
    const [actionLoading, setActionLoading] = useState<string | null>(null);

    // WAVV doc rename state
    const [renamingDoc, setRenamingDoc] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');

    // URL Registry add form
    const [showAddUrl, setShowAddUrl] = useState(false);
    const [newUrlForm, setNewUrlForm] = useState({ url: '', sourceId: '' });

    // Crawl trigger state
    const [triggerSourceId, setTriggerSourceId] = useState('');
    const [triggerOverrideUrls, setTriggerOverrideUrls] = useState('');

    const fetchTab = useCallback(
        async (tab: string) => {
            if (!token) return;
            setLoading((prev) => ({ ...prev, [tab]: true }));
            try {
                switch (tab) {
                    case 'service-jobs': {
                        const res = await adminDashboardApi.getAllServiceJobs(
                            token,
                            { limit: 50 },
                        );
                        if (res.success && res.data) setJobs(res.data);
                        break;
                    }
                    case 'wavv-docs': {
                        const res = await adminDashboardApi.getWavvDocuments(
                            token,
                            { limit: 50 },
                        );
                        if (res.success && res.data) setWavvDocs(res.data);
                        break;
                    }
                    case 'crawling': {
                        const [srcRes, cycRes] = await Promise.all([
                            adminDashboardApi.getCrawlSources(token),
                            adminDashboardApi.getCrawlCycles(token, {
                                limit: 30,
                            }),
                        ]);
                        if (srcRes.success && srcRes.data)
                            setCrawlSources(srcRes.data);
                        if (cycRes.success && cycRes.data)
                            setCrawlCycles(cycRes.data);
                        break;
                    }
                    case 'url-registry': {
                        const res = await adminDashboardApi.getUrlRegistry(
                            token,
                            { limit: 50 },
                        );
                        if (res.success && res.data) setUrlRegistry(res.data);
                        break;
                    }
                    case 'idempotency': {
                        const res =
                            await adminDashboardApi.getIdempotencyTokens(
                                token,
                                { limit: 50 },
                            );
                        if (res.success && res.data)
                            setIdempotencyTokens(res.data);
                        break;
                    }
                }
            } catch {
                // ignore
            }
            setLoading((prev) => ({ ...prev, [tab]: false }));
        },
        [token],
    );

    useEffect(() => {
        fetchTab(activeTab);
    }, [activeTab, fetchTab]);

    // ── WAVV Document actions ─────────────────────────────────────────
    const handleWavvDocAction = async (
        docId: string,
        action: 'reEmbed' | 'reProcess' | 'delete',
    ) => {
        if (!token) return;
        setActionLoading(`${action}-${docId}`);
        try {
            if (action === 'reEmbed')
                await adminDashboardApi.reEmbedWavvDocument(token, docId);
            else if (action === 'reProcess')
                await adminDashboardApi.reProcessWavvDocument(token, docId);
            else if (action === 'delete') {
                await adminDashboardApi.deleteWavvDocument(token, docId);
                setWavvDocs((prev) => prev.filter((d) => d.id !== docId));
            }
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleWavvDocRename = async (docId: string) => {
        if (!token || !renameValue.trim()) return;
        setActionLoading(`rename-${docId}`);
        try {
            await adminDashboardApi.renameWavvDocument(
                token,
                docId,
                renameValue.trim(),
            );
            setWavvDocs((prev) =>
                prev.map((d) =>
                    d.id === docId
                        ? { ...d, originalName: renameValue.trim() }
                        : d,
                ),
            );
            setRenamingDoc(null);
            setRenameValue('');
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    // ── URL Registry actions ──────────────────────────────────────────
    const handleAddUrl = async () => {
        if (!token || !newUrlForm.url || !newUrlForm.sourceId) return;
        setActionLoading('add-url');
        try {
            const res = await adminDashboardApi.createUrlRegistryEntry(token, {
                url: newUrlForm.url,
                sourceId: newUrlForm.sourceId,
            });
            if (res.success && res.data) {
                setUrlRegistry((prev) => [res.data!, ...prev]);
                setNewUrlForm({ url: '', sourceId: '' });
                setShowAddUrl(false);
            }
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleDeleteUrl = async (id: string) => {
        if (!token) return;
        setActionLoading(`del-url-${id}`);
        try {
            await adminDashboardApi.deleteUrlRegistryEntry(token, id);
            setUrlRegistry((prev) => prev.filter((e) => e.id !== id));
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    // ── Crawl trigger ─────────────────────────────────────────────────
    const handleTriggerCrawl = async () => {
        if (!token || !triggerSourceId) return;
        setActionLoading('trigger-crawl');
        try {
            const overrideUrls = triggerOverrideUrls
                .split('\n')
                .map((u) => u.trim())
                .filter(Boolean);
            await adminDashboardApi.triggerCrawl(token, triggerSourceId, {
                overrideUrls:
                    overrideUrls.length > 0 ? overrideUrls : undefined,
            });
            setTriggerSourceId('');
            setTriggerOverrideUrls('');
            // Refresh crawl cycles
            const cycRes = await adminDashboardApi.getCrawlCycles(token, {
                limit: 30,
            });
            if (cycRes.success && cycRes.data) setCrawlCycles(cycRes.data);
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleTriggerGeneralCrawl = async () => {
        if (!token) return;
        setActionLoading('trigger-general-crawl');
        try {
            await adminDashboardApi.triggerGeneralCrawl(token);
            // Refresh crawl cycles
            const cycRes = await adminDashboardApi.getCrawlCycles(token, {
                limit: 30,
            });
            if (cycRes.success && cycRes.data) setCrawlCycles(cycRes.data);
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const LoadingSkeleton = ({ count = 5 }: { count?: number }) => (
        <div className="space-y-2">
            {Array.from({ length: count }).map((_, i) => (
                <Skeleton key={i} className="h-10 w-full" />
            ))}
        </div>
    );

    return (
        <div className="min-h-screen bg-[var(--paper-bg)]">
            <AdminNav />
            <main className="mx-auto max-w-7xl px-6 py-6">
                <motion.h1
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.15, ease: EASING }}
                    className="mb-6 font-serif text-[24px] font-semibold tracking-[-0.02em] text-[color:var(--ink)]"
                >
                    System
                </motion.h1>

                <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.21, ease: EASING }}
                >
                    <Tabs value={activeTab} onValueChange={setActiveTab}>
                        <TabsList>
                            <TabsTrigger value="service-jobs">
                                Service Jobs
                            </TabsTrigger>
                            <TabsTrigger value="wavv-docs">
                                WAVV Documents
                            </TabsTrigger>
                            <TabsTrigger value="crawling">Crawling</TabsTrigger>
                            <TabsTrigger value="url-registry">
                                URL Registry
                            </TabsTrigger>
                            <TabsTrigger value="idempotency">
                                Idempotency
                            </TabsTrigger>
                        </TabsList>

                        {/* ── Service Jobs Tab ─────────────────────────────── */}
                        <TabsContent value="service-jobs">
                            <Card>
                                <CardContent className="pt-6">
                                    {loading['service-jobs'] ? (
                                        <LoadingSkeleton />
                                    ) : (
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Job Name
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Organization
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Status
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Document
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Sub-jobs
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Created
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {jobs.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={6}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No service jobs
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    jobs.map((job) => (
                                                        <TableRow key={job.id}>
                                                            <TableCell className="font-medium text-[14px] text-[color:var(--ink)]">
                                                                {job.jobName}
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {
                                                                    job
                                                                        .organization
                                                                        .name
                                                                }
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge
                                                                    variant={statusVariant(
                                                                        job.status,
                                                                    )}
                                                                >
                                                                    {job.status}
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {job.document
                                                                    ?.originalName ??
                                                                    '—'}
                                                            </TableCell>
                                                            <TableCell className="text-right tabular-nums text-[13px]">
                                                                {
                                                                    job._count
                                                                        .childJobs
                                                                }
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                {new Date(
                                                                    job.createdAt,
                                                                ).toLocaleDateString()}
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    )}
                                </CardContent>
                            </Card>
                        </TabsContent>

                        {/* ── WAVV Documents Tab ───────────────────────────── */}
                        <TabsContent value="wavv-docs">
                            <Card>
                                <CardContent className="pt-6">
                                    {loading['wavv-docs'] ? (
                                        <LoadingSkeleton />
                                    ) : (
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Name
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Status
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Source
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Organization
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Size
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Created
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Actions
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {wavvDocs.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={7}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No WAVV documents
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    wavvDocs.map((doc) => (
                                                        <TableRow key={doc.id}>
                                                            <TableCell className="font-medium text-[14px] text-[color:var(--ink)]">
                                                                {renamingDoc ===
                                                                doc.id ? (
                                                                    <div className="flex items-center gap-1">
                                                                        <Input
                                                                            value={
                                                                                renameValue
                                                                            }
                                                                            onChange={(
                                                                                e,
                                                                            ) =>
                                                                                setRenameValue(
                                                                                    e
                                                                                        .target
                                                                                        .value,
                                                                                )
                                                                            }
                                                                            className="h-7 w-48 text-sm"
                                                                            onKeyDown={(
                                                                                e,
                                                                            ) =>
                                                                                e.key ===
                                                                                    'Enter' &&
                                                                                handleWavvDocRename(
                                                                                    doc.id,
                                                                                )
                                                                            }
                                                                        />
                                                                        <Button
                                                                            size="sm"
                                                                            variant="ghost"
                                                                            className="h-7 px-2"
                                                                            onClick={() =>
                                                                                handleWavvDocRename(
                                                                                    doc.id,
                                                                                )
                                                                            }
                                                                        >
                                                                            Save
                                                                        </Button>
                                                                        <Button
                                                                            size="sm"
                                                                            variant="ghost"
                                                                            className="h-7 px-2"
                                                                            onClick={() =>
                                                                                setRenamingDoc(
                                                                                    null,
                                                                                )
                                                                            }
                                                                        >
                                                                            Cancel
                                                                        </Button>
                                                                    </div>
                                                                ) : (
                                                                    <span className="flex items-center gap-1">
                                                                        {
                                                                            doc.originalName
                                                                        }
                                                                        <Button
                                                                            size="sm"
                                                                            variant="ghost"
                                                                            className="h-6 w-6 p-0"
                                                                            onClick={() => {
                                                                                setRenamingDoc(
                                                                                    doc.id,
                                                                                );
                                                                                setRenameValue(
                                                                                    doc.originalName,
                                                                                );
                                                                            }}
                                                                        >
                                                                            <Pencil className="h-3 w-3" />
                                                                        </Button>
                                                                    </span>
                                                                )}
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge
                                                                    variant={statusVariant(
                                                                        doc.status,
                                                                    )}
                                                                >
                                                                    {doc.status}
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {doc.source}
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {doc
                                                                    .organization
                                                                    ?.name ??
                                                                    '—'}
                                                            </TableCell>
                                                            <TableCell className="text-right text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                {formatBytes(
                                                                    doc.filesize,
                                                                )}
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                {new Date(
                                                                    doc.createdAt,
                                                                ).toLocaleDateString()}
                                                            </TableCell>
                                                            <TableCell className="text-right">
                                                                <div className="flex items-center justify-end gap-1">
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2 text-xs"
                                                                        onClick={() =>
                                                                            handleWavvDocAction(
                                                                                doc.id,
                                                                                'reEmbed',
                                                                            )
                                                                        }
                                                                        disabled={
                                                                            actionLoading ===
                                                                            `reEmbed-${doc.id}`
                                                                        }
                                                                    >
                                                                        {actionLoading ===
                                                                        `reEmbed-${doc.id}` ? (
                                                                            <Loader2 className="h-3 w-3 animate-spin" />
                                                                        ) : (
                                                                            <RotateCcw className="mr-1 h-3 w-3" />
                                                                        )}
                                                                        Re-embed
                                                                    </Button>
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2 text-xs"
                                                                        onClick={() =>
                                                                            handleWavvDocAction(
                                                                                doc.id,
                                                                                'reProcess',
                                                                            )
                                                                        }
                                                                        disabled={
                                                                            actionLoading ===
                                                                            `reProcess-${doc.id}`
                                                                        }
                                                                    >
                                                                        {actionLoading ===
                                                                        `reProcess-${doc.id}` ? (
                                                                            <Loader2 className="h-3 w-3 animate-spin" />
                                                                        ) : (
                                                                            <RotateCcw className="mr-1 h-3 w-3" />
                                                                        )}
                                                                        Re-process
                                                                    </Button>
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                                                        onClick={() =>
                                                                            handleWavvDocAction(
                                                                                doc.id,
                                                                                'delete',
                                                                            )
                                                                        }
                                                                        disabled={
                                                                            actionLoading ===
                                                                            `delete-${doc.id}`
                                                                        }
                                                                    >
                                                                        {actionLoading ===
                                                                        `delete-${doc.id}` ? (
                                                                            <Loader2 className="h-3 w-3 animate-spin" />
                                                                        ) : (
                                                                            <Trash2 className="h-3 w-3" />
                                                                        )}
                                                                    </Button>
                                                                </div>
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    )}
                                </CardContent>
                            </Card>
                        </TabsContent>

                        {/* ── Crawling Tab ─────────────────────────────────── */}
                        <TabsContent value="crawling">
                            <div className="space-y-6">
                                {/* Trigger Crawl */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Trigger Crawl
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        <div className="flex flex-col gap-4">
                                            {/* General crawl */}
                                            <div className="flex items-center gap-2">
                                                <Button
                                                    size="sm"
                                                    variant="outline"
                                                    onClick={
                                                        handleTriggerGeneralCrawl
                                                    }
                                                    disabled={
                                                        actionLoading ===
                                                        'trigger-general-crawl'
                                                    }
                                                >
                                                    {actionLoading ===
                                                    'trigger-general-crawl' ? (
                                                        <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                                                    ) : (
                                                        <Play className="mr-1 h-3 w-3" />
                                                    )}
                                                    Crawl All Sources
                                                </Button>
                                                <span className="text-[11px] text-[color:var(--ink-muted)]">
                                                    Triggers all eligible
                                                    (non-suspended) sources
                                                </span>
                                            </div>

                                            <div className="border-t pt-4">
                                                <p className="mb-2 text-[11px] font-medium text-[color:var(--ink-muted)]">
                                                    Or trigger a specific
                                                    source:
                                                </p>
                                                <div className="flex items-center gap-2">
                                                    <select
                                                        value={triggerSourceId}
                                                        onChange={(e) =>
                                                            setTriggerSourceId(
                                                                e.target.value,
                                                            )
                                                        }
                                                        className="h-9 rounded-md border border-[color:var(--border)] bg-[var(--surface-raised)] px-3 text-sm"
                                                    >
                                                        <option value="">
                                                            Select crawl
                                                            source...
                                                        </option>
                                                        {crawlSources.map(
                                                            (src) => (
                                                                <option
                                                                    key={src.id}
                                                                    value={
                                                                        src.id
                                                                    }
                                                                >
                                                                    {src.name} (
                                                                    {src.domain}
                                                                    )
                                                                </option>
                                                            ),
                                                        )}
                                                    </select>
                                                    <Button
                                                        size="sm"
                                                        onClick={
                                                            handleTriggerCrawl
                                                        }
                                                        disabled={
                                                            !triggerSourceId ||
                                                            actionLoading ===
                                                                'trigger-crawl'
                                                        }
                                                    >
                                                        {actionLoading ===
                                                        'trigger-crawl' ? (
                                                            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                                                        ) : (
                                                            <Play className="mr-1 h-3 w-3" />
                                                        )}
                                                        Trigger
                                                    </Button>
                                                </div>
                                                <textarea
                                                    placeholder="Optional: override URLs (one per line)"
                                                    value={triggerOverrideUrls}
                                                    onChange={(e) =>
                                                        setTriggerOverrideUrls(
                                                            e.target.value,
                                                        )
                                                    }
                                                    className="mt-2 h-20 w-full rounded-md border border-[color:var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-sm"
                                                />
                                            </div>
                                        </div>
                                    </CardContent>
                                </Card>

                                {/* Crawl Sources */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Crawl Sources
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        {loading['crawling'] ? (
                                            <LoadingSkeleton count={3} />
                                        ) : (
                                            <Table>
                                                <TableHeader>
                                                    <TableRow>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Name
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Domain
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Tier
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Status
                                                        </TableHead>
                                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            URLs
                                                        </TableHead>
                                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Cycles
                                                        </TableHead>
                                                    </TableRow>
                                                </TableHeader>
                                                <TableBody>
                                                    {crawlSources.length ===
                                                    0 ? (
                                                        <TableRow>
                                                            <TableCell
                                                                colSpan={6}
                                                                className="text-center text-[color:var(--ink-muted)]"
                                                            >
                                                                No crawl sources
                                                            </TableCell>
                                                        </TableRow>
                                                    ) : (
                                                        crawlSources.map(
                                                            (src) => (
                                                                <TableRow
                                                                    key={src.id}
                                                                >
                                                                    <TableCell className="font-medium text-[14px] text-[color:var(--ink)]">
                                                                        {
                                                                            src.name
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                        {
                                                                            src.domain
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell>
                                                                        <Badge variant="outline">
                                                                            {
                                                                                src.crawlTier
                                                                            }
                                                                        </Badge>
                                                                    </TableCell>
                                                                    <TableCell>
                                                                        <Badge
                                                                            variant={
                                                                                src.suspended
                                                                                    ? 'destructive'
                                                                                    : 'default'
                                                                            }
                                                                        >
                                                                            {src.suspended
                                                                                ? 'Suspended'
                                                                                : 'Active'}
                                                                        </Badge>
                                                                    </TableCell>
                                                                    <TableCell className="text-right tabular-nums text-[13px]">
                                                                        {src._count.urls.toLocaleString()}
                                                                    </TableCell>
                                                                    <TableCell className="text-right tabular-nums text-[13px]">
                                                                        {
                                                                            src
                                                                                ._count
                                                                                .cycles
                                                                        }
                                                                    </TableCell>
                                                                </TableRow>
                                                            ),
                                                        )
                                                    )}
                                                </TableBody>
                                            </Table>
                                        )}
                                    </CardContent>
                                </Card>

                                {/* Crawl Cycles */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Recent Crawl Cycles
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        {loading['crawling'] ? (
                                            <LoadingSkeleton count={3} />
                                        ) : (
                                            <Table>
                                                <TableHeader>
                                                    <TableRow>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Source
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Domain
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Status
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Triggered By
                                                        </TableHead>
                                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Pages
                                                        </TableHead>
                                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                            Started
                                                        </TableHead>
                                                    </TableRow>
                                                </TableHeader>
                                                <TableBody>
                                                    {crawlCycles.length ===
                                                    0 ? (
                                                        <TableRow>
                                                            <TableCell
                                                                colSpan={6}
                                                                className="text-center text-[color:var(--ink-muted)]"
                                                            >
                                                                No crawl cycles
                                                            </TableCell>
                                                        </TableRow>
                                                    ) : (
                                                        crawlCycles.map(
                                                            (cycle) => (
                                                                <TableRow
                                                                    key={
                                                                        cycle.id
                                                                    }
                                                                >
                                                                    <TableCell className="font-medium text-[14px] text-[color:var(--ink)]">
                                                                        {
                                                                            cycle
                                                                                .source
                                                                                .name
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                        {
                                                                            cycle
                                                                                .source
                                                                                .domain
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell>
                                                                        <Badge
                                                                            variant={statusVariant(
                                                                                cycle.status,
                                                                            )}
                                                                        >
                                                                            {
                                                                                cycle.status
                                                                            }
                                                                        </Badge>
                                                                    </TableCell>
                                                                    <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                        {
                                                                            cycle.triggeredBy
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell className="text-right tabular-nums text-[13px]">
                                                                        {
                                                                            cycle.pagesVisited
                                                                        }
                                                                        /
                                                                        {
                                                                            cycle.budgetMaxPages
                                                                        }
                                                                    </TableCell>
                                                                    <TableCell className="text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                        {new Date(
                                                                            cycle.startedAt,
                                                                        ).toLocaleDateString()}
                                                                    </TableCell>
                                                                </TableRow>
                                                            ),
                                                        )
                                                    )}
                                                </TableBody>
                                            </Table>
                                        )}
                                    </CardContent>
                                </Card>
                            </div>
                        </TabsContent>

                        {/* ── URL Registry Tab ─────────────────────────────── */}
                        <TabsContent value="url-registry">
                            <Card>
                                <CardHeader className="flex flex-row items-center justify-between">
                                    <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                        URL Registry
                                    </CardTitle>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() =>
                                            setShowAddUrl(!showAddUrl)
                                        }
                                    >
                                        <Plus className="mr-1 h-3 w-3" />
                                        Add URL
                                    </Button>
                                </CardHeader>
                                <CardContent>
                                    {showAddUrl && (
                                        <div className="mb-4 flex items-center gap-2 rounded-lg border border-[color:var(--border)] bg-[var(--surface-subtle)]/50 p-3">
                                            <Input
                                                placeholder="URL"
                                                value={newUrlForm.url}
                                                onChange={(e) =>
                                                    setNewUrlForm((prev) => ({
                                                        ...prev,
                                                        url: e.target.value,
                                                    }))
                                                }
                                                className="h-8"
                                            />
                                            <select
                                                value={newUrlForm.sourceId}
                                                onChange={(e) =>
                                                    setNewUrlForm((prev) => ({
                                                        ...prev,
                                                        sourceId:
                                                            e.target.value,
                                                    }))
                                                }
                                                className="h-8 rounded-md border border-[color:var(--border)] bg-[var(--surface-raised)] px-3 text-sm"
                                            >
                                                <option value="">
                                                    Select source...
                                                </option>
                                                {crawlSources.map((src) => (
                                                    <option
                                                        key={src.id}
                                                        value={src.id}
                                                    >
                                                        {src.name}
                                                    </option>
                                                ))}
                                            </select>
                                            <Button
                                                size="sm"
                                                className="h-8"
                                                onClick={handleAddUrl}
                                                disabled={
                                                    actionLoading ===
                                                        'add-url' ||
                                                    !newUrlForm.url ||
                                                    !newUrlForm.sourceId
                                                }
                                            >
                                                {actionLoading === 'add-url' ? (
                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                ) : (
                                                    'Add'
                                                )}
                                            </Button>
                                        </div>
                                    )}

                                    {loading['url-registry'] ? (
                                        <LoadingSkeleton />
                                    ) : (
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        URL
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Source
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Type
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Render
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Status
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Actions
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {urlRegistry.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={6}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No URL registry
                                                            entries
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    urlRegistry.map((entry) => (
                                                        <TableRow
                                                            key={entry.id}
                                                        >
                                                            <TableCell className="max-w-xs truncate text-[11px]">
                                                                {entry.url}
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {
                                                                    entry.source
                                                                        .name
                                                                }
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge variant="outline">
                                                                    {
                                                                        entry.urlType
                                                                    }
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {
                                                                    entry.renderMode
                                                                }
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge
                                                                    variant={statusVariant(
                                                                        entry.status,
                                                                    )}
                                                                >
                                                                    {
                                                                        entry.status
                                                                    }
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="text-right">
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                                                    onClick={() =>
                                                                        handleDeleteUrl(
                                                                            entry.id,
                                                                        )
                                                                    }
                                                                    disabled={
                                                                        actionLoading ===
                                                                        `del-url-${entry.id}`
                                                                    }
                                                                >
                                                                    {actionLoading ===
                                                                    `del-url-${entry.id}` ? (
                                                                        <Loader2 className="h-3 w-3 animate-spin" />
                                                                    ) : (
                                                                        <Trash2 className="h-3 w-3" />
                                                                    )}
                                                                </Button>
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    )}
                                </CardContent>
                            </Card>
                        </TabsContent>

                        {/* ── Idempotency Tokens Tab ───────────────────────── */}
                        <TabsContent value="idempotency">
                            <Card>
                                <CardContent className="pt-6">
                                    {loading['idempotency'] ? (
                                        <LoadingSkeleton />
                                    ) : (
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Token
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Operation
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Resource ID
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Expires
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Created
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {idempotencyTokens.length ===
                                                0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={5}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No idempotency
                                                            tokens
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    idempotencyTokens.map(
                                                        (tk) => (
                                                            <TableRow
                                                                key={tk.id}
                                                            >
                                                                <TableCell className="max-w-xs truncate text-[11px]">
                                                                    {tk.token}
                                                                </TableCell>
                                                                <TableCell>
                                                                    <Badge variant="outline">
                                                                        {
                                                                            tk.operationType
                                                                        }
                                                                    </Badge>
                                                                </TableCell>
                                                                <TableCell className="text-[11px] text-[color:var(--ink-muted)]">
                                                                    {
                                                                        tk.resourceId
                                                                    }
                                                                </TableCell>
                                                                <TableCell className="text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                    {new Date(
                                                                        tk.expiresAt,
                                                                    ).toLocaleString()}
                                                                </TableCell>
                                                                <TableCell className="text-[13px] text-[color:var(--ink-muted)] tabular-nums">
                                                                    {new Date(
                                                                        tk.createdAt,
                                                                    ).toLocaleString()}
                                                                </TableCell>
                                                            </TableRow>
                                                        ),
                                                    )
                                                )}
                                            </TableBody>
                                        </Table>
                                    )}
                                </CardContent>
                            </Card>
                        </TabsContent>
                    </Tabs>
                </motion.div>
            </main>
        </div>
    );
}
