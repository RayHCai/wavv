'use client';

import { useRef } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Users, UserPlus, Settings2 } from 'lucide-react';
import { type Project } from '@/lib/api';
import { ProjectMembersTab } from '@/components/projects/ProjectMembersTab';
import { ProjectGuestsTab } from '@/components/projects/ProjectGuestsTab';
import { SectionLabel } from '@/components/ui/section-label';
import { formatShortDate } from '@/lib/dateUtils';

type SettingsSection = 'members' | 'guests' | 'general';

interface ProjectSettingsContentProps {
    project: Project;
    backUrl: string;
}

export function ProjectSettingsContent({
    project,
    backUrl,
}: ProjectSettingsContentProps) {
    const router = useRouter();
    const scrollRef = useRef<HTMLDivElement>(null);
    const sectionRefs = useRef<Record<SettingsSection, HTMLElement | null>>({
        members: null,
        guests: null,
        general: null,
    });

    const sections: {
        key: SettingsSection;
        label: string;
        icon: React.ReactNode;
    }[] = [
        {
            key: 'general',
            label: 'General',
            icon: <Settings2 className="h-3.5 w-3.5" />,
        },
        {
            key: 'members',
            label: 'Members',
            icon: <Users className="h-3.5 w-3.5" />,
        },
        {
            key: 'guests',
            label: 'Guests',
            icon: <UserPlus className="h-3.5 w-3.5" />,
        },
    ];

    const scrollTo = (key: SettingsSection) => {
        const el = sectionRefs.current[key];
        const container = scrollRef.current;
        if (!el || !container) return;
        container.scrollTo({ top: el.offsetTop - 24, behavior: 'smooth' });
    };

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
                        Settings
                    </span>
                </div>
            </div>

            {/* Body */}
            <div ref={scrollRef} className="flex-1 overflow-auto">
                <div className="px-5 py-5 pb-10 max-w-[780px] mx-auto flex gap-8">
                    {/* Main content — all sections stacked */}
                    <div className="flex-1 min-w-0 space-y-6">
                        <section
                            ref={(el) => {
                                sectionRefs.current.general = el;
                            }}
                        >
                            <ProjectGeneralTab project={project} />
                        </section>
                        <section
                            ref={(el) => {
                                sectionRefs.current.members = el;
                            }}
                        >
                            <ProjectMembersTab project={project} />
                        </section>
                        <section
                            ref={(el) => {
                                sectionRefs.current.guests = el;
                            }}
                        >
                            <ProjectGuestsTab project={project} />
                        </section>
                    </div>

                    {/* Sticky scroll nav */}
                    <nav className="w-32 shrink-0">
                        <div className="sticky top-4 space-y-0.5">
                            {sections.map((section) => (
                                <button
                                    key={section.key}
                                    onClick={() => scrollTo(section.key)}
                                    className="w-full flex items-center gap-2 px-2 py-1.5 text-[12px] font-medium rounded-md text-left text-gray-500 hover:bg-gray-50 hover:text-gray-900 transition-colors cursor-pointer"
                                >
                                    <span className="text-gray-400">
                                        {section.icon}
                                    </span>
                                    {section.label}
                                </button>
                            ))}
                        </div>
                    </nav>
                </div>
            </div>
        </div>
    );
}

function ProjectGeneralTab({ project }: { project: Project }) {
    return (
        <div className="bg-card rounded-lg shadow-sm overflow-hidden p-4 border border-gray-200">
            <h3 className="font-semibold tracking-[-0.02em] text-[15px] text-gray-900 mb-2">
                Project Details
            </h3>
            <div className="space-y-2">
                <div>
                    <SectionLabel className="mb-1">Name</SectionLabel>
                    <div className="text-[13px] text-gray-900">
                        {project.name}
                    </div>
                </div>
                {project.description && (
                    <div>
                        <SectionLabel className="mb-1">
                            Description
                        </SectionLabel>
                        <div className="text-[13px] text-gray-900">
                            {project.description}
                        </div>
                    </div>
                )}
                <div>
                    <SectionLabel className="mb-1">Created</SectionLabel>
                    <div className="text-[13px] text-gray-900 tabular-nums">
                        {formatShortDate(project.createdAt)}
                    </div>
                </div>
            </div>
        </div>
    );
}
