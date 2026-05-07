'use client';

import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { projectApi, type Project } from '@/lib/api';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Empty } from '@/components/ui/empty';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
    Layers,
    Search,
    Folder,
    Clock,
    ChevronLeft,
    ChevronRight,
} from 'lucide-react';
import { motion } from 'framer-motion';
import { formatShortDate } from '@/lib/dateUtils';
import { EASING } from '@/lib/animation';

type FilterValue = 'all' | 'active' | 'archived';

const PAGE_SIZE = 10;

export default function AllProjectsPage() {
    const router = useRouter();
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [projects, setProjects] = useState<Project[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState('');
    const [debouncedSearch, setDebouncedSearch] = useState('');
    const [filter, setFilter] = useState<FilterValue>('all');
    const [currentPage, setCurrentPage] = useState(1);

    // Debounce search input
    useEffect(() => {
        const timer = setTimeout(() => setDebouncedSearch(search), 300);
        return () => clearTimeout(timer);
    }, [search]);

    // Reset to page 1 when search or filter changes
    useEffect(() => {
        setCurrentPage(1);
    }, [debouncedSearch, filter]);

    const fetchProjects = useCallback(
        async (q: string, archived: FilterValue) => {
            setLoading(true);
            try {
                const token = await getTokenRef.current();
                if (!token) return;

                const archivedParam =
                    archived === 'all'
                        ? 'all'
                        : archived === 'archived'
                          ? 'true'
                          : 'false';

                const res = await projectApi.getAllProjects(token, {
                    search: q || undefined,
                    archived: archivedParam,
                });
                setProjects(res.data || []);
            } catch (err) {
                console.error('Failed to fetch projects', err);
            } finally {
                setLoading(false);
            }
        },
        [],
    );

    useEffect(() => {
        fetchProjects(debouncedSearch, filter);
    }, [debouncedSearch, filter, fetchProjects]);

    const totalPages = Math.max(1, Math.ceil(projects.length / PAGE_SIZE));
    const safePage = Math.min(currentPage, totalPages);

    const paginatedProjects = useMemo(
        () => projects.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE),
        [projects, safePage],
    );

    const handleProjectClick = (project: Project) => {
        router.push(`/projects/${project.slug ?? project.id}`);
    };

    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <motion.div
                className="border-b border-gray-200 px-3 sm:px-4 py-3 shrink-0"
                initial={{ opacity: 0, y: -8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.15 }}
            >
                <div className="flex items-center gap-2 mb-3">
                    <Layers className="h-5 w-5 text-gray-500" />
                    <div>
                        <h1 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900">
                            All Projects
                        </h1>
                        <p className="text-[13px] text-gray-500 mt-0.5">
                            All projects in your organization
                        </p>
                    </div>
                </div>

                <div className="flex items-center gap-1.5 flex-wrap">
                    {/* Search */}
                    <div className="relative w-full sm:w-auto sm:max-w-xs">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-500" />
                        <Input
                            placeholder="Search projects..."
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            className="pl-9 h-7 text-[13px]"
                        />
                    </div>

                    {/* Filter Tabs */}
                    <Tabs
                        value={filter}
                        onValueChange={(v) => setFilter(v as FilterValue)}
                    >
                        <TabsList className="h-7">
                            <TabsTrigger
                                value="all"
                                className="text-[12px] px-2"
                            >
                                All
                            </TabsTrigger>
                            <TabsTrigger
                                value="active"
                                className="text-[12px] px-2"
                            >
                                Active
                            </TabsTrigger>
                            <TabsTrigger
                                value="archived"
                                className="text-[12px] px-2"
                            >
                                Archived
                            </TabsTrigger>
                        </TabsList>
                    </Tabs>
                </div>
            </motion.div>

            {/* Content */}
            <motion.div
                className="flex-1 overflow-auto px-3 sm:px-4 py-3 flex flex-col"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.4, ease: EASING, delay: 0.21 }}
            >
                {loading ? (
                    <div className="space-y-1.5">
                        {[1, 2, 3, 4].map((i) => (
                            <div
                                key={i}
                                className="flex items-center gap-2 p-2 rounded-sm border border-gray-200"
                            >
                                <Skeleton className="h-8 w-8 rounded" />
                                <div className="flex-1 space-y-1.5">
                                    <Skeleton className="h-3.5 w-48" />
                                    <Skeleton className="h-3 w-32" />
                                </div>
                                <Skeleton className="h-5 w-16 rounded-full" />
                            </div>
                        ))}
                    </div>
                ) : projects.length === 0 ? (
                    <Empty
                        icon={<Layers className="h-8 w-8" />}
                        title={
                            debouncedSearch
                                ? 'No projects match your search'
                                : filter === 'archived'
                                  ? 'No archived projects'
                                  : filter === 'active'
                                    ? 'No active projects'
                                    : 'No projects yet'
                        }
                        description={
                            debouncedSearch
                                ? 'Try a different search term'
                                : filter === 'archived'
                                  ? 'When projects are archived they will appear here'
                                  : filter === 'active'
                                    ? 'No active projects found'
                                    : 'Create a project to get started'
                        }
                        className="py-16"
                    />
                ) : (
                    <div className="flex flex-col flex-1">
                        {/* Count */}
                        <p className="text-[12px] text-gray-500 mb-2 tabular-nums">
                            {projects.length} project
                            {projects.length !== 1 ? 's' : ''}
                            {debouncedSearch
                                ? ` matching "${debouncedSearch}"`
                                : ''}
                        </p>

                        {/* Project list */}
                        <div className="space-y-1.5 flex-1">
                            {paginatedProjects.map((project, index) => (
                                <motion.button
                                    key={project.id}
                                    onClick={() => handleProjectClick(project)}
                                    className="w-full flex items-center gap-2 p-2 rounded-sm border border-gray-200 hover:bg-gray-50 transition-colors text-left group cursor-pointer"
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{
                                        duration: 0.35,
                                        ease: EASING,
                                        delay: 0.05 + index * 0.04,
                                    }}
                                >
                                    <div className="flex-shrink-0 h-7 w-7 rounded-sm bg-gray-50 flex items-center justify-center">
                                        <Folder className="h-4 w-4 text-gray-500" />
                                    </div>
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-1.5">
                                            <span className="text-[14px] font-medium text-gray-900 truncate">
                                                {project.name}
                                            </span>
                                            {project.isArchived && (
                                                <Badge
                                                    variant="secondary"
                                                    className="text-[10px] px-1.5 py-0 h-4 shrink-0 bg-amber-100 text-amber-700 border-amber-200"
                                                >
                                                    Archived
                                                </Badge>
                                            )}
                                        </div>
                                        <div className="flex items-center gap-2 mt-0.5">
                                            <span className="flex items-center gap-1 text-[12px] text-gray-500 shrink-0">
                                                <Clock className="h-3 w-3" />
                                                <span className="tabular-nums">
                                                    {project.isArchived
                                                        ? `Archived ${formatShortDate(project.updatedAt)}`
                                                        : `Created ${formatShortDate(project.createdAt)}`}
                                                </span>
                                            </span>
                                        </div>
                                    </div>
                                </motion.button>
                            ))}
                        </div>

                        {/* Pagination */}
                        {totalPages > 1 && (
                            <div className="flex items-center justify-between mt-4 pt-3 border-t border-gray-100 shrink-0">
                                <span className="text-[12px] text-gray-500 tabular-nums">
                                    Page {safePage} of {totalPages}
                                </span>
                                <div className="flex items-center gap-1">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 w-7 p-0"
                                        disabled={safePage <= 1}
                                        onClick={() =>
                                            setCurrentPage((p) =>
                                                Math.max(1, p - 1),
                                            )
                                        }
                                        aria-label="Previous page"
                                    >
                                        <ChevronLeft className="h-3.5 w-3.5" />
                                    </Button>

                                    {/* Page number pills */}
                                    {Array.from(
                                        { length: totalPages },
                                        (_, i) => i + 1,
                                    )
                                        .filter(
                                            (p) =>
                                                p === 1 ||
                                                p === totalPages ||
                                                Math.abs(p - safePage) <= 1,
                                        )
                                        .reduce<(number | '...')[]>(
                                            (acc, p, i, arr) => {
                                                if (
                                                    i > 0 &&
                                                    (arr[i - 1] as number) <
                                                        p - 1
                                                ) {
                                                    acc.push('...');
                                                }
                                                acc.push(p);
                                                return acc;
                                            },
                                            [],
                                        )
                                        .map((p, i) =>
                                            p === '...' ? (
                                                <span
                                                    key={`ellipsis-${i}`}
                                                    className="text-[12px] text-gray-400 px-1"
                                                >
                                                    …
                                                </span>
                                            ) : (
                                                <Button
                                                    key={p}
                                                    variant={
                                                        safePage === p
                                                            ? 'default'
                                                            : 'outline'
                                                    }
                                                    size="sm"
                                                    className="h-7 w-7 p-0 text-[12px]"
                                                    onClick={() =>
                                                        setCurrentPage(p)
                                                    }
                                                >
                                                    {p}
                                                </Button>
                                            ),
                                        )}

                                    <Button
                                        variant="outline"
                                        size="sm"
                                        className="h-7 w-7 p-0"
                                        disabled={safePage >= totalPages}
                                        onClick={() =>
                                            setCurrentPage((p) =>
                                                Math.min(totalPages, p + 1),
                                            )
                                        }
                                        aria-label="Next page"
                                    >
                                        <ChevronRight className="h-3.5 w-3.5" />
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
            </motion.div>
        </div>
    );
}
