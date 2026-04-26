'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import { dashboardApi, type DashboardTask } from '@/lib/api';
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

type DashboardData = {
    tasks: DashboardTask[];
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

    const [data, setData] = useState<DashboardData>(
        () =>
            getCached<DashboardData>(CACHE_KEY) ?? {
                tasks: [],
            },
    );
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const fetchAll = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;

                const tasks = await dashboardApi.getMyTasks(token);

                const newData: DashboardData = {
                    tasks: tasks.data || [],
                };
                setCached(CACHE_KEY, newData);
                setData(newData);
            } catch (error) {
                console.error('Dashboard error:', error);
            } finally {
                setIsLoading(false);
            }
        };
        fetchAll();
    }, []);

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
                                tasks={data.tasks}
                                onTaskClick={handleTaskClick}
                                isLoading={isLoading}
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
