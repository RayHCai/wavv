'use client';

import { useEffect, useState, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { ShieldCheck } from 'lucide-react';
import { adminApi, type AdminUser } from '@/lib/api';
import {
    Table,
    TableHeader,
    TableBody,
    TableHead,
    TableRow,
    TableCell,
} from '@/components/ui/table';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';

export default function AdminAdminsPage() {
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [admins, setAdmins] = useState<AdminUser[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [togglingIds, setTogglingIds] = useState<Set<string>>(new Set());

    useEffect(() => {
        const fetchAdmins = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                const res = await adminApi.listAdmins(token);
                if (res.data) setAdmins(res.data);
            } catch {
                // Fallback: try the searchUsers endpoint
                try {
                    const token = await getTokenRef.current();
                    if (!token) return;
                    const res = await adminApi.searchUsers(token, '', 100);
                    if (res.data) {
                        setAdmins(res.data);
                    }
                } catch {
                    setError('Failed to load admin list.');
                }
            } finally {
                setLoading(false);
            }
        };
        fetchAdmins();
    }, []);

    const handleToggleSuperAdmin = async (user: AdminUser) => {
        setTogglingIds((prev) => new Set(prev).add(user.id));
        try {
            const token = await getTokenRef.current();
            if (!token) return;
            await adminApi.setSuperAdmin(token, user.id, true);
            toast.success(
                `Super admin status updated for ${user.firstName} ${user.lastName}`,
            );
            // Refresh list
            const res = await adminApi.listAdmins(token);
            if (res.data) setAdmins(res.data);
        } catch {
            toast.error('Failed to update super admin status');
        } finally {
            setTogglingIds((prev) => {
                const next = new Set(prev);
                next.delete(user.id);
                return next;
            });
        }
    };

    const formatDate = (dateStr: string) => {
        return new Date(dateStr).toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
        });
    };

    return (
        <div className="flex-1 overflow-auto">
            <div className="max-w-5xl mx-auto px-6 py-8">
                <div className="mb-6">
                    <h1 className="text-lg font-semibold flex items-center gap-2">
                        <ShieldCheck className="h-5 w-5" />
                        Super Admins
                    </h1>
                    <p className="text-sm text-muted-foreground mt-1">
                        Manage platform-level super administrator access.
                    </p>
                </div>

                {error && (
                    <div className="mb-4 p-3 rounded-lg border border-red-200 bg-red-50 text-sm text-red-700">
                        {error}
                    </div>
                )}

                <div className="border rounded-lg">
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Name</TableHead>
                                <TableHead>Email</TableHead>
                                <TableHead>Organization</TableHead>
                                <TableHead>Role</TableHead>
                                <TableHead>Joined</TableHead>
                                <TableHead className="text-right">
                                    Super Admin
                                </TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {loading ? (
                                Array.from({ length: 3 }).map((_, i) => (
                                    <TableRow key={i}>
                                        <TableCell>
                                            <Skeleton className="h-4 w-28" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-36" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-24" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-16" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-20" />
                                        </TableCell>
                                        <TableCell>
                                            <Skeleton className="h-4 w-10 ml-auto" />
                                        </TableCell>
                                    </TableRow>
                                ))
                            ) : admins.length === 0 ? (
                                <TableRow>
                                    <TableCell
                                        colSpan={6}
                                        className="text-center py-8 text-muted-foreground"
                                    >
                                        No admins found.
                                    </TableCell>
                                </TableRow>
                            ) : (
                                admins.map((admin) => (
                                    <TableRow key={admin.id}>
                                        <TableCell className="font-medium">
                                            {admin.firstName} {admin.lastName}
                                        </TableCell>
                                        <TableCell className="text-muted-foreground">
                                            {admin.email}
                                        </TableCell>
                                        <TableCell>
                                            {admin.organization?.name || '-'}
                                        </TableCell>
                                        <TableCell>
                                            <Badge
                                                variant={
                                                    admin.organizationRole ===
                                                    'ADMIN'
                                                        ? 'default'
                                                        : 'secondary'
                                                }
                                                className="text-[10px]"
                                            >
                                                {admin.organizationRole
                                                    .charAt(0)
                                                    .toUpperCase() +
                                                    admin.organizationRole
                                                        .slice(1)
                                                        .toLowerCase()}
                                            </Badge>
                                        </TableCell>
                                        <TableCell className="text-xs text-muted-foreground">
                                            {formatDate(admin.createdAt)}
                                        </TableCell>
                                        <TableCell className="text-right">
                                            <Switch
                                                checked={true}
                                                disabled={togglingIds.has(
                                                    admin.id,
                                                )}
                                                onCheckedChange={() =>
                                                    handleToggleSuperAdmin(
                                                        admin,
                                                    )
                                                }
                                                size="sm"
                                            />
                                        </TableCell>
                                    </TableRow>
                                ))
                            )}
                        </TableBody>
                    </Table>
                </div>
            </div>
        </div>
    );
}
