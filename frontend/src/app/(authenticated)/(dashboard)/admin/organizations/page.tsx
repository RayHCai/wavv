'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import {
    Search,
    ChevronLeft,
    ChevronRight,
    ArrowLeft,
    Plus,
} from 'lucide-react';
import { adminApi, type AdminOrganization } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { CreateOrganizationDialog } from '@/components/admin/CreateOrganizationDialog';

const PAGE_LIMIT = 20;

export default function AdminOrganizationsPage() {
    const router = useRouter();
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [organizations, setOrganizations] = useState<AdminOrganization[]>([]);
    const [total, setTotal] = useState(0);
    const [page, setPage] = useState(1);
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [createOrgOpen, setCreateOrgOpen] = useState(false);

    const searchTimeoutRef = useRef<NodeJS.Timeout | null>(null);

    const fetchOrganizations = useCallback(
        async (pageNum: number, searchQuery: string) => {
            try {
                setLoading(true);
                setError(null);
                const token = await getTokenRef.current();
                if (!token) return;

                const res = await adminApi.listOrganizations(token, {
                    page: pageNum,
                    limit: PAGE_LIMIT,
                    search: searchQuery || undefined,
                });

                if (res.data) {
                    // Handle both paginated { organizations, total } and flat array responses
                    const orgs = Array.isArray(res.data)
                        ? res.data
                        : (res.data.organizations ?? []);
                    const count = Array.isArray(res.data)
                        ? res.data.length
                        : (res.data.total ?? 0);
                    setOrganizations(orgs);
                    setTotal(count);
                }
            } catch {
                try {
                    const token = await getTokenRef.current();
                    if (!token) return;
                    const res = await adminApi.searchOrganizations(
                        token,
                        searchQuery,
                        PAGE_LIMIT,
                    );
                    if (res.data) {
                        setOrganizations(res.data);
                        setTotal(res.data.length);
                    }
                } catch {
                    setError('Failed to load organizations.');
                }
            } finally {
                setLoading(false);
            }
        },
        [],
    );

    useEffect(() => {
        fetchOrganizations(page, search);
    }, [page, fetchOrganizations]);

    const handleSearchChange = (value: string) => {
        setSearch(value);
        if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
        searchTimeoutRef.current = setTimeout(() => {
            setPage(1);
            fetchOrganizations(1, value);
        }, 300);
    };

    const totalPages = Math.ceil(total / PAGE_LIMIT);

    const formatDate = (dateStr: string) => {
        return new Date(dateStr).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });
    };

    return (
        <div className="flex-1 overflow-auto">
            <div className="max-w-6xl mx-auto px-6 py-6 space-y-5">
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => router.push('/admin')}
                        className="p-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted transition-colors hover:bg-accent-row-hover cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <div>
                        <h1 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                            Organizations
                        </h1>
                        <p className="font-sans text-[11px] text-dashboard-text-muted mt-0.5">
                            Manage all tenant organizations on the platform.
                        </p>
                    </div>
                </div>

                {/* Search + New Org */}
                <div className="flex items-center gap-2">
                    <div className="relative max-w-xs flex-1">
                        <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-dashboard-text-muted" />
                        <input
                            placeholder="Search organizations..."
                            value={search}
                            onChange={(e) => handleSearchChange(e.target.value)}
                            className="w-full h-8 pl-8 pr-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                        />
                    </div>
                    <button
                        onClick={() => setCreateOrgOpen(true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer shrink-0"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        New Organization
                    </button>
                </div>

                <CreateOrganizationDialog
                    open={createOrgOpen}
                    onOpenChange={setCreateOrgOpen}
                    onCreated={() => fetchOrganizations(page, search)}
                />

                {error && (
                    <div className="p-3 rounded-lg border border-status-urgent/20 bg-status-urgent-bg text-[12px] text-status-urgent">
                        {error}
                    </div>
                )}

                {/* Table */}
                <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                    <table className="w-full">
                        <thead>
                            <tr className="border-b border-dashboard-border">
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Name
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Members
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Projects
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Documents
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Status
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Created
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                Array.from({ length: 5 }).map((_, i) => (
                                    <tr
                                        key={i}
                                        className="border-b border-dashboard-border-light last:border-0"
                                    >
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-28 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-8 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-8 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-8 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-4 w-14 rounded-full bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-20 bg-dashboard-border" />
                                        </td>
                                    </tr>
                                ))
                            ) : organizations.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={6}
                                        className="text-center py-10 font-sans text-[12px] text-dashboard-text-muted"
                                    >
                                        No organizations found.
                                    </td>
                                </tr>
                            ) : (
                                organizations.map((org) => (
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
                                            <div>
                                                <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                                    {org.name}
                                                </p>
                                                {org.slug && (
                                                    <p className="font-mono text-[9px] text-dashboard-text-faint">
                                                        {org.slug}
                                                    </p>
                                                )}
                                            </div>
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {org._count.users}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {org._count.projects}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {org._count.documents}
                                        </td>
                                        <td className="px-4.5 py-2">
                                            <Badge
                                                variant="outline"
                                                className={cn(
                                                    'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                                    org.active
                                                        ? 'text-status-complete bg-status-complete-bg'
                                                        : 'text-dashboard-text-muted bg-muted/40',
                                                )}
                                            >
                                                {org.active
                                                    ? 'Active'
                                                    : 'Inactive'}
                                            </Badge>
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                            {formatDate(org.createdAt)}
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Pagination */}
                {totalPages > 1 && (
                    <div className="flex items-center justify-between">
                        <p className="font-sans text-[10px] text-dashboard-text-muted">
                            Showing {(page - 1) * PAGE_LIMIT + 1} to{' '}
                            {Math.min(page * PAGE_LIMIT, total)} of {total}
                        </p>
                        <div className="flex items-center gap-1.5">
                            <button
                                disabled={page <= 1}
                                onClick={() => setPage((p) => p - 1)}
                                className="p-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted transition-colors hover:bg-accent-row-hover cursor-pointer disabled:opacity-40"
                            >
                                <ChevronLeft className="w-3.5 h-3.5" />
                            </button>
                            <span className="font-sans text-[10px] text-dashboard-text-muted">
                                {page} / {totalPages}
                            </span>
                            <button
                                disabled={page >= totalPages}
                                onClick={() => setPage((p) => p + 1)}
                                className="p-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted transition-colors hover:bg-accent-row-hover cursor-pointer disabled:opacity-40"
                            >
                                <ChevronRight className="w-3.5 h-3.5" />
                            </button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
