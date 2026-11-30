'use client';

import { useRef, useState, useEffect } from 'react';
import Link from 'next/link';
import { motion, useInView } from 'framer-motion';
import {
    ArrowRight,
    Home,
    MessageSquare,
    Folder,
    Settings,
    Plus,
    Filter,
    ChevronLeft,
    CheckCircle2,
    Circle,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RetroWaterAnimation } from './RetroWaterAnimation';
import { EASING } from '@/lib/animation';

const HERO_PART1 = 'Tax Intelligence,';
const HERO_COMPLETIONS = [
    'Unleashed.',
    'Amplified.',
    'At Scale.',
    'Redefined.',
];
const TYPE_MS = 42;
const BACKSPACE_MS = 26;
const HOLD_MS = 2200;

export function HeroSection() {
    const [p1Chars, setP1Chars] = useState(0);
    const [phase, setPhase] = useState<
        'part1' | 'typing' | 'holding' | 'erasing'
    >('part1');
    const [ci, setCi] = useState(0);
    const [cc, setCc] = useState(0);

    // Type PART1 character by character with an initial delay
    useEffect(() => {
        if (phase !== 'part1') return;
        if (p1Chars < HERO_PART1.length) {
            const delay = p1Chars === 0 ? 350 : TYPE_MS;
            const t = setTimeout(() => setP1Chars((n) => n + 1), delay);
            return () => clearTimeout(t);
        }
        const t = setTimeout(() => setPhase('typing'), 300);
        return () => clearTimeout(t);
    }, [phase, p1Chars]);

    // Type the current completion
    useEffect(() => {
        if (phase !== 'typing') return;
        const target = HERO_COMPLETIONS[ci].length;
        if (cc < target) {
            const t = setTimeout(() => setCc((n) => n + 1), TYPE_MS);
            return () => clearTimeout(t);
        }
        const t = setTimeout(() => setPhase('holding'), 50);
        return () => clearTimeout(t);
    }, [phase, ci, cc]);

    // Hold, then begin erasing
    useEffect(() => {
        if (phase !== 'holding') return;
        const t = setTimeout(() => setPhase('erasing'), HOLD_MS);
        return () => clearTimeout(t);
    }, [phase]);

    // Erase the completion one character at a time, then advance to next
    useEffect(() => {
        if (phase !== 'erasing') return;
        if (cc > 0) {
            const t = setTimeout(() => setCc((n) => n - 1), BACKSPACE_MS);
            return () => clearTimeout(t);
        }
        setCi((n) => (n + 1) % HERO_COMPLETIONS.length);
        setPhase('typing');
    }, [phase, cc]);

    const text1 = HERO_PART1.slice(0, p1Chars);
    const text2 = HERO_COMPLETIONS[ci].slice(0, cc);
    const showPart2 = p1Chars >= HERO_PART1.length;

    return (
        <section className="relative overflow-hidden">
            {/* Animated water background */}
            <div className="absolute inset-0 z-0 pointer-events-none">
                <RetroWaterAnimation intensity="medium" />
            </div>

            {/* Two-column hero layout — content left, background right */}
            <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[70%_32%] relative z-10">
                {/* Left column — hero content */}
                <div className="flex items-center justify-center px-5 lg:pl-12 xl:pl-16 lg:pr-4 py-16 lg:py-0">
                    <div
                        className="w-full backdrop-blur-md rounded-lg py-8 px-6 lg:py-11 lg:px-8 xl:px-10 border border-gray-200/60"
                        style={{
                            backgroundColor: 'rgba(250, 249, 246, 0.92)',
                            boxShadow: '0 8px 24px rgba(0,0,0,0.10)',
                        }}
                    >
                        {/* Main Headline with rotating typewriter */}
                        <motion.h1
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{
                                duration: 0.65,
                                delay: 0.05,
                                ease: EASING,
                            }}
                            className="tracking-tight font-bold text-2xl md:text-4xl xl:text-5xl mb-4 leading-[1.35] text-gray-900 text-center lg:text-left"
                        >
                            {text1}
                            {!showPart2 && (
                                <motion.span
                                    animate={{ opacity: [1, 1, 0, 0] }}
                                    transition={{
                                        duration: 1,
                                        repeat: Infinity,
                                        times: [0, 0.5, 0.5, 1],
                                        ease: 'linear',
                                    }}
                                    className="inline-block w-[2px] h-[0.85em] bg-primary ml-[1px] align-middle"
                                />
                            )}
                            {showPart2 && (
                                <span className="italic font-normal text-gray-500">
                                    {' '}
                                    {text2}
                                    <motion.span
                                        animate={{ opacity: [1, 1, 0, 0] }}
                                        transition={{
                                            duration: 1,
                                            repeat: Infinity,
                                            times: [0, 0.5, 0.5, 1],
                                            ease: 'linear',
                                        }}
                                        className="inline-block w-[2px] h-[0.85em] bg-primary ml-[1px] align-middle"
                                    />
                                </span>
                            )}
                        </motion.h1>

                        {/* Subheadline */}
                        <motion.p
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{
                                duration: 0.65,
                                delay: 0.1,
                                ease: EASING,
                            }}
                            className="text-[15px] leading-body mb-6 text-gray-500 text-center lg:text-left"
                        >
                            The unified AI workspace where tax professionals
                            find answers, automate reviews, and reclaim time.
                        </motion.p>

                        {/* CTA */}
                        <motion.div
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={{
                                duration: 0.65,
                                delay: 0.15,
                                ease: EASING,
                            }}
                            className="flex flex-col sm:flex-row items-center lg:items-start gap-3"
                        >
                            <Link href="/contact">
                                <Button
                                    size="lg"
                                    className="h-8 px-4 text-xs font-medium rounded-md"
                                >
                                    Request Access
                                    <ArrowRight className="w-4 h-4 ml-2" />
                                </Button>
                            </Link>
                        </motion.div>
                    </div>
                </div>

                {/* Right column — empty, showcases the animated background */}
                <div className="hidden lg:block" />
            </div>

            {/* Dashboard Preview — flows below the fold */}
            <div className="relative z-10 max-w-2xl mx-auto px-5 pb-24 -mt-16">
                <motion.div
                    initial={{ opacity: 0, y: 40 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                        duration: 0.9,
                        delay: 0.2,
                        ease: [0.16, 1, 0.3, 1],
                    }}
                >
                    <DashboardPreview />
                </motion.div>
            </div>
        </section>
    );
}

// ============ DASHBOARD PREVIEW ============
function DashboardPreview() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const tasks = [
        {
            status: 'complete',
            name: 'Form 1120 — Annual Corporate Return',
            assignee: 'SC',
            date: 'Dec 15',
            badge: 'Complete',
        },
        {
            status: 'review',
            name: 'R&D Credit Analysis — Client ABC',
            assignee: 'MT',
            date: 'Dec 18',
            badge: 'In Review',
        },
        {
            status: 'pending',
            name: 'State Apportionment Schedule',
            assignee: 'LK',
            date: 'Dec 22',
            badge: 'Pending',
        },
        {
            status: 'pending',
            name: 'FY2024 Tax Provision Workpaper',
            assignee: '—',
            date: 'Jan 5',
            badge: 'Pending',
        },
    ];

    const statusColors: Record<
        string,
        { bg: string; text: string; dot: string }
    > = {
        complete: {
            bg: '#f0fdf4',
            text: '#15803d',
            dot: '#16a34a',
        },
        review: {
            bg: '#eff6ff',
            text: '#1d4ed8',
            dot: '#3b82f6',
        },
        pending: {
            bg: '#edeae5',
            text: '#8a8578',
            dot: '#8a8578',
        },
    };

    return (
        <motion.div
            ref={ref}
            initial={{ opacity: 0, y: 40, scale: 0.98 }}
            animate={isInView ? { opacity: 1, y: 0, scale: 1 } : {}}
            transition={{ duration: 1.0, ease: [0.16, 1, 0.3, 1] }}
            className="relative mx-auto max-w-3xl"
        >
            {/* Subtle glow */}
            <div
                className="absolute -inset-5 rounded-lg blur-3xl opacity-20"
                style={{
                    background:
                        'radial-gradient(circle at center, rgba(30,41,59,0.15), transparent 70%)',
                }}
            />

            {/* Main container */}
            <div
                className="relative rounded-lg border overflow-hidden"
                style={{
                    backgroundColor: 'var(--gray-50)',
                    borderColor: 'var(--gray-200)',
                    boxShadow:
                        '0 25px 60px -12px rgba(0,0,0,0.15), 0 0 0 1px rgba(0,0,0,0.04)',
                }}
            >
                {/* Browser chrome */}
                <div
                    className="h-9 px-4 flex items-center gap-2 border-b"
                    style={{
                        backgroundColor: 'var(--gray-50)',
                        borderColor: 'var(--gray-200)',
                    }}
                >
                    <div className="flex gap-1.5">
                        <div className="w-2.5 h-2.5 rounded-full bg-[#ff5f56]" />
                        <div className="w-2.5 h-2.5 rounded-full bg-[#ffbd2e]" />
                        <div className="w-2.5 h-2.5 rounded-full bg-[#27c93f]" />
                    </div>
                    <div
                        className="flex-1 mx-8 h-5 rounded flex items-center px-3 text-[11px]"
                        style={{
                            backgroundColor: 'var(--gray-50)',
                            color: 'var(--gray-500)',
                        }}
                    >
                        wavvtax.com/workspaces/q4-review
                    </div>
                </div>

                {/* App layout */}
                <div className="flex h-80">
                    {/* Sidebar */}
                    <div
                        className="hidden md:flex flex-col w-52 border-r shrink-0"
                        style={{
                            backgroundColor: 'var(--gray-50)',
                            borderColor: 'var(--gray-200)',
                        }}
                    >
                        {/* User header */}
                        <div
                            className="px-3 py-3 border-b flex items-center gap-2"
                            style={{ borderColor: 'var(--gray-200)' }}
                        >
                            <div
                                className="w-6 h-6 rounded flex items-center justify-center shrink-0"
                                style={{ backgroundColor: 'var(--primary)' }}
                            >
                                <span className="text-white italic text-[11px] font-semibold">
                                    w
                                </span>
                            </div>
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold text-gray-900 leading-tight truncate">
                                    Sarah Chen
                                </div>
                                <div className="text-[10px] text-gray-500 leading-tight truncate">
                                    Meridian Tax Group
                                </div>
                            </div>
                        </div>

                        {/* Primary nav */}
                        <div className="px-2 pt-2 space-y-0.5">
                            {[
                                { icon: Home, label: 'Home', active: false },
                                {
                                    icon: MessageSquare,
                                    label: 'Conversations',
                                    active: false,
                                },
                                {
                                    icon: Settings,
                                    label: 'Settings',
                                    active: false,
                                },
                            ].map((item) => (
                                <div
                                    key={item.label}
                                    className="flex items-center gap-2 px-2 py-1.5 rounded text-[12px] transition-colors"
                                    style={{
                                        color: item.active
                                            ? 'var(--gray-900)'
                                            : 'var(--gray-500)',
                                        backgroundColor: item.active
                                            ? 'var(--gray-50)'
                                            : 'transparent',
                                    }}
                                >
                                    <item.icon className="w-3.5 h-3.5 shrink-0" />
                                    {item.label}
                                </div>
                            ))}
                        </div>

                        {/* Workspaces section */}
                        <div className="px-2 pt-4">
                            <div className="text-xs font-medium text-gray-400 px-2 mb-1.5">
                                Workspaces
                            </div>
                            <div className="space-y-0.5">
                                {[
                                    {
                                        label: 'Q4 2024 Review',
                                        active: true,
                                    },
                                    {
                                        label: 'Client Onboarding',
                                        active: false,
                                    },
                                    {
                                        label: 'R&D Credits',
                                        active: false,
                                    },
                                ].map((ws) => (
                                    <div
                                        key={ws.label}
                                        className="flex items-center gap-2 px-2 py-1.5 rounded text-[12px]"
                                        style={{
                                            color: ws.active
                                                ? 'var(--gray-900)'
                                                : 'var(--gray-500)',
                                            backgroundColor: ws.active
                                                ? 'var(--gray-50)'
                                                : 'transparent',
                                            fontWeight: ws.active ? 500 : 400,
                                        }}
                                    >
                                        <Folder
                                            className="w-3 h-3 shrink-0"
                                            style={{
                                                color: ws.active
                                                    ? 'var(--primary)'
                                                    : 'var(--gray-500)',
                                            }}
                                        />
                                        <span className="truncate">
                                            {ws.label}
                                        </span>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>

                    {/* Main content */}
                    <div
                        className="flex-1 flex flex-col overflow-hidden"
                        style={{ backgroundColor: 'var(--gray-50)' }}
                    >
                        {/* Project header */}
                        <div
                            className="px-5 py-3 border-b flex items-center justify-between gap-3"
                            style={{ borderColor: 'var(--gray-200)' }}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <ChevronLeft className="w-4 h-4 text-gray-500 shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-[13px] font-semibold text-gray-900 truncate">
                                        Q4 Tax Review — Meridian Tax
                                    </div>
                                    <div className="text-[10px] text-gray-500">
                                        4 tasks · 1 complete
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <div
                                    className="flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] text-gray-500"
                                    style={{ borderColor: 'var(--gray-200)' }}
                                >
                                    <Filter className="w-3 h-3" />
                                    Filter
                                </div>
                                <div
                                    className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] text-white font-medium"
                                    style={{
                                        backgroundColor: 'var(--primary)',
                                    }}
                                >
                                    <Plus className="w-3 h-3" />
                                    New Task
                                </div>
                            </div>
                        </div>

                        {/* Task list */}
                        <div className="flex-1 overflow-y-auto">
                            {/* Column headers */}
                            <div
                                className="grid px-5 py-2 border-b text-xs font-medium text-gray-500"
                                style={{
                                    borderColor: 'var(--gray-100)',
                                    gridTemplateColumns: '1fr 90px 48px 56px',
                                }}
                            >
                                <span>Task</span>
                                <span>Status</span>
                                <span>Owner</span>
                                <span>Due</span>
                            </div>

                            {tasks.map((task, i) => {
                                const colors = statusColors[task.status];
                                return (
                                    <motion.div
                                        key={task.name}
                                        initial={{ opacity: 0, x: 10 }}
                                        animate={
                                            isInView ? { opacity: 1, x: 0 } : {}
                                        }
                                        transition={{
                                            duration: 0.5,
                                            delay: 0.15 + i * 0.07,
                                            ease: 'easeOut',
                                        }}
                                        className="grid px-5 py-3 border-b items-center hover:bg-card transition-colors cursor-pointer"
                                        style={{
                                            borderColor: 'var(--gray-100)',
                                            gridTemplateColumns:
                                                '1fr 90px 48px 56px',
                                        }}
                                    >
                                        {/* Task name */}
                                        <div className="flex items-center gap-2.5 min-w-0">
                                            {task.status === 'complete' ? (
                                                <CheckCircle2
                                                    className="w-3.5 h-3.5 shrink-0"
                                                    style={{
                                                        color: colors.dot,
                                                    }}
                                                />
                                            ) : (
                                                <Circle
                                                    className="w-3.5 h-3.5 shrink-0"
                                                    style={{
                                                        color: colors.dot,
                                                    }}
                                                />
                                            )}
                                            <span
                                                className="text-[12px] truncate"
                                                style={{
                                                    color:
                                                        task.status ===
                                                        'complete'
                                                            ? 'var(--gray-500)'
                                                            : 'var(--gray-900)',
                                                    textDecoration:
                                                        task.status ===
                                                        'complete'
                                                            ? 'line-through'
                                                            : 'none',
                                                }}
                                            >
                                                {task.name}
                                            </span>
                                        </div>

                                        {/* Status badge */}
                                        <div>
                                            <span
                                                className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-medium"
                                                style={{
                                                    backgroundColor: colors.bg,
                                                    color: colors.text,
                                                }}
                                            >
                                                {task.badge}
                                            </span>
                                        </div>

                                        {/* Assignee */}
                                        <div>
                                            {task.assignee !== '—' ? (
                                                <div
                                                    className="w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-semibold text-white"
                                                    style={{
                                                        backgroundColor:
                                                            'var(--primary)',
                                                    }}
                                                >
                                                    {task.assignee}
                                                </div>
                                            ) : (
                                                <span className="text-[11px] text-gray-500">
                                                    —
                                                </span>
                                            )}
                                        </div>

                                        {/* Due date */}
                                        <div className="text-[11px] text-gray-500">
                                            {task.date}
                                        </div>
                                    </motion.div>
                                );
                            })}

                            {/* Add task row */}
                            <div className="px-5 py-2.5 flex items-center gap-2.5 text-[12px] text-gray-500/60 hover:text-gray-500 cursor-pointer transition-colors">
                                <Plus className="w-3.5 h-3.5" />
                                Add task...
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        </motion.div>
    );
}
