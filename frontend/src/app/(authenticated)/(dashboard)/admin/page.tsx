'use client';

import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import {
    Building2,
    Users,
    FileText,
    MessageSquare,
    FolderKanban,
    ListTodo,
    Layers,
    Search,
    Loader2,
    ShieldCheck,
    Trash2,
    Plus,
} from 'lucide-react';
import {
    adminApi,
    type AdminStats,
    type AdminOrganization,
    type AdminUser,
    type AdminDocument,
} from '@/lib/api';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Button } from '@/components/ui/button';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { cn } from '@/lib/utils';
import { CreateOrganizationDialog } from '@/components/admin/CreateOrganizationDialog';

function StatCard({
    label,
    value,
    icon: Icon,
}: {
    label: string;
    value: number;
    icon: React.ElementType;
}) {
    return (
        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border p-4 flex items-center gap-3 transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]">
            <div className="h-8 w-8 rounded-lg bg-accent-subtle flex items-center justify-center shrink-0">
                <Icon className="h-4 w-4 text-(--accent)" />
            </div>
            <div>
                <p className="text-lg font-semibold tracking-tight text-dashboard-text-primary leading-none">
                    {value?.toLocaleString() ?? '—'}
                </p>
                <p className="font-sans text-[10px] text-dashboard-text-muted mt-0.5">
                    {label}
                </p>
            </div>
        </div>
    );
}

export default function AdminPage() {
    const { getToken } = useAuth();
    const router = useRouter();
    const [isAuthorized, setIsAuthorized] = useState<boolean | null>(null);
    const [stats, setStats] = useState<AdminStats | null>(null);
    const [organizations, setOrganizations] = useState<AdminOrganization[]>([]);
    const [users, setUsers] = useState<AdminUser[]>([]);
    const [documents, setDocuments] = useState<AdminDocument[]>([]);
    const [activeTab, setActiveTab] = useState<
        'organizations' | 'users' | 'documents'
    >('organizations');
    const [orgSearch, setOrgSearch] = useState('');
    const [userSearch, setUserSearch] = useState('');
    const [docSearch, setDocSearch] = useState('');
    const [deletingDocIds, setDeletingDocIds] = useState<Set<string>>(
        new Set(),
    );
    const [isLoading, setIsLoading] = useState(true);
    const [createOrgOpen, setCreateOrgOpen] = useState(false);

    useEffect(() => {
        const check = async () => {
            try {
                const token = await getToken();
                if (!token) return;
                const res = await adminApi.checkAccess(token);
                if (res.data?.isSuperAdmin) {
                    setIsAuthorized(true);
                } else {
                    setIsAuthorized(false);
                    router.replace('/home');
                }
            } catch {
                setIsAuthorized(false);
                router.replace('/home');
            }
        };
        check();
    }, [getToken, router]);

    useEffect(() => {
        if (!isAuthorized) return;
        const load = async () => {
            try {
                const token = await getToken();
                if (!token) return;
                const [statsRes, orgsRes, usersRes, docsRes] =
                    await Promise.all([
                        adminApi.getStats(token),
                        adminApi.searchOrganizations(token),
                        adminApi.searchUsers(token),
                        adminApi.searchDocuments(token),
                    ]);
                if (statsRes.data) setStats(statsRes.data);
                if (orgsRes.data) setOrganizations(orgsRes.data);
                if (usersRes.data) setUsers(usersRes.data);
                if (docsRes.data) setDocuments(docsRes.data);
            } catch {
                toast.error('Failed to load admin data');
            } finally {
                setIsLoading(false);
            }
        };
        load();
    }, [isAuthorized, getToken]);

    const searchOrgs = useCallback(
        async (q: string) => {
            const token = await getToken();
            if (!token) return;
            const res = await adminApi.searchOrganizations(token, q);
            if (res.data) setOrganizations(res.data);
        },
        [getToken],
    );

    const searchUsers = useCallback(
        async (q: string) => {
            const token = await getToken();
            if (!token) return;
            const res = await adminApi.searchUsers(token, q);
            if (res.data) setUsers(res.data);
        },
        [getToken],
    );

    const searchDocs = useCallback(
        async (q: string) => {
            const token = await getToken();
            if (!token) return;
            const res = await adminApi.searchDocuments(token, q);
            if (res.data) setDocuments(res.data);
        },
        [getToken],
    );

    useEffect(() => {
        const t = setTimeout(() => searchOrgs(orgSearch), 300);
        return () => clearTimeout(t);
    }, [orgSearch, searchOrgs]);

    useEffect(() => {
        const t = setTimeout(() => searchUsers(userSearch), 300);
        return () => clearTimeout(t);
    }, [userSearch, searchUsers]);

    useEffect(() => {
        const t = setTimeout(() => searchDocs(docSearch), 300);
        return () => clearTimeout(t);
    }, [docSearch, searchDocs]);

    const handleDeleteDocument = useCallback(
        async (docId: string) => {
            const token = await getToken();
            if (!token) return;
            setDeletingDocIds((prev) => new Set(prev).add(docId));
            try {
                const res = await adminApi.deleteDocument(token, docId);
                if (res.success) {
                    toast.success('Document deletion initiated');
                    setDocuments((prev) => prev.filter((d) => d.id !== docId));
                } else {
                    toast.error(
                        res.error?.message || 'Failed to delete document',
                    );
                }
            } catch {
                toast.error('Failed to delete document');
            } finally {
                setDeletingDocIds((prev) => {
                    const next = new Set(prev);
                    next.delete(docId);
                    return next;
                });
            }
        },
        [getToken],
    );

    if (isAuthorized === null || isAuthorized === false || isLoading) {
        return (
            <div className="flex items-center justify-center h-full">
                <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
            </div>
        );
    }

    const tabs = [
        {
            id: 'organizations' as const,
            label: 'Organizations',
            icon: Building2,
        },
        { id: 'users' as const, label: 'Users', icon: Users },
        { id: 'documents' as const, label: 'Documents', icon: FileText },
    ];

    return (
        <div className="flex-1 overflow-auto">
            <div className="max-w-6xl mx-auto px-6 py-6 space-y-5">
                {/* Header */}
                <div className="flex items-center justify-between">
                    <div>
                        <h1 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                            Admin Panel
                        </h1>
                        <p className="font-sans text-[11px] text-dashboard-text-muted mt-0.5">
                            Internal CRM and data management
                        </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                        <button
                            onClick={() => setCreateOrgOpen(true)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                        >
                            <Plus className="h-3.5 w-3.5" />
                            New Organization
                        </button>
                        <button
                            onClick={() => router.push('/admin/organizations')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                        >
                            <Building2 className="h-3.5 w-3.5" />
                            Organizations
                        </button>
                        <button
                            onClick={() => router.push('/admin/admins')}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                        >
                            <ShieldCheck className="h-3.5 w-3.5" />
                            Admins
                        </button>
                    </div>
                </div>

                {/* Stats */}
                {stats && (
                    <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-2.5">
                        <StatCard
                            label="Organizations"
                            value={stats.totalOrganizations}
                            icon={Building2}
                        />
                        <StatCard
                            label="Users"
                            value={stats.totalUsers}
                            icon={Users}
                        />
                        <StatCard
                            label="Documents"
                            value={stats.totalDocuments}
                            icon={FileText}
                        />
                        <StatCard
                            label="Agent Tasks"
                            value={stats.totalAgentTasks}
                            icon={MessageSquare}
                        />
                        <StatCard
                            label="Projects"
                            value={stats.totalProjects}
                            icon={FolderKanban}
                        />
                        <StatCard
                            label="Tasks"
                            value={stats.totalTasks}
                            icon={ListTodo}
                        />
                        <StatCard
                            label="Workspaces"
                            value={stats.totalWorkspaces}
                            icon={Layers}
                        />
                    </div>
                )}

                <Separator className="bg-dashboard-border-light" />

                {/* Tab bar */}
                <div className="flex items-center gap-0.5 bg-muted/40 rounded-md p-0.5 w-fit">
                    {tabs.map((tab) => (
                        <button
                            key={tab.id}
                            onClick={() => setActiveTab(tab.id)}
                            className={cn(
                                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-[11px] font-medium transition-colors cursor-pointer',
                                activeTab === tab.id
                                    ? 'bg-background shadow-sm text-dashboard-text-primary'
                                    : 'text-dashboard-text-muted hover:text-dashboard-text-primary',
                            )}
                        >
                            <tab.icon className="h-3.5 w-3.5" />
                            {tab.label}
                        </button>
                    ))}
                </div>

                {/* Organizations Tab */}
                {activeTab === 'organizations' && (
                    <div className="space-y-3">
                        <div className="relative max-w-xs">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-dashboard-text-muted" />
                            <input
                                placeholder="Search organizations..."
                                value={orgSearch}
                                onChange={(e) => setOrgSearch(e.target.value)}
                                className="w-full h-8 pl-8 pr-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                            />
                        </div>
                        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                            <table className="w-full">
                                <thead>
                                    <tr className="border-b border-dashboard-border">
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Name
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Slug
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Users
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Documents
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Projects
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Chats
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Created
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {organizations.map((org) => (
                                        <tr
                                            key={org.id}
                                            onClick={() =>
                                                router.push(
                                                    `/admin/organizations/${org.id}`,
                                                )
                                            }
                                            className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover cursor-pointer transition-colors"
                                        >
                                            <td className="px-4.5 py-2">
                                                <span className="font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                                    {org.name}
                                                </span>
                                                {!org.active && (
                                                    <Badge
                                                        variant="outline"
                                                        className="ml-2 text-[9px] font-medium border-dashboard-border text-dashboard-text-muted px-1.5 py-0"
                                                    >
                                                        Inactive
                                                    </Badge>
                                                )}
                                            </td>
                                            <td className="px-4.5 py-2 font-mono text-[10px] text-dashboard-text-muted">
                                                {org.slug}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                                {org._count.users}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                                {org._count.documents}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                                {org._count.projects}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                                {org._count.chatConversations}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                                {new Date(
                                                    org.createdAt,
                                                ).toLocaleDateString()}
                                            </td>
                                        </tr>
                                    ))}
                                    {organizations.length === 0 && (
                                        <tr>
                                            <td
                                                colSpan={7}
                                                className="text-center py-10 font-sans text-[12px] text-dashboard-text-muted"
                                            >
                                                No organizations found
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                {/* Users Tab */}
                {activeTab === 'users' && (
                    <div className="space-y-3">
                        <div className="relative max-w-xs">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-dashboard-text-muted" />
                            <input
                                placeholder="Search users..."
                                value={userSearch}
                                onChange={(e) => setUserSearch(e.target.value)}
                                className="w-full h-8 pl-8 pr-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                            />
                        </div>
                        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                            <table className="w-full">
                                <thead>
                                    <tr className="border-b border-dashboard-border">
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Name
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Email
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Role
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Organization
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Created
                                        </th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {users.map((user) => (
                                        <tr
                                            key={user.id}
                                            className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover transition-colors"
                                        >
                                            <td className="px-4.5 py-2 font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                                {user.firstName} {user.lastName}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[11px] text-dashboard-text-muted">
                                                {user.email}
                                            </td>
                                            <td className="px-4.5 py-2">
                                                <Badge
                                                    variant="outline"
                                                    className={cn(
                                                        'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                                        user.organizationRole ===
                                                            'ADMIN'
                                                            ? 'text-(--accent) bg-accent-subtle'
                                                            : 'text-dashboard-text-muted bg-muted/40',
                                                    )}
                                                >
                                                    {user.organizationRole}
                                                </Badge>
                                            </td>
                                            <td
                                                className="px-4.5 py-2 font-sans text-[12px] text-(--accent) cursor-pointer hover:underline"
                                                onClick={() =>
                                                    router.push(
                                                        `/admin/organizations/${user.organizationId}`,
                                                    )
                                                }
                                            >
                                                {user.organization.name}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                                {new Date(
                                                    user.createdAt,
                                                ).toLocaleDateString()}
                                            </td>
                                        </tr>
                                    ))}
                                    {users.length === 0 && (
                                        <tr>
                                            <td
                                                colSpan={5}
                                                className="text-center py-10 font-sans text-[12px] text-dashboard-text-muted"
                                            >
                                                No users found
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}

                <CreateOrganizationDialog
                    open={createOrgOpen}
                    onOpenChange={setCreateOrgOpen}
                    onCreated={() => searchOrgs(orgSearch)}
                />

                {/* Documents Tab */}
                {activeTab === 'documents' && (
                    <div className="space-y-3">
                        <div className="relative max-w-xs">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-dashboard-text-muted" />
                            <input
                                placeholder="Search documents..."
                                value={docSearch}
                                onChange={(e) => setDocSearch(e.target.value)}
                                className="w-full h-8 pl-8 pr-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                            />
                        </div>
                        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                            <table className="w-full">
                                <thead>
                                    <tr className="border-b border-dashboard-border">
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Name
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Status
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Source
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Organization
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Size
                                        </th>
                                        <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                            Created
                                        </th>
                                        <th className="w-10" />
                                    </tr>
                                </thead>
                                <tbody>
                                    {documents.map((doc) => (
                                        <tr
                                            key={doc.id}
                                            className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover transition-colors"
                                        >
                                            <td className="px-4.5 py-2 font-sans text-[12px] font-[450] text-dashboard-text-primary max-w-48 truncate">
                                                {doc.originalName}
                                            </td>
                                            <td className="px-4.5 py-2">
                                                <Badge
                                                    variant="outline"
                                                    className={cn(
                                                        'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                                        doc.status === 'READY'
                                                            ? 'text-status-complete bg-status-complete-bg'
                                                            : doc.status ===
                                                                'FAILED'
                                                              ? 'text-status-urgent bg-status-urgent-bg'
                                                              : 'text-status-pending bg-status-pending-bg',
                                                    )}
                                                >
                                                    {doc.status}
                                                </Badge>
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[10px] text-dashboard-text-muted">
                                                {doc.source
                                                    .replace(/_/g, ' ')
                                                    .toLowerCase()}
                                            </td>
                                            <td
                                                className="px-4.5 py-2 font-sans text-[12px] text-(--accent) cursor-pointer hover:underline"
                                                onClick={() =>
                                                    router.push(
                                                        `/admin/organizations/${doc.organization.id}`,
                                                    )
                                                }
                                            >
                                                {doc.organization.name}
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[10px] text-dashboard-text-muted">
                                                {(
                                                    doc.filesize /
                                                    1024 /
                                                    1024
                                                ).toFixed(2)}{' '}
                                                MB
                                            </td>
                                            <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                                {new Date(
                                                    doc.createdAt,
                                                ).toLocaleDateString()}
                                            </td>
                                            <td className="px-2 py-2">
                                                <AlertDialog>
                                                    <AlertDialogTrigger asChild>
                                                        <Button
                                                            variant="ghost"
                                                            size="icon"
                                                            className="h-7 w-7 text-dashboard-text-muted hover:text-status-urgent cursor-pointer"
                                                            disabled={deletingDocIds.has(
                                                                doc.id,
                                                            )}
                                                        >
                                                            {deletingDocIds.has(
                                                                doc.id,
                                                            ) ? (
                                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                                            ) : (
                                                                <Trash2 className="h-3.5 w-3.5" />
                                                            )}
                                                        </Button>
                                                    </AlertDialogTrigger>
                                                    <AlertDialogContent>
                                                        <AlertDialogHeader>
                                                            <AlertDialogTitle>
                                                                Delete document
                                                            </AlertDialogTitle>
                                                            <AlertDialogDescription>
                                                                This will
                                                                permanently
                                                                delete{' '}
                                                                <span className="font-medium text-foreground">
                                                                    {
                                                                        doc.originalName
                                                                    }
                                                                </span>{' '}
                                                                including its S3
                                                                files and
                                                                Weaviate
                                                                embeddings. This
                                                                action cannot be
                                                                undone.
                                                            </AlertDialogDescription>
                                                        </AlertDialogHeader>
                                                        <AlertDialogFooter>
                                                            <AlertDialogCancel>
                                                                Cancel
                                                            </AlertDialogCancel>
                                                            <AlertDialogAction
                                                                onClick={() =>
                                                                    handleDeleteDocument(
                                                                        doc.id,
                                                                    )
                                                                }
                                                                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                                            >
                                                                Delete
                                                            </AlertDialogAction>
                                                        </AlertDialogFooter>
                                                    </AlertDialogContent>
                                                </AlertDialog>
                                            </td>
                                        </tr>
                                    ))}
                                    {documents.length === 0 && (
                                        <tr>
                                            <td
                                                colSpan={7}
                                                className="text-center py-10 font-sans text-[12px] text-dashboard-text-muted"
                                            >
                                                No documents found
                                            </td>
                                        </tr>
                                    )}
                                </tbody>
                            </table>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
