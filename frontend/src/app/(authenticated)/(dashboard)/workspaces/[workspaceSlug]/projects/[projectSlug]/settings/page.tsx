'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter, notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { ArrowLeft, Loader2 } from 'lucide-react';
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
            setIndicatorStyle({ left: el.offsetLeft, width: el.offsetWidth });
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

    const tabs: { key: SettingsTab; label: string }[] = [
        { key: 'members', label: 'Members' },
        { key: 'guests', label: 'Guests' },
        { key: 'general', label: 'General' },
    ];

    return (
        <div className="flex flex-col h-full bg-dashboard-bg overflow-hidden">
            {/* Header */}
            <div className="sticky top-0 z-10 border-b border-dashboard-border px-6 py-4 shrink-0 bg-white/95 dark:bg-gray-950/95 backdrop-blur-sm">
                <div className="flex items-center gap-3">
                    <Button
                        variant="ghost"
                        size="icon-sm"
                        onClick={() => router.push(projectBackUrl)}
                        className="h-8 w-8 rounded-lg cursor-pointer"
                    >
                        <ArrowLeft className="h-4 w-4" />
                    </Button>
                    <div>
                        <div className="text-[10px] text-dashboard-text-muted dark:text-gray-400 uppercase tracking-wide font-medium">
                            Project Settings
                        </div>
                        <h1 className="text-[16px] font-semibold text-dashboard-text-primary dark:text-gray-100">
                            {project.name}
                        </h1>
                    </div>
                </div>
            </div>

            {/* Tabs */}
            <div className="border-b border-dashboard-border bg-white dark:bg-gray-950 px-6">
                <div className="relative flex gap-1">
                    {tabs.map((tab) => (
                        <button
                            key={tab.key}
                            ref={(el) => {
                                tabRefs.current[tab.key] = el;
                            }}
                            onClick={() => setActiveTab(tab.key)}
                            className={`px-4 py-3 text-[12px] font-medium transition-colors relative cursor-pointer ${
                                activeTab === tab.key
                                    ? 'text-dashboard-text-primary dark:text-gray-100'
                                    : 'text-dashboard-text-muted dark:text-gray-400 hover:text-dashboard-text-primary'
                            }`}
                        >
                            {tab.label}
                        </button>
                    ))}
                    <div
                        className="absolute bottom-0 h-0.5 bg-dashboard-text-primary dark:bg-gray-100 transition-all duration-200 ease-out rounded-full"
                        style={indicatorStyle}
                    />
                </div>
            </div>

            {/* Content */}
            <div className="flex-1 overflow-auto px-6 py-6">
                <div className="max-w-3xl mx-auto">
                    {activeTab === 'members' && (
                        <ProjectMembersTab project={project} />
                    )}
                    {activeTab === 'guests' && (
                        <ProjectGuestsTab project={project} />
                    )}
                    {activeTab === 'general' && (
                        <ProjectGeneralTab project={project} />
                    )}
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
