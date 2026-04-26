'use client';

import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { EASING } from '@/lib/animation';

export interface UpNextMeeting {
    id: string;
    title: string;
    time: string;
    duration: string;
    minutesUntil: number;
    attendees: string;
    platform: string;
    linkedDocument?: string;
    joinUrl?: string;
    deckUrl?: string;
}

interface UpNextSectionProps {
    meeting?: UpNextMeeting;
}

export function UpNextSection({ meeting }: UpNextSectionProps) {
    if (!meeting) return null;

    return (
        <motion.section
            id="up-next"
            className="border-b border-gray-200 pb-10"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASING, delay: 0.15 }}
        >
            <div className="flex items-center justify-between mb-4">
                <h2 className="text-section text-gray-900">Up next</h2>
            </div>

            <div className="bg-white rounded-lg border border-gray-200 p-4 sm:p-5 overflow-hidden">
                <div className="flex flex-col sm:flex-row gap-4 sm:gap-6">
                    {/* Time block */}
                    <div className="shrink-0 w-auto sm:w-24">
                        <span className="eyebrow text-[#b22424] block mb-1">
                            IN {meeting.minutesUntil} MIN
                        </span>
                        <span className="font-mono text-[32px] sm:text-[40px] font-light leading-none text-gray-900 tracking-tight tabular-nums">
                            {meeting.time}
                        </span>
                        <span className="block text-[13px] text-gray-500 mt-1">
                            {meeting.duration}
                        </span>
                    </div>

                    {/* Details */}
                    <div className="flex-1 min-w-0 sm:pt-1">
                        <h3 className="text-[15px] sm:text-[17px] font-semibold text-gray-900 mb-1 break-words">
                            {meeting.title}
                        </h3>
                        <p className="text-[13px] text-gray-500 mb-4 break-words">
                            {meeting.attendees} &middot; {meeting.platform}
                            {meeting.linkedDocument && (
                                <>
                                    {' '}
                                    &middot; linked to {meeting.linkedDocument}
                                </>
                            )}
                        </p>

                        <div className="flex flex-wrap gap-2">
                            {meeting.joinUrl && (
                                <Button
                                    size="sm"
                                    className="sm:h-8 sm:px-3 sm:text-sm"
                                >
                                    Join Zoom
                                </Button>
                            )}
                            {meeting.deckUrl && (
                                <Button
                                    variant="outline"
                                    size="sm"
                                    className="sm:h-8 sm:px-3 sm:text-sm"
                                >
                                    Open deck
                                </Button>
                            )}
                            <Button
                                variant="outline"
                                size="sm"
                                className="sm:h-8 sm:px-3 sm:text-sm"
                            >
                                Brief me
                            </Button>
                        </div>
                    </div>
                </div>
            </div>
        </motion.section>
    );
}
