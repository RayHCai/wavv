'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { Search, ChevronLeft, ChevronRight } from 'lucide-react';
import { adminApi, type AdminOrganization } from '@/lib/api';
import {
    Table,
    TableHeader,
    TableBody,
    TableHead,
    TableRow,
    TableCell,
} from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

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
                    setOrganizations(res.data.organizations);
                    setTotal(res.data.total);
                }
            } catch {
                // Fallback: try the search endpoint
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
            <div className="max-w-6xl mx-auto px-6 py-8">
                <div className="mb-6">
                    <h1 className="text-lg font-semibold">Organizations</h1>
                    <p className="text-sm text-muted-foreground mt-1">
                        Manage all tenant organizations on the platform.
                    </p>
                </div>

                {/* Search */}
                <div className="mb-4 relative max-w-sm">
                    <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                    <Input
                        placeholder="Search organizations..."
                        value={search}
                        onChange={(e) => handleSearchChange(e.target.value)}
                        className="pl-8 h-9"
                    />
                </div>

                {error && (
                    <div className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
                        {error}
                    </div>
                )}

                {/* Table */}
                <div className="border rounded-lg">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Name</TableHead>
                                <TableHead>Members</TableHead>
                                <TableHead>Projects</TableHead>
                                <TableHead>Documents</TableHead>
                                <TableHead>Chats</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Created</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {loading ? (
                                Array.from({ length: 5 }).map((_, i) => (
                                    <TableRow key={i}>
                                        <TableCell>
                                            <Skeleton className="h-4 w-32" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-10" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-10" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-10" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-10" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-16" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-20" />
                                        </TableCell>
                                    </TableRow>
                                ))
                            ) : organizations.length === 0 ? (
                                <TableRow>
                                    <TableCell
                                        colSpan={7}
                                        className="text-center py-8 text-muted-foreground"
                                    >
                                        No organizations found.
                                    </TableCell>
                                </TableRow>
                            ) : (
                                organizations.map((org) => (
                                    <TableRow
                                        key={org.id}
                                        className="cursor-pointer"
                                        onClick={() =>
                                            router.push(
                                                `/admin/organizations/${org.id}`,
                                            )
                                        }
                                    >
                                        <TableCell className="font-medium">
                                            <div>
                                                <p>{org.name}</p>
                                                {org.slug && (
                                                    <p className="text-xs text-muted-foreground font-mono">
                                                        {org.slug}
                                                    </p>
                                                )}
                                            </div>
                                        </TableCell>
                                        <TableCell>
                                            {org._count.users}
                                        </TableCell>
                                        <TableCell>
                                            {org._count.projects}
                                        </TableCell>
                                        <TableCell>
                                            {org._count.documents}
                                        </TableCell>
                                        <TableCell>
                                            {org._count.chatConversations}
                                        </TableCell>
                                        <TableCell>
                                            <Badge
                                                variant={
                                                    org.active
                                                        ? 'default'
                                                        : 'secondary'
                                                }
                                                className="text-[10px]"
                                            >
                                                {org.active
                                                    ? 'Active'
                                                    : 'Inactive'}
                                            </Badge>
                                        </TableCell>
                                        <TableCell className="text-xs text-muted-foreground">
                                            {formatDate(org.createdAt)}
                                        </TableCell>
                                    </TableRow>
                                ))
                            )}
                        </TableBody>
                    </Table>
                </div>

                {/* Pagination */}
                {totalPages > 1 && (
                    <div className="flex items-center justify-between mt-4">
                        <p className="text-sm text-muted-foreground">
                            Showing {(page - 1) * PAGE_LIMIT + 1} to{' '}
                            {Math.min(page * PAGE_LIMIT, total)} of {total}
                        </p>
                        <div className="flex items-center gap-2">
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page <= 1}
                                onClick={() => setPage((p) => p - 1)}
                            >
                                <ChevronLeft className="h-4 w-4" />
                            </Button>
                            <span className="text-sm">
                                {page} / {totalPages}
                            </span>
                            <Button
                                variant="outline"
                                size="sm"
                                disabled={page >= totalPages}
                                onClick={() => setPage((p) => p + 1)}
                            >
                                <ChevronRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                )}
            </div>
        </div>
    );
}
