'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { AdminNav } from '@/components/admin-dashboard/AdminNav';
import { motion } from 'framer-motion';
import {
    adminDashboardApi,
    AdminDashboardStats,
    AdminDashboardOrg,
} from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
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
    Building2,
    Users,
    FileText,
    FolderOpen,
    Briefcase,
    Globe,
} from 'lucide-react';

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function AdminDashboardPage() {
    const { token } = useAdminAuth();
    const router = useRouter();
    const [stats, setStats] = useState<AdminDashboardStats | null>(null);
    const [orgs, setOrgs] = useState<AdminDashboardOrg[]>([]);
    const [search, setSearch] = useState('');
    const [loading, setLoading] = useState(true);

    const fetchData = useCallback(async () => {
        if (!token) return;
        setLoading(true);
        try {
            const [statsRes, orgsRes] = await Promise.all([
                adminDashboardApi.getStats(token),
                adminDashboardApi.listOrganizations(token, {
                    search: search || undefined,
                    limit: 50,
                }),
            ]);
            if (statsRes.success && statsRes.data) setStats(statsRes.data);
            if (orgsRes.success && orgsRes.data) setOrgs(orgsRes.data);
        } catch {
            // Token might be expired
        }
        setLoading(false);
    }, [token, search]);

    useEffect(() => {
        fetchData();
    }, [fetchData]);

    const statCards = stats
        ? [
              {
                  label: 'Organizations',
                  value: stats.totalOrganizations,
                  icon: Building2,
              },
              { label: 'Users', value: stats.totalUsers, icon: Users },
              {
                  label: 'Documents',
                  value: stats.totalDocuments,
                  icon: FileText,
              },
              {
                  label: 'Projects',
                  value: stats.totalProjects,
                  icon: FolderOpen,
              },
              {
                  label: 'Service Jobs',
                  value: stats.totalServiceJobs,
                  icon: Briefcase,
              },
              {
                  label: 'Crawl Sources',
                  value: stats.totalCrawlSources,
                  icon: Globe,
              },
          ]
        : [];

    return (
        <div className="min-h-screen bg-[var(--paper-bg)]">
            <AdminNav />
            <main className="mx-auto max-w-7xl px-6 py-6">
                {/* Stats */}
                <motion.div
                    className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    {loading
                        ? Array.from({ length: 6 }).map((_, i) => (
                              <Card key={i}>
                                  <CardContent className="p-4">
                                      <Skeleton className="mb-2 h-4 w-20" />
                                      <Skeleton className="h-8 w-16" />
                                  </CardContent>
                              </Card>
                          ))
                        : statCards.map((s) => (
                              <Card key={s.label}>
                                  <CardContent className="p-4">
                                      <div className="flex items-center gap-2 text-[13px] text-[color:var(--ink-muted)]">
                                          <div className="flex h-6 w-6 items-center justify-center rounded bg-[var(--surface-subtle)]">
                                              <s.icon className="h-3.5 w-3.5 text-[color:var(--primary)]" />
                                          </div>
                                          {s.label}
                                      </div>
                                      <p className="mt-1 text-2xl font-semibold tabular-nums text-[color:var(--ink)]">
                                          {s.value.toLocaleString()}
                                      </p>
                                  </CardContent>
                              </Card>
                          ))}
                </motion.div>

                {/* Organizations */}
                <motion.div
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
                >
                    <Card>
                        <CardHeader className="flex flex-row items-center justify-between pb-4">
                            <CardTitle className="font-serif font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                                Organizations
                            </CardTitle>
                            <Input
                                placeholder="Search organizations..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                className="max-w-xs"
                            />
                        </CardHeader>
                        <CardContent>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Name
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Slug
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Status
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Users
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Documents
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Projects
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-[color:var(--ink-muted)]">
                                            Created
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {loading ? (
                                        Array.from({ length: 5 }).map(
                                            (_, i) => (
                                                <TableRow key={i}>
                                                    {Array.from({
                                                        length: 7,
                                                    }).map((_, j) => (
                                                        <TableCell key={j}>
                                                            <Skeleton className="h-4 w-20" />
                                                        </TableCell>
                                                    ))}
                                                </TableRow>
                                            ),
                                        )
                                    ) : orgs.length === 0 ? (
                                        <TableRow>
                                            <TableCell
                                                colSpan={7}
                                                className="text-center text-[color:var(--ink-muted)]"
                                            >
                                                No organizations found
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        orgs.map((org) => (
                                            <TableRow
                                                key={org.id}
                                                className="cursor-pointer hover:bg-[var(--surface-subtle)]"
                                                onClick={() =>
                                                    router.push(
                                                        `/admin/organizations/${org.id}`,
                                                    )
                                                }
                                            >
                                                <TableCell className="text-[14px] font-medium text-[color:var(--ink)]">
                                                    {org.name}
                                                </TableCell>
                                                <TableCell className="text-[13px] text-[color:var(--ink-muted)]">
                                                    {org.slug}
                                                </TableCell>
                                                <TableCell>
                                                    <Badge
                                                        variant={
                                                            org.active
                                                                ? 'default'
                                                                : 'secondary'
                                                        }
                                                    >
                                                        {org.active
                                                            ? 'Active'
                                                            : 'Inactive'}
                                                    </Badge>
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-[13px] text-[color:var(--ink)]">
                                                    {org._count.users}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-[13px] text-[color:var(--ink)]">
                                                    {org._count.documents}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-[13px] text-[color:var(--ink)]">
                                                    {org._count.projects}
                                                </TableCell>
                                                <TableCell className="tabular-nums text-[13px] text-[color:var(--ink-muted)]">
                                                    {new Date(
                                                        org.createdAt,
                                                    ).toLocaleDateString()}
                                                </TableCell>
                                            </TableRow>
                                        ))
                                    )}
                                </TableBody>
                            </Table>
                        </CardContent>
                    </Card>
                </motion.div>
            </main>
        </div>
    );
}
