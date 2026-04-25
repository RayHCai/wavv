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
    const { token, logout } = useAdminAuth();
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
        } catch (err) {
            if (err instanceof Error && err.message.includes('401')) {
                logout();
            }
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
        <div className="min-h-screen bg-background">
            <AdminNav />
            <main className="mx-auto max-w-6xl px-4 py-4">
                {/* Stats */}
                <motion.div
                    className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
                >
                    {loading
                        ? Array.from({ length: 6 }).map((_, i) => (
                              <Card key={i}>
                                  <CardContent className="p-3">
                                      <Skeleton className="mb-1.5 h-4 w-20" />
                                      <Skeleton className="h-8 w-16" />
                                  </CardContent>
                              </Card>
                          ))
                        : statCards.map((s) => (
                              <Card key={s.label}>
                                  <CardContent className="p-3">
                                      <div className="flex items-center gap-1.5 text-[13px] text-gray-500">
                                          <div className="flex h-5 w-5 items-center justify-center rounded-sm bg-gray-50">
                                              <s.icon className="h-3.5 w-3.5 text-primary" />
                                          </div>
                                          {s.label}
                                      </div>
                                      <p className="mt-0.5 text-xl font-semibold tabular-nums text-gray-900">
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
                        <CardHeader className="flex flex-row items-center justify-between pb-3">
                            <CardTitle className="font-semibold tracking-[-0.02em] text-gray-900">
                                Organizations
                            </CardTitle>
                            <Input
                                placeholder="Search organizations..."
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                className="max-w-[14rem]"
                            />
                        </CardHeader>
                        <CardContent>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Name
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Slug
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Status
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Users
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Documents
                                        </TableHead>
                                        <TableHead className="text-right text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                                            Projects
                                        </TableHead>
                                        <TableHead className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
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
                                                className="text-center text-gray-500"
                                            >
                                                No organizations found
                                            </TableCell>
                                        </TableRow>
                                    ) : (
                                        orgs.map((org) => (
                                            <TableRow
                                                key={org.id}
                                                className="cursor-pointer hover:bg-gray-50"
                                                onClick={() =>
                                                    router.push(
                                                        `/admin/organizations/${org.id}`,
                                                    )
                                                }
                                            >
                                                <TableCell className="text-[14px] font-medium text-gray-900">
                                                    {org.name}
                                                </TableCell>
                                                <TableCell className="text-[13px] text-gray-500">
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
                                                <TableCell className="text-right tabular-nums text-[13px] text-gray-900">
                                                    {org._count.users}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-[13px] text-gray-900">
                                                    {org._count.documents}
                                                </TableCell>
                                                <TableCell className="text-right tabular-nums text-[13px] text-gray-900">
                                                    {org._count.projects}
                                                </TableCell>
                                                <TableCell className="tabular-nums text-[13px] text-gray-500">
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
