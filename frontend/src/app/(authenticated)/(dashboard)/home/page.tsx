'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useAuth, useUser } from '@clerk/nextjs';
import { dashboardApi, type RecentItem, type DashboardTask } from '@/lib/api';
import { DashboardHeader } from '@/components/dashboard/pure-steel/DashboardHeader';
import { NewsCard } from '@/components/dashboard/cards/NewsCard';
import { MyAgendaCard } from '@/components/dashboard/cards/MyAgendaCard';
import { MyTasksDueSoonCard } from '@/components/dashboard/cards/MyTasksDueSoonCard';
import { getCached, setCached } from '@/lib/pageCache';

type DashboardData = {
    recents: RecentItem[];
    tasks: DashboardTask[];
    calendar: DashboardTask[];
};

const CACHE_KEY = 'dashboard';

export default function HomePage() {
    const router = useRouter();
    const { getToken } = useAuth();
    const { user } = useUser();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const [data, setData] = useState<DashboardData>(
        () =>
            getCached<DashboardData>(CACHE_KEY) ?? {
                recents: [],
                tasks: [],
                calendar: [],
            },
    );
    const [_isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const fetchAll = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;

                const [recent, tasks, calendar] = await Promise.all([
                    dashboardApi.getRecentItems(token, 10),
                    dashboardApi.getMyTasks(token),
                    dashboardApi.getCalendarTasks(token),
                ]);

                const newData: DashboardData = {
                    recents: recent.data || [],
                    tasks: tasks.data || [],
                    calendar: calendar.data || [],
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
            `/workspaces/${task.project.workspace.isPersonal ? 'my-workspace' : (task.project.workspace.slug ?? task.project.workspace.id)}/projects/${task.project.slug ?? task.project.id}?task=${task.slug ?? task.id}`,
        );
    };

    const _handleRecentClick = (item: RecentItem) => {
        if (item.type === 'task' && item.workspaceId && item.parentId) {
            router.push(
                `/workspaces/${item.workspaceId}/projects/${item.parentId}?task=${item.id}`,
            );
        } else if (item.type === 'project' && item.workspaceId) {
            router.push(`/workspaces/${item.workspaceId}/projects/${item.id}`);
        } else if (item.type === 'workspace') {
            router.push(`/workspaces/${item.id}`);
        }
    };

    return (
        <div className="flex flex-col h-full">
            <DashboardHeader userName={user?.firstName || 'User'} />

            <div className="flex-1 overflow-y-auto p-6">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 max-w-350 mx-auto">
                    {/* Left column */}
                    <div className="flex flex-col gap-6">
                        <NewsCard />
                        <MyTasksDueSoonCard
                            tasks={data.tasks}
                            onTaskClick={handleTaskClick}
                        />
                    </div>

                    {/* Right column — MyAgenda spans full height */}
                    <div className="flex flex-col">
                        <MyAgendaCard
                            calendarTasks={data.calendar}
                            onTaskClick={handleTaskClick}
                            className="flex-1"
                        />
                    </div>
                </div>
            </div>
        </div>
    );
}
