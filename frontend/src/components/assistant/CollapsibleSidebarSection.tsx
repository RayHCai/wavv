'use client';

import React, { useState } from 'react';
import {
    SidebarGroup,
    SidebarGroupContent,
    SidebarGroupLabel,
} from '@/components/ui/sidebar';
import { ChevronRight } from 'lucide-react';

/** Shared animated collapse wrapper — CSS grid-rows transition. */
export function CollapsibleContent({
    isExpanded,
    children,
}: {
    isExpanded: boolean;
    children: React.ReactNode;
}) {
    return (
        <div
            className="grid transition-[grid-template-rows] duration-200 ease-in-out"
            style={{ gridTemplateRows: isExpanded ? '1fr' : '0fr' }}
        >
            <div className="overflow-hidden">{children}</div>
        </div>
    );
}

interface CollapsibleSidebarSectionProps {
    label: string;
    onLabelClick?: () => void;
    labelTitle?: string;
    defaultExpanded?: boolean;
    /** Buttons rendered to the right of the label (e.g. a "+" action) */
    actions?: React.ReactNode;
    className?: string;
    children: React.ReactNode;
}

/**
 * A sidebar section with a collapsible body, matching the Conversations section
 * animation pattern (CSS grid rows transition).
 */
export function CollapsibleSidebarSection({
    label,
    onLabelClick,
    labelTitle,
    defaultExpanded = true,
    actions,
    className,
    children,
}: CollapsibleSidebarSectionProps) {
    const [isExpanded, setIsExpanded] = useState(defaultExpanded);

    return (
        <SidebarGroup className={className}>
            <SidebarGroupLabel>
                <div className="flex items-center justify-between w-full">
                    <div className="flex items-center gap-1">
                        <button
                            onClick={() => setIsExpanded((v) => !v)}
                            title={isExpanded ? 'Collapse' : 'Expand'}
                            className="h-4 w-4 flex items-center justify-center rounded-sm hover:bg-black/[0.035] text-[#9C9C95] hover:text-[#5A5A56] transition-colors"
                        >
                            <ChevronRight
                                className={`h-3 w-3 transition-transform duration-200 ${isExpanded ? 'rotate-90' : ''}`}
                            />
                        </button>
                        {onLabelClick ? (
                            <button
                                onClick={onLabelClick}
                                className="hover:text-[#5A5A56] transition-colors text-[inherit] uppercase tracking-[inherit] font-[inherit]"
                                title={labelTitle}
                            >
                                {label}
                            </button>
                        ) : (
                            <span>{label}</span>
                        )}
                    </div>
                    {actions && (
                        <div className="flex items-center gap-0.5">
                            {actions}
                        </div>
                    )}
                </div>
            </SidebarGroupLabel>

            <CollapsibleContent isExpanded={isExpanded}>
                <SidebarGroupContent>{children}</SidebarGroupContent>
            </CollapsibleContent>
        </SidebarGroup>
    );
}
