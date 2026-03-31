'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter, notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft, Loader2, Users, UserPlus, Settings2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    projectApi,
    workspaceApi,
    type Project,
    workspaceUrlSegment,
} from '@/lib/api';
import { toast } from 'sonner';
import { useUser as useDbUser } from '@/contexts/UserContext';
import { ProjectMembersTab } from '@/components/projects/ProjectMembersTab';
import { ProjectGuestsTab } from '@/components/projects/ProjectGuestsTab';

type SettingsTab = 'members' | 'guests' | 'general';

const CUID_REGEX = /^c[a-z0-9]{20,}$/;

export default function ProjectSettingsPage() {
    const params = useParams();
    const router = useRouter();
    const { getToken } = useAuth();
    const { user: dbUser } = useDbUser();
    const projectSlug = params.projectSlug as string;
    const workspaceSlug = params.workspaceSlug as string;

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

                let resolvedProjectId = projectSlug;
                if (!CUID_REGEX.test(projectSlug)) {
                    let resolvedWorkspaceId = workspaceSlug;
                    if (!CUID_REGEX.test(workspaceSlug)) {
                        const allWorkspacesRes =
                            await workspaceApi.getWorkspaces(token);
                        const allWorkspaces = allWorkspacesRes.data || [];
                        const matchedWs = allWorkspaces.find(
                            (ws) =>
                                ws.id === workspaceSlug ||
                                ws.slug === workspaceSlug ||
                                (workspaceSlug === 'my-workspace' &&
                                    ws.isPersonal),
                        );
                        if (!matchedWs) {
                            notFound();
                            return;
                        }
                        resolvedWorkspaceId = matchedWs.id;
                    }
                    const projectsRes = await projectApi.getProjectsByWorkspace(
                        token,
                        resolvedWorkspaceId,
                    );
                    const matchedProject = (projectsRes.data || []).find(
                        (p) => p.id === projectSlug || p.slug === projectSlug,
                    );
                    if (!matchedProject) {
                        notFound();
                        return;
                    }
                    resolvedProjectId = matchedProject.id;
                }

                const projectResponse = await projectApi.getProject(
                    token,
                    resolvedProjectId,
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
    }, [projectSlug, workspaceSlug, getToken]);

    if (isLoading) {
        return (
            <div className="flex items-center justify-center h-full bg-dashboard-bg">
                <Loader2 className="h-6 w-6 animate-spin text-dashboard-text-muted" />
            </div>
        );
    }

    if (!project) {
        notFound();
        return null;
    }

    const wsSegment = project.workspace
        ? workspaceUrlSegment(project.workspace, dbUser?.id)
        : workspaceSlug;

    const projectBackUrl = `/workspaces/${wsSegment}/projects/${projectSlug}`;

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
        <div className="h-full overflow-auto bg-dashboard-bg dark:bg-gray-950 relative">
            {/* Top Tab Bar */}
            <header className="sticky top-0 z-10 flex items-center h-[43px] bg-[rgba(245,245,243,0.85)] dark:bg-gray-900/95 backdrop-blur-xl border-b border-dashboard-border dark:border-gray-800/60 px-5">
                <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => router.push(projectBackUrl)}
                    className="h-7 w-7 rounded-lg cursor-pointer mr-3 shrink-0"
                >
                    <ArrowLeft className="h-3.5 w-3.5" />
                </Button>

                <div className="flex items-center gap-3 mr-6 shrink-0">
                    <div className="flex flex-col">
                        <span className="text-[9px] text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wider font-medium leading-none mb-0.5">
                            Project Settings
                        </span>
                        <span className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100 leading-tight">
                            {project.name}
                        </span>
                    </div>
                </div>

                <nav className="relative flex items-stretch gap-1 ml-auto">
                    {tabs.map((tab) => (
                        <button
                            key={tab.key}
                            ref={(el) => {
                                tabRefs.current[tab.key] = el;
                            }}
                            onClick={() => setActiveTab(tab.key)}
                            className={`relative flex items-center gap-2 px-5 py-2 text-[11px] font-medium transition-all duration-300 ease-out cursor-pointer rounded-lg ${
                                activeTab === tab.key
                                    ? 'text-dashboard-text-primary dark:text-gray-50 bg-dashboard-bg/50 dark:bg-gray-800/50'
                                    : 'text-dashboard-text-muted dark:text-gray-400 hover:text-dashboard-text-body dark:hover:text-gray-300 hover:bg-dashboard-bg/30 dark:hover:bg-gray-800/30'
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
                        className="absolute bottom-0 h-[2px] bg-linear-to-r from-accent to-dashboard-text-primary dark:from-gray-100 dark:to-gray-50 rounded-full transition-all duration-500 ease-out shadow-[0_0_12px_rgba(90,127,154,0.35)] dark:shadow-[0_0_12px_rgba(255,255,255,0.25)]"
                        style={{
                            left: `${indicatorStyle.left + indicatorStyle.width * 0.15}px`,
                            width: `${indicatorStyle.width * 0.7}px`,
                        }}
                    />
                </nav>
            </header>

            {/* Tab Content */}
            <div className="w-full px-6 py-6 pb-12 relative z-[1]">
                <div className="max-w-[900px] mx-auto">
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
        <div className="bg-dashboard-surface dark:bg-gray-900 rounded-2xl shadow-[0_1px_3px_rgba(14,17,23,0.04),0_4px_16px_rgba(14,17,23,0.03)] overflow-hidden p-5">
            <h3 className="text-[13px] font-semibold text-dashboard-text-primary dark:text-gray-100 mb-3">
                Project Details
            </h3>
            <div className="space-y-3">
                <div>
                    <div className="text-[10px] text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wide font-medium mb-1">
                        Name
                    </div>
                    <div className="text-[12px] text-dashboard-text-primary dark:text-gray-100">
                        {project.name}
                    </div>
                </div>
                {project.description && (
                    <div>
                        <div className="text-[10px] text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wide font-medium mb-1">
                            Description
                        </div>
                        <div className="text-[12px] text-dashboard-text-primary dark:text-gray-100">
                            {project.description}
                        </div>
                    </div>
                )}
                <div>
                    <div className="text-[10px] text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wide font-medium mb-1">
                        Created
                    </div>
                    <div className="text-[12px] text-dashboard-text-primary dark:text-gray-100">
                        {new Date(project.createdAt).toLocaleDateString()}
                    </div>
                </div>
            </div>
        </div>
    );
}
