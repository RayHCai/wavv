'use client';

import { motion } from 'framer-motion';
import { EASING } from '@/lib/animation';

interface BriefHeaderProps {
    userName: string;
}

function getGreeting(): string {
    const hour = new Date().getHours();
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
}

function getFormattedDate(): string {
    const date = new Date();
    return date
        .toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'long',
            day: 'numeric',
        })
        .toUpperCase();
}

export function BriefHeader({ userName }: BriefHeaderProps) {
    const greeting = getGreeting();
    const formattedDate = getFormattedDate();

    return (
        <motion.header
            className="mb-8"
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: EASING }}
        >
            <span className="eyebrow text-gray-500 mb-3 block">
                THE BRIEF &middot; {formattedDate}
            </span>

            <h1 className="font-serif text-[32px] sm:text-[38px] md:text-[42px] font-normal tracking-[-0.02em] leading-[1.1] text-gray-900 break-words">
                {greeting}, {userName}.
            </h1>
        </motion.header>
    );
}
