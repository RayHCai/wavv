'use client';

import { useState, useEffect } from 'react';
import { useParams, notFound } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import { Loader2 } from 'lucide-react';
import { projectApi, type Project } from '@/lib/api';
import { toast } from 'sonner';
import { resolveProjectId } from '@/lib/projectUtils';
import { ProjectSettingsContent } from '@/components/projects/ProjectSettingsContent';

export default function ProjectSettingsPage() {
    const params = useParams();
    const { getToken } = useAuth();
    const projectSlug = params.projectSlug as string;

    const [project, setProject] = useState<Project | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const fetchProject = async () => {
            try {
                const token = await getToken();
                if (!token) return;

                const resolvedId = await resolveProjectId(token, projectSlug);
                if (!resolvedId) {
                    notFound();
                    return;
                }

                const projectResponse = await projectApi.getProject(
                    token,
                    resolvedId,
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

    return (
        <ProjectSettingsContent
            project={project}
            backUrl={`/projects/${projectSlug}`}
        />
    );
}
