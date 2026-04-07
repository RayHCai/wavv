'use client';

import { useEffect, useState, useRef } from 'react';
import { useAuth } from '@clerk/nextjs';
import { ShieldCheck, ArrowLeft } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { adminApi, type AdminUser } from '@/lib/api';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

export default function AdminAdminsPage() {
    const { getToken } = useAuth();
    const router = useRouter();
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
            <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => router.push('/admin')}
                        className="p-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted transition-colors hover:bg-accent-row-hover cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <ShieldCheck className="h-4 w-4 text-(--accent)" />
                    <div>
                        <h1 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                            Super Admins
                        </h1>
                        <p className="font-sans text-[11px] text-dashboard-text-muted mt-0.5">
                            Manage platform-level super administrator access.
                        </p>
                    </div>
                </div>

                {error && (
                    <div className="p-3 rounded-lg border border-status-urgent/20 bg-status-urgent-bg text-[12px] text-status-urgent">
                        {error}
                    </div>
                )}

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
                                    Organization
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Role
                                </th>
                                <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Joined
                                </th>
                                <th className="px-4.5 py-2 text-right font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                    Super Admin
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {loading ? (
                                Array.from({ length: 3 }).map((_, i) => (
                                    <tr
                                        key={i}
                                        className="border-b border-dashboard-border-light last:border-0"
                                    >
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-28 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-36 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-24 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-4 w-14 rounded-full bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5">
                                            <Skeleton className="h-3 w-20 bg-dashboard-border" />
                                        </td>
                                        <td className="px-4.5 py-2.5 text-right">
                                            <Skeleton className="h-4 w-8 ml-auto bg-dashboard-border" />
                                        </td>
                                    </tr>
                                ))
                            ) : admins.length === 0 ? (
                                <tr>
                                    <td
                                        colSpan={6}
                                        className="text-center py-10 font-sans text-[12px] text-dashboard-text-muted"
                                    >
                                        No admins found.
                                    </td>
                                </tr>
                            ) : (
                                admins.map((admin) => (
                                    <tr
                                        key={admin.id}
                                        className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover transition-colors"
                                    >
                                        <td className="px-4.5 py-2 font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                            {admin.firstName} {admin.lastName}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[11px] text-dashboard-text-muted">
                                            {admin.email}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {admin.organization?.name || '—'}
                                        </td>
                                        <td className="px-4.5 py-2">
                                            <Badge
                                                variant="outline"
                                                className={cn(
                                                    'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                                    admin.organizationRole ===
                                                        'ADMIN'
                                                        ? 'text-(--accent) bg-accent-subtle'
                                                        : 'text-dashboard-text-muted bg-muted/40',
                                                )}
                                            >
                                                {admin.organizationRole
                                                    .charAt(0)
                                                    .toUpperCase() +
                                                    admin.organizationRole
                                                        .slice(1)
                                                        .toLowerCase()}
                                            </Badge>
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                            {formatDate(admin.createdAt)}
                                        </td>
                                        <td className="px-4.5 py-2 text-right">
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
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>
        </div>
    );
}
