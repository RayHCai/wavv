'use client';

import { useEffect, useState, useCallback } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { AdminNav } from '@/components/admin-dashboard/AdminNav';
import {
    adminDashboardApi,
    AdminDashboardOrgDetail,
    AdminDashboardAgentTask,
    AdminDashboardChat,
    AdminDashboardAccessLink,
    AdminDashboardOrgMember,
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
import {
    ArrowLeft,
    RotateCcw,
    Trash2,
    Pencil,
    UserMinus,
    Plus,
    Loader2,
} from 'lucide-react';

const EASING = [0.22, 0.8, 0.26, 1] as const;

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

export default function OrgDetailPage() {
    const { orgId } = useParams<{ orgId: string }>();
    const { token } = useAdminAuth();
    const [org, setOrg] = useState<AdminDashboardOrgDetail | null>(null);
    const [docs, setDocs] = useState<AdminDocument[]>([]);
    const [members, setMembers] = useState<AdminDashboardOrgMember[]>([]);
    const [accessLinks, setAccessLinks] = useState<AdminDashboardAccessLink[]>(
        [],
    );
    const [agentTasks, setAgentTasks] = useState<AdminDashboardAgentTask[]>([]);
    const [chats, setChats] = useState<AdminDashboardChat[]>([]);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState('documents');
    const [actionLoading, setActionLoading] = useState<string | null>(null);
    const [renamingDoc, setRenamingDoc] = useState<string | null>(null);
    const [renameValue, setRenameValue] = useState('');
    const [inviteEmail, setInviteEmail] = useState('');

    const fetchOrg = useCallback(async () => {
        if (!token || !orgId) return;
        setLoading(true);
        try {
            const res = await adminDashboardApi.getOrganization(token, orgId);
            if (res.success && res.data) setOrg(res.data);
        } catch {
            // ignore
        }
        setLoading(false);
    }, [token, orgId]);

    useEffect(() => {
        fetchOrg();
    }, [fetchOrg]);

    // Lazy-load tab data
    const fetchTabData = useCallback(
        async (tab: string) => {
            if (!token || !orgId) return;
            try {
                switch (tab) {
                    case 'documents': {
                        if (docs.length > 0) return;
                        const res = await adminDashboardApi.getOrgDocuments(
                            token,
                            orgId,
                        );
                        if (res.success && res.data)
                            setDocs(
                                (
                                    res.data as unknown as {
                                        documents: AdminDocument[];
                                    }
                                ).documents || res.data,
                            );
                        break;
                    }
                    case 'users': {
                        if (members.length > 0) return;
                        const [memRes, linkRes] = await Promise.all([
                            adminDashboardApi.getOrgMembers(token, orgId),
                            adminDashboardApi.getOrgAccessLinks(token, orgId),
                        ]);
                        if (memRes.success && memRes.data)
                            setMembers(memRes.data);
                        if (linkRes.success && linkRes.data)
                            setAccessLinks(linkRes.data);
                        break;
                    }
                    case 'agent-tasks': {
                        if (agentTasks.length > 0 || chats.length > 0) return;
                        const [taskRes, chatRes] = await Promise.all([
                            adminDashboardApi.getOrgAgentTasks(token, orgId),
                            adminDashboardApi.getOrgChats(token, orgId),
                        ]);
                        if (taskRes.success && taskRes.data)
                            setAgentTasks(taskRes.data);
                        if (chatRes.success && chatRes.data)
                            setChats(chatRes.data);
                        break;
                    }
                }
            } catch {
                // ignore
            }
        },
        [
            token,
            orgId,
            docs.length,
            members.length,
            agentTasks.length,
            chats.length,
        ],
    );

    useEffect(() => {
        fetchTabData(activeTab);
    }, [activeTab, fetchTabData]);

    // ── Document actions ──────────────────────────────────────────────
    const handleDocAction = async (
        docId: string,
        action: 'reEmbed' | 'reProcess' | 'delete',
    ) => {
        if (!token || !orgId) return;
        setActionLoading(`${action}-${docId}`);
        try {
            if (action === 'reEmbed')
                await adminDashboardApi.reEmbedOrgDocument(token, orgId, docId);
            else if (action === 'reProcess')
                await adminDashboardApi.reProcessOrgDocument(
                    token,
                    orgId,
                    docId,
                );
            else if (action === 'delete') {
                await adminDashboardApi.deleteOrgDocument(token, orgId, docId);
                setDocs((prev) => prev.filter((d) => d.id !== docId));
            }
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleDocRename = async (docId: string) => {
        if (!token || !orgId || !renameValue.trim()) return;
        setActionLoading(`rename-${docId}`);
        try {
            await adminDashboardApi.renameOrgDocument(
                token,
                orgId,
                docId,
                renameValue.trim(),
            );
            setDocs((prev) =>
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

    // ── User actions ──────────────────────────────────────────────────
    const handleRemoveUser = async (userId: string) => {
        if (!token || !orgId) return;
        setActionLoading(`remove-${userId}`);
        try {
            await adminDashboardApi.removeOrgMember(token, orgId, userId);
            setMembers((prev) => prev.filter((m) => m.id !== userId));
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleInvite = async () => {
        if (!token || !orgId || !inviteEmail.trim()) return;
        setActionLoading('invite');
        try {
            await adminDashboardApi.createOrgAccessLink(token, orgId, {
                email: inviteEmail.trim(),
            });
            setInviteEmail('');
            // Refresh access links
            const res = await adminDashboardApi.getOrgAccessLinks(token, orgId);
            if (res.success && res.data) setAccessLinks(res.data);
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    const handleDeleteAccessLink = async (linkId: string) => {
        if (!token || !orgId) return;
        setActionLoading(`del-link-${linkId}`);
        try {
            await adminDashboardApi.deleteOrgAccessLink(token, orgId, linkId);
            setAccessLinks((prev) => prev.filter((l) => l.id !== linkId));
        } catch {
            // ignore
        }
        setActionLoading(null);
    };

    if (loading) {
        return (
            <div className="min-h-screen bg-[var(--paper-bg)]">
                <AdminNav />
                <main className="mx-auto max-w-7xl px-6 py-6">
                    <Skeleton className="mb-4 h-6 w-40" />
                    <Skeleton className="mb-6 h-10 w-80" />
                    <Skeleton className="h-96 w-full" />
                </main>
            </div>
        );
    }

    if (!org) {
        return (
            <div className="min-h-screen bg-[var(--paper-bg)]">
                <AdminNav />
                <main className="mx-auto max-w-7xl px-6 py-6">
                    <p className="text-[color:var(--ink-muted)]">
                        Organization not found
                    </p>
                </main>
            </div>
        );
    }

    return (
        <div className="min-h-screen bg-[var(--paper-bg)]">
            <AdminNav />
            <main className="mx-auto max-w-7xl px-6 py-6">
                {/* Back link + header */}
                <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.15, ease: EASING }}
                >
                    <Link
                        href="/admin"
                        className="mb-4 inline-flex items-center gap-1 text-[14px] text-[color:var(--ink-muted)] hover:text-[color:var(--ink)]"
                    >
                        <ArrowLeft className="h-4 w-4" />
                        Back to Organizations
                    </Link>

                    <div className="mb-6 flex items-center gap-3">
                        <h1 className="font-serif text-[24px] font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                            {org.name}
                        </h1>
                        <Badge variant={org.active ? 'default' : 'secondary'}>
                            {org.active ? 'Active' : 'Inactive'}
                        </Badge>
                        <span className="text-[13px] text-[color:var(--ink-muted)]">
                            {org.id}
                        </span>
                    </div>
                </motion.div>

                {/* Summary cards */}
                <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.21, ease: EASING }}
                    className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4 lg:grid-cols-6"
                >
                    {[
                        { label: 'Users', value: org._count.users },
                        { label: 'Documents', value: org._count.documents },
                        { label: 'Projects', value: org._count.projects },
                        { label: 'Workspaces', value: org._count.workspaces },
                        {
                            label: 'Service Jobs',
                            value: org._count.serviceJobs,
                        },
                        {
                            label: 'Agent Tasks',
                            value: org._count.agentTasks,
                        },
                    ].map((s) => (
                        <Card key={s.label}>
                            <CardContent className="p-3">
                                <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                    {s.label}
                                </p>
                                <p className="text-xl font-semibold tabular-nums text-[color:var(--ink)]">
                                    {s.value.toLocaleString()}
                                </p>
                            </CardContent>
                        </Card>
                    ))}
                </motion.div>

                {/* Tabs */}
                <motion.div
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.27, ease: EASING }}
                >
                    <Tabs value={activeTab} onValueChange={setActiveTab}>
                        <TabsList>
                            <TabsTrigger value="documents">
                                Documents
                            </TabsTrigger>
                            <TabsTrigger value="users">
                                Users & Invitations
                            </TabsTrigger>
                            <TabsTrigger value="agent-tasks">
                                Agent Tasks & Chats
                            </TabsTrigger>
                        </TabsList>

                        {/* Documents Tab */}
                        <TabsContent value="documents">
                            <Card>
                                <CardContent className="pt-6">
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
                                            {docs.length === 0 ? (
                                                <TableRow>
                                                    <TableCell
                                                        colSpan={6}
                                                        className="text-center text-[color:var(--ink-muted)]"
                                                    >
                                                        No documents
                                                    </TableCell>
                                                </TableRow>
                                            ) : (
                                                docs.map((doc) => (
                                                    <TableRow key={doc.id}>
                                                        <TableCell className="text-[14px] font-medium text-[color:var(--ink)]">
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
                                                                            handleDocRename(
                                                                                doc.id,
                                                                            )
                                                                        }
                                                                    />
                                                                    <Button
                                                                        size="sm"
                                                                        variant="ghost"
                                                                        className="h-7 px-2"
                                                                        onClick={() =>
                                                                            handleDocRename(
                                                                                doc.id,
                                                                            )
                                                                        }
                                                                        disabled={
                                                                            actionLoading ===
                                                                            `rename-${doc.id}`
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
                                                        <TableCell className="text-right tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                            {formatBytes(
                                                                doc.filesize,
                                                            )}
                                                        </TableCell>
                                                        <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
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
                                                                        handleDocAction(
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
                                                                        handleDocAction(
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
                                                                        handleDocAction(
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
                                </CardContent>
                            </Card>
                        </TabsContent>

                        {/* Users & Invitations Tab */}
                        <TabsContent value="users">
                            <div className="space-y-6">
                                {/* Members */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Members
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Name
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Email
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Role
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Joined
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Actions
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {(members.length > 0
                                                    ? members
                                                    : org.users
                                                ).map((user) => (
                                                    <TableRow key={user.id}>
                                                        <TableCell className="text-[14px] font-medium text-[color:var(--ink)]">
                                                            {user.firstName}{' '}
                                                            {user.lastName}
                                                        </TableCell>
                                                        <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                            {user.email}
                                                        </TableCell>
                                                        <TableCell>
                                                            <Badge
                                                                variant={
                                                                    user.organizationRole ===
                                                                    'ADMIN'
                                                                        ? 'default'
                                                                        : user.organizationRole ===
                                                                            'GUEST'
                                                                          ? 'outline'
                                                                          : 'secondary'
                                                                }
                                                            >
                                                                {
                                                                    user.organizationRole
                                                                }
                                                            </Badge>
                                                        </TableCell>
                                                        <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                            {new Date(
                                                                user.createdAt,
                                                            ).toLocaleDateString()}
                                                        </TableCell>
                                                        <TableCell className="text-right">
                                                            <Button
                                                                size="sm"
                                                                variant="ghost"
                                                                className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                                                onClick={() =>
                                                                    handleRemoveUser(
                                                                        user.id,
                                                                    )
                                                                }
                                                                disabled={
                                                                    actionLoading ===
                                                                    `remove-${user.id}`
                                                                }
                                                            >
                                                                {actionLoading ===
                                                                `remove-${user.id}` ? (
                                                                    <Loader2 className="h-3 w-3 animate-spin" />
                                                                ) : (
                                                                    <UserMinus className="mr-1 h-3 w-3" />
                                                                )}
                                                                Remove
                                                            </Button>
                                                        </TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </CardContent>
                                </Card>

                                {/* Access Links / Invitations */}
                                <Card>
                                    <CardHeader className="flex flex-row items-center justify-between">
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Invitations
                                        </CardTitle>
                                        <div className="flex items-center gap-2">
                                            <Input
                                                placeholder="Email address"
                                                value={inviteEmail}
                                                onChange={(e) =>
                                                    setInviteEmail(
                                                        e.target.value,
                                                    )
                                                }
                                                className="h-8 w-60"
                                                onKeyDown={(e) =>
                                                    e.key === 'Enter' &&
                                                    handleInvite()
                                                }
                                            />
                                            <Button
                                                size="sm"
                                                className="h-8"
                                                onClick={handleInvite}
                                                disabled={
                                                    actionLoading ===
                                                        'invite' ||
                                                    !inviteEmail.trim()
                                                }
                                            >
                                                {actionLoading === 'invite' ? (
                                                    <Loader2 className="mr-1 h-3 w-3 animate-spin" />
                                                ) : (
                                                    <Plus className="mr-1 h-3 w-3" />
                                                )}
                                                Invite
                                            </Button>
                                        </div>
                                    </CardHeader>
                                    <CardContent>
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Email
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Type
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Status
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
                                                {accessLinks.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={5}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No invitations
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    accessLinks.map((link) => (
                                                        <TableRow key={link.id}>
                                                            <TableCell className="text-[14px] font-medium text-[color:var(--ink)]">
                                                                {link.email}
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge variant="outline">
                                                                    {link.type}
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge
                                                                    variant={statusVariant(
                                                                        link.status.toUpperCase(),
                                                                    )}
                                                                >
                                                                    {
                                                                        link.status
                                                                    }
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                                {new Date(
                                                                    link.createdAt,
                                                                ).toLocaleDateString()}
                                                            </TableCell>
                                                            <TableCell className="text-right">
                                                                <Button
                                                                    size="sm"
                                                                    variant="ghost"
                                                                    className="h-7 px-2 text-xs text-destructive hover:text-destructive"
                                                                    onClick={() =>
                                                                        handleDeleteAccessLink(
                                                                            link.id,
                                                                        )
                                                                    }
                                                                    disabled={
                                                                        actionLoading ===
                                                                        `del-link-${link.id}`
                                                                    }
                                                                >
                                                                    <Trash2 className="h-3 w-3" />
                                                                </Button>
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    </CardContent>
                                </Card>
                            </div>
                        </TabsContent>

                        {/* Agent Tasks & Chats Tab */}
                        <TabsContent value="agent-tasks">
                            <div className="space-y-6">
                                {/* Agent Tasks */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Agent Tasks
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Prompt
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        User
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Status
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Created
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {agentTasks.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={4}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No agent tasks
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    agentTasks.map((task) => (
                                                        <TableRow key={task.id}>
                                                            <TableCell className="max-w-md truncate text-[14px] font-medium text-[color:var(--ink)]">
                                                                {task.prompt}
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {
                                                                    task
                                                                        .createdBy
                                                                        .firstName
                                                                }{' '}
                                                                {
                                                                    task
                                                                        .createdBy
                                                                        .lastName
                                                                }{' '}
                                                                (
                                                                {
                                                                    task
                                                                        .createdBy
                                                                        .email
                                                                }
                                                                )
                                                            </TableCell>
                                                            <TableCell>
                                                                <Badge
                                                                    variant={statusVariant(
                                                                        task.status,
                                                                    )}
                                                                >
                                                                    {
                                                                        task.status
                                                                    }
                                                                </Badge>
                                                            </TableCell>
                                                            <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                                {new Date(
                                                                    task.createdAt,
                                                                ).toLocaleDateString()}
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    </CardContent>
                                </Card>

                                {/* Chats */}
                                <Card>
                                    <CardHeader>
                                        <CardTitle className="text-base font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                            Chat Conversations
                                        </CardTitle>
                                    </CardHeader>
                                    <CardContent>
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        ID
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        User
                                                    </TableHead>
                                                    <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Turns
                                                    </TableHead>
                                                    <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                                        Last Active
                                                    </TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody>
                                                {chats.length === 0 ? (
                                                    <TableRow>
                                                        <TableCell
                                                            colSpan={4}
                                                            className="text-center text-[color:var(--ink-muted)]"
                                                        >
                                                            No chat
                                                            conversations
                                                        </TableCell>
                                                    </TableRow>
                                                ) : (
                                                    chats.map((chat) => (
                                                        <TableRow key={chat.id}>
                                                            <TableCell className="text-[11px] text-[color:var(--ink-muted)]">
                                                                {chat.id.slice(
                                                                    0,
                                                                    8,
                                                                )}
                                                                ...
                                                            </TableCell>
                                                            <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                                {
                                                                    chat
                                                                        .createdBy
                                                                        .firstName
                                                                }{' '}
                                                                {
                                                                    chat
                                                                        .createdBy
                                                                        .lastName
                                                                }
                                                            </TableCell>
                                                            <TableCell className="text-right tabular-nums text-[13px]">
                                                                {
                                                                    chat._count
                                                                        .agentTasks
                                                                }
                                                            </TableCell>
                                                            <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                                {new Date(
                                                                    chat.updatedAt,
                                                                ).toLocaleDateString()}
                                                            </TableCell>
                                                        </TableRow>
                                                    ))
                                                )}
                                            </TableBody>
                                        </Table>
                                    </CardContent>
                                </Card>
                            </div>
                        </TabsContent>
                    </Tabs>
                </motion.div>
            </main>
        </div>
    );
}
