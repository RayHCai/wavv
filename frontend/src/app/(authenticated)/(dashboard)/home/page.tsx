'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { useAuth, useUser } from '@clerk/nextjs';
import { dashboardApi, type DashboardTask } from '@/lib/api';
import { DashboardHeader } from '@/components/dashboard/DashboardHeader';
import { NewsCard } from '@/components/dashboard/cards/NewsCard';
import { MyAgendaCard } from '@/components/dashboard/cards/MyAgendaCard';
import { MyTasksDueSoonCard } from '@/components/dashboard/cards/MyTasksDueSoonCard';
import { getCached, setCached } from '@/lib/pageCache';
import { EASING } from '@/lib/animation';

type DashboardData = {
    tasks: DashboardTask[];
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

    return (
        <div className="flex flex-col h-full">
            <DashboardHeader userName={user?.firstName || 'User'} />

            <div className="flex-1 overflow-y-auto p-4">
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 max-w-350 mx-auto">
                    {/* Left column */}
                    <motion.div
                        className="flex flex-col gap-4"
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.45,
                            ease: EASING,
                            delay: 0.27,
                        }}
                    >
                        <NewsCard />
                        <MyTasksDueSoonCard
                            tasks={data.tasks}
                            onTaskClick={handleTaskClick}
                            isLoading={isLoading}
                        />
                    </motion.div>

                    {/* Right column — MyAgenda spans full height */}
                    <motion.div
                        className="flex flex-col"
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{
                            duration: 0.45,
                            ease: EASING,
                            delay: 0.33,
                        }}
                    >
                        <MyAgendaCard className="flex-1" />
                    </motion.div>
                </div>
            </div>
        </div>
    );
}
