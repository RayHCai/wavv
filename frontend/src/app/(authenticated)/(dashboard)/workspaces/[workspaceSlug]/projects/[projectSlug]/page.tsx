'use client';

import { useParams, notFound } from 'next/navigation';
import dynamic from 'next/dynamic';
import { useProjectPage } from '@/hooks/useProjectPage';
import { ProjectPageSkeleton } from '@/components/projects/ProjectPageSkeleton';

const ProjectDetailView = dynamic(
    () =>
        import('@/components/projects/ProjectDetailView').then((mod) => ({
            default: mod.ProjectDetailView,
        })),
    { ssr: false },
);

export default function ProjectPage() {
    const params = useParams();
    const projectSlug = params.projectSlug as string;

    const {
        project,
        tasks,
        isLoading,
        fetchData,
        handleTaskAdded,
        handleTaskRemoved,
        handleTasksRemoved,
    } = useProjectPage({ slug: projectSlug, resolveSlug: true });

    if (isLoading) return <ProjectPageSkeleton />;

    if (!project) {
        notFound();
        return null;
    }

    return (
        <ProjectDetailView
            project={project}
            tasks={tasks}
            onRefresh={fetchData}
            onTaskAdded={handleTaskAdded}
            onTaskRemoved={handleTaskRemoved}
            onTasksRemoved={handleTasksRemoved}
        />
    );
}
