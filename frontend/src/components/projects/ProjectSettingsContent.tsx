'use client';

import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { type Project } from '@/lib/api';
import { ProjectMembersTab } from '@/components/projects/ProjectMembersTab';
import { ProjectGuestsTab } from '@/components/projects/ProjectGuestsTab';

interface ProjectSettingsContentProps {
    project: Project;
    backUrl: string;
}

export function ProjectSettingsContent({
    project,
    backUrl,
}: ProjectSettingsContentProps) {
    const router = useRouter();

    return (
        <div className="flex flex-col h-full bg-background">
            {/* Header */}
            <div className="sticky top-0 z-20 bg-background border-b border-gray-200 px-3 sm:px-5 py-2.5 flex items-center shrink-0 gap-2">
                <div className="flex items-center gap-2 min-w-0">
                    <button
                        onClick={() => router.push(backUrl)}
                        className="flex items-center gap-2 text-gray-500 hover:text-gray-900 transition-colors cursor-pointer shrink-0"
                    >
                        <ArrowLeft className="h-3.5 w-3.5" />
                        <span className="text-[10px] font-medium hidden sm:inline">
                            {project.name}
                        </span>
                    </button>
                    <span className="text-gray-200 text-[10px] hidden sm:inline">
                        /
                    </span>
                    <span className="text-[11px] font-semibold text-gray-900 truncate">
                        Manage Members
                    </span>
                </div>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-auto">
                <div className="px-5 py-5 pb-10 max-w-[780px] mx-auto space-y-6">
                    <ProjectMembersTab project={project} />
                    <ProjectGuestsTab project={project} />
                </div>
            </div>
        </div>
    );
}
