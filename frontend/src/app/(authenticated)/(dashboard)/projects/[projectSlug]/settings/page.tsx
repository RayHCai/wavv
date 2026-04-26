'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter, notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft, Loader2, Users, UserPlus, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { projectApi, type Project } from '@/lib/api';
import { toast } from 'sonner';
import { ProjectMembersTab } from '@/components/projects/ProjectMembersTab';
import { ProjectGuestsTab } from '@/components/projects/ProjectGuestsTab';

type SettingsTab = 'members' | 'guests' | 'general';

export default function ProjectSettingsPage() {
    const params = useParams();
    const router = useRouter();
    const { getToken } = useAuth();
    const projectSlug = params.projectSlug as string;

    const [project, setProject] = useState<Project | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [activeTab, setActiveTab] = useState<SettingsTab>('members');
    const [indicatorStyle, setIndicatorStyle] = useState({ left: 0, width: 0 });
    const tabRefs = useRef<{ [key: string]: HTMLButtonElement | null }>({});

    // Update indicator position
    useEffect(() => {
        const el = tabRefs.current[activeTab];
        if (el) {
            setIndicatorStyle({
                left: el.offsetLeft,
                width: el.offsetWidth,
            });
        }
    }, [activeTab]);

    useEffect(() => {
        const fetchProject = async () => {
            try {
                const token = await getToken();
                if (!token) return;

                const projectResponse = await projectApi.getProject(
                    token,
                    projectSlug,
                );
                if (!projectResponse.data) {
                    notFound();
                    return;
                }
                setProject(projectResponse.data);
            } catch (error) {
                console.error('Failed to fetch project:', error);
                toast.error('Failed to load project');
            } finally {
                setIsLoading(false);
            }
        };

        fetchProject();
    }, [projectSlug, getToken]);

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-full bg-background">
                <Loader2 className="h-6 w-6 animate-spin text-gray-500" />
            </div>
        );
    }

    if (!project) {
        notFound();
        return null;
    }

    const projectBackUrl = `/projects/${projectSlug}`;

    const tabs: { key: SettingsTab; label: string; icon: React.ReactNode }[] = [
        {
            key: 'members',
            label: 'Members',
            icon: <Users className="h-3 w-3" />,
        },
        {
            key: 'guests',
            label: 'Guests',
            icon: <UserPlus className="h-3 w-3" />,
        },
        {
            key: 'general',
            label: 'General',
            icon: <Settings2 className="h-3 w-3" />,
        },
    ];

    return (
        <div className="h-full overflow-auto bg-background relative">
            {/* Top Tab Bar */}
            <header className="sticky top-0 z-20 flex flex-col sm:flex-row sm:items-center min-h-[32px] bg-background/90 backdrop-blur-xl border-b border-gray-200 px-3 sm:px-4">
                <div className="flex items-center py-1.5 sm:py-0 shrink-0">
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => router.push(projectBackUrl)}
                        className="h-6 w-6 rounded-md cursor-pointer mr-2 shrink-0"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                    </Button>

                    <div className="flex items-center gap-2 mr-4 min-w-0">
                        <div className="flex flex-col min-w-0">
                            <span className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 leading-none mb-0.5">
                                Project Settings
                            </span>
                            <span className="text-[13px] font-semibold text-gray-900 leading-tight truncate">
                                {project.name}
                            </span>
                        </div>
                    </div>
                </div>

                <nav className="relative flex items-stretch gap-1 sm:ml-auto overflow-x-auto scrollbar-none">
                    {tabs.map((tab) => (
                        <button
                            key={tab.key}
                            ref={(el) => {
                                tabRefs.current[tab.key] = el;
                            }}
                            onClick={() => setActiveTab(tab.key)}
                            className={`relative flex items-center gap-1.5 px-3 sm:px-4 py-1.5 text-[11px] font-medium transition-all duration-300 ease-out cursor-pointer rounded-md whitespace-nowrap ${
                                activeTab === tab.key
                                    ? 'text-gray-900 bg-gray-50/50'
                                    : 'text-gray-500 hover:text-gray-800 hover:bg-gray-50/30'
                            }`}
                        >
                            <span
                                className={`flex items-center transition-all duration-300 ${activeTab === tab.key ? 'opacity-100 scale-100' : 'opacity-60 scale-95'}`}
                            >
                                {tab.icon}
                            </span>
                            <span className="relative">{tab.label}</span>
                        </button>
                    ))}
                    {/* Sliding active indicator */}
                    <div
                        className="absolute bottom-0 h-[2px] bg-gradient-to-r from-[var(--primary)] to-[var(--accent-teal)] rounded-full transition-all duration-500 ease-out"
                        style={{
                            left: `${indicatorStyle.left + indicatorStyle.width * 0.15}px`,
                            width: `${indicatorStyle.width * 0.7}px`,
                        }}
                    />
                </nav>
            </header>

            {/* Tab Content */}
            <div className="w-full px-3 sm:px-4 py-4 pb-10 relative z-[1]">
                <div className="max-w-[675px] mx-auto">
                    <div className="grid [&>div]:col-start-1 [&>div]:row-start-1">
                        <div
                            className={`transition-opacity duration-200 ease-out ${activeTab === 'members' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                        >
                            <ProjectMembersTab project={project} />
                        </div>
                        <div
                            className={`transition-opacity duration-200 ease-out ${activeTab === 'guests' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                        >
                            <ProjectGuestsTab project={project} />
                        </div>
                        <div
                            className={`transition-opacity duration-200 ease-out ${activeTab === 'general' ? 'opacity-100 z-[1]' : 'opacity-0 pointer-events-none'}`}
                        >
                            <ProjectGeneralTab project={project} />
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}

function ProjectGeneralTab({ project }: { project: Project }) {
    return (
        <div className="bg-card rounded-xl shadow-sm overflow-hidden p-4 border border-gray-200">
            <h3 className="font-semibold tracking-[-0.02em] text-[15px] text-gray-900 mb-2">
                Project Details
            </h3>
            <div className="space-y-2">
                <div>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 mb-1">
                        Name
                    </div>
                    <div className="text-[13px] text-gray-900">
                        {project.name}
                    </div>
                </div>
                {project.description && (
                    <div>
                        <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 mb-1">
                            Description
                        </div>
                        <div className="text-[13px] text-gray-900">
                            {project.description}
                        </div>
                    </div>
                )}
                <div>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500 mb-1">
                        Created
                    </div>
                    <div className="text-[13px] text-gray-900 tabular-nums">
                        {new Date(project.createdAt).toLocaleDateString()}
                    </div>
                </div>
            </div>
        </div>
    );
}
