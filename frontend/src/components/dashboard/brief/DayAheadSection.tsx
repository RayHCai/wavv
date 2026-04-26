'use client';

import { motion } from 'framer-motion';
import { cn } from '@/lib/utils';
import { EASING } from '@/lib/animation';

export interface AgendaItem {
    id: string;
    time: string;
    title: string;
    attendees?: string;
    endTime?: string;
    duration: string;
    isPast?: boolean;
}

interface DayAheadSectionProps {
    meetings: AgendaItem[];
    totalMeetings: number;
    totalHours: number;
}

export function DayAheadSection({
    meetings,
    totalMeetings,
    totalHours,
}: DayAheadSectionProps) {
    return (
        <motion.section
            id="day-ahead"
            className="border-b border-gray-200 pb-10"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASING, delay: 0.2 }}
        >
            <div className="flex items-baseline justify-between gap-3 mb-4 flex-wrap">
                <h2 className="text-section text-gray-900">The day ahead</h2>
                <span className="text-[13px] text-gray-500 shrink-0">
                    {totalMeetings} meetings &middot; {totalHours} hours
                </span>
            </div>

            <div className="bg-white rounded-lg border border-gray-200 overflow-hidden">
                {meetings.map((meeting, index) => (
                    <div
                        key={meeting.id}
                        className={cn(
                            'flex items-center px-3 sm:px-5 py-3.5',
                            index < meetings.length - 1 &&
                                'border-b border-gray-100',
                            meeting.isPast && 'opacity-50',
                        )}
                    >
                        {/* Time */}
                        <span className="font-mono text-[14px] text-gray-500 w-14 shrink-0 tabular-nums">
                            {meeting.time}
                        </span>

                        {/* Dot */}
                        <span
                            className={cn(
                                'w-1.5 h-1.5 rounded-full mx-3 shrink-0',
                                meeting.isPast ? 'bg-gray-300' : 'bg-gray-400',
                            )}
                        />

                        {/* Title & attendees */}
                        <div className="flex-1 min-w-0">
                            <span className="text-[14px] text-gray-900">
                                {meeting.title}
                            </span>
                            {meeting.attendees && (
                                <span className="text-[13px] text-gray-400 ml-1">
                                    {meeting.attendees}
                                    {meeting.isPast && meeting.endTime && (
                                        <> &middot; ended {meeting.endTime}</>
                                    )}
                                </span>
                            )}
                        </div>

                        {/* Duration */}
                        <span className="text-[13px] text-gray-400 shrink-0 tabular-nums">
                            {meeting.duration}
                        </span>
                    </div>
                ))}
            </div>
        </motion.section>
    );
}
