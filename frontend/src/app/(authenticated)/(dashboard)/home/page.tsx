'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import {
    dashboardApi,
    type DashboardTask,
    type PaginationMeta,
} from '@/lib/api';
import { getCached, setCached } from '@/lib/pageCache';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import {
    BriefHeader,
    OnThisPageNav,
    UpNextSection,
    DayAheadSection,
    YourTasksSection,
    WorthKnowingSection,
    type UpNextMeeting,
    type AgendaItem,
    type NewsItem,
} from '@/components/dashboard/brief';

const TASKS_PER_PAGE = 5;

type TaskPageData = {
    tasks: DashboardTask[];
    meta: Pick<PaginationMeta, 'total' | 'page' | 'totalPages'>;
};

const CACHE_KEY = 'dashboard';

// ── Mock data (to be replaced with real calendar/news APIs) ──────────────────

const MOCK_NEXT_MEETING: UpNextMeeting = {
    id: '1',
    title: 'Drive Capital \u00B7 pre-seed conversation',
    time: '6:00',
    duration: '30 minutes',
    minutesUntil: 18,
    attendees: 'with Andy Jenks',
    platform: 'Zoom',
    linkedDocument: 'Wavv pitch deck v3',
    joinUrl: '#',
    deckUrl: '#',
};

const MOCK_AGENDA: AgendaItem[] = [
    {
        id: '1',
        time: '10:00',
        title: 'Team standup',
        attendees: 'Krish, Frank',
        endTime: '10:30',
        duration: '30m',
        isPast: true,
    },
];

const MOCK_NEWS: NewsItem[] = [
    {
        id: '1',
        source: 'IRS Newsroom',
        timeAgo: '2 hours ago',
        title: 'Notice 2026-18 issued on \u00A7174 capitalization transition rules',
        summary:
            "Three of your entities are subject to the new transition timing. Wavv has prepared a run-ready analysis you can review before tomorrow's filings.",
        affectsYou: true,
        url: 'https://www.irs.gov/newsroom',
    },
    {
        id: '2',
        source: 'CT DRS',
        timeAgo: '5h ago',
        title: 'Connecticut updates P.L. 86-272 guidance for digital services',
        url: '#',
    },
    {
        id: '3',
        source: 'Journal of Accountancy',
        timeAgo: 'yesterday',
        title: 'Big Four firms deepen agentic AI investments across advisory practices',
        url: 'https://www.journalofaccountancy.com/news.html',
    },
];

export default function HomePage() {
    const router = useRouter();
    const { getToken } = useAuth();
    const { user } = useUser();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [tasks, setTasks] = useState<DashboardTask[]>(
        () => getCached<TaskPageData>(`${CACHE_KEY}-tasks-1`)?.tasks ?? [],
    );
    const [taskMeta, setTaskMeta] = useState<TaskPageData['meta']>(
        () =>
            getCached<TaskPageData>(`${CACHE_KEY}-tasks-1`)?.meta ?? {
                total: 0,
                page: 1,
                totalPages: 0,
            },
    );
    const [isLoading, setIsLoading] = useState(true);
    const pageCache = useRef<Map<number, TaskPageData>>(new Map());

    const applyPage = useCallback((data: TaskPageData) => {
        setTasks(data.tasks);
        setTaskMeta(data.meta);
        setCached(`${CACHE_KEY}-tasks-${data.meta.page}`, data);
    }, []);

    const fetchAndCache = useCallback(
        async (page: number): Promise<TaskPageData | null> => {
            const token = await getTokenRef.current();
            if (!token) return null;
            try {
                const response = await dashboardApi.getMyTasks(
                    token,
                    page,
                    TASKS_PER_PAGE,
                );
                const data: TaskPageData = {
                    tasks: response.data || [],
                    meta: {
                        total: response.meta?.total ?? 0,
                        page: response.meta?.page ?? page,
                        totalPages: response.meta?.totalPages ?? 0,
                    },
                };
                pageCache.current.set(page, data);
                return data;
            } catch (error) {
                console.error('Error fetching tasks page:', error);
                return null;
            }
        },
        [],
    );

    const prefetchAdjacent = useCallback(
        (currentPage: number, totalPages: number) => {
            if (
                currentPage < totalPages &&
                !pageCache.current.has(currentPage + 1)
            ) {
                fetchAndCache(currentPage + 1);
            }
            if (currentPage > 1 && !pageCache.current.has(currentPage - 1)) {
                fetchAndCache(currentPage - 1);
            }
        },
        [fetchAndCache],
    );

    // Initial load
    useEffect(() => {
        const init = async () => {
            try {
                const result = await fetchAndCache(1);
                if (result) {
                    applyPage(result);
                    prefetchAdjacent(1, result.meta.totalPages);
                }
            } finally {
                setIsLoading(false);
            }
        };
        init();
    }, [fetchAndCache, applyPage, prefetchAdjacent]);

    const handleTaskPageChange = useCallback(
        (newPage: number) => {
            // Apply from cache instantly if available — no loading state
            const cached = pageCache.current.get(newPage);
            if (cached) {
                applyPage(cached);
                prefetchAdjacent(newPage, cached.meta.totalPages);
                return;
            }

            // Cache miss — fetch with loading indicator
            setIsLoading(true);
            fetchAndCache(newPage).then((result) => {
                if (result) {
                    applyPage(result);
                    prefetchAdjacent(newPage, result.meta.totalPages);
                }
                setIsLoading(false);
            });
        },
        [applyPage, fetchAndCache, prefetchAdjacent],
    );

    const handleTaskClick = (task: DashboardTask) => {
        router.push(
            `/projects/${task.project.slug ?? task.project.id}?task=${task.slug ?? task.id}`,
        );
    };

    const userName = user?.firstName || 'User';
    const meetingCount = MOCK_AGENDA.length + 1;

    return (
        <div className="flex flex-col h-full">
            <DashboardHeader />

            <div className="flex-1 overflow-y-auto">
                <div className="flex max-w-[960px] mx-auto px-4 sm:px-6 md:px-8 pt-6 sm:pt-8 md:pt-10 pb-12 md:pb-16 gap-8 lg:gap-16">
                    {/* Main editorial column */}
                    <div className="flex-1 min-w-0 max-w-[680px]">
                        <BriefHeader userName={userName} />

                        <div className="space-y-8 md:space-y-10 mt-8 md:mt-10">
                            <UpNextSection meeting={MOCK_NEXT_MEETING} />

                            <YourTasksSection
                                tasks={tasks}
                                onTaskClick={handleTaskClick}
                                isLoading={isLoading}
                                page={taskMeta.page}
                                totalPages={taskMeta.totalPages}
                                total={taskMeta.total}
                                onPageChange={handleTaskPageChange}
                            />

                            <DayAheadSection
                                meetings={MOCK_AGENDA}
                                totalMeetings={meetingCount}
                                totalHours={3.5}
                            />

                            <WorthKnowingSection
                                items={MOCK_NEWS}
                                totalUpdates={3}
                                affectsYouCount={1}
                            />
                        </div>
                    </div>

                    {/* Sticky right nav */}
                    <div className="w-[140px] lg:w-[160px] shrink-0 hidden lg:block">
                        <div className="sticky top-10">
                            <OnThisPageNav />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
