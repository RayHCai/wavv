'use client';

import { useRef, useState, useEffect } from 'react';
import Link from 'next/link';
import { motion, useInView } from 'framer-motion';
import {
    ArrowRight,
    Search,
    FileText,
    Database,
    Brain,
    Layers,
    Users,
    BookOpen,
    Briefcase,
    Check,
    ShieldCheck,
    Clock,
    FileSearch,
    Home,
    MessageSquare,
    Folder,
    CheckCircle2,
    Circle,
    Settings,
    Plus,
    Filter,
    ChevronLeft,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import {
    Tooltip,
    TooltipTrigger,
    TooltipContent,
} from '@/components/ui/tooltip';
import {
    HoverCard,
    HoverCardTrigger,
    HoverCardContent,
} from '@/components/ui/hover-card';
import {
    Accordion,
    AccordionItem,
    AccordionTrigger,
    AccordionContent,
} from '@/components/ui/accordion';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { RetroWaterAnimation } from './RetroWaterAnimation';
import { ExcelGridBackground } from './ExcelGridBackground';
import { ReviewerFlowAnimation } from './ReviewerFlowAnimation';
import { AppBar } from '@/components/AppBar';
import { Footer } from '@/components/Footer';

const NAV_ITEMS = [
    { name: 'Features', href: '#features' },
    { name: 'How It Works', href: '#how-it-works' },
    { name: 'Why Wavv', href: '#why-wavv' },
];

const EASING = [0.22, 0.8, 0.26, 1] as const;

export function LandingPage() {
    return (
        <div className="min-h-screen overflow-x-hidden bg-[var(--paper-bg)]">
            {/* Navigation - no login button */}
            <AppBar navItems={NAV_ITEMS} showLoginLink={false} />

            {/* Hero Section */}
            <HeroSection />

            {/* Problem Section */}
            <ProblemSection />

            {/* Solution Section */}
            <SolutionSection />

            {/* Features Section */}
            <FeaturesSection />

            {/* Testimonial Section */}
            <TestimonialSection />

            {/* FAQ Section */}
            <FAQSection />

            {/* CTA Section */}
            <CTASection />

            {/* Footer */}
            <Footer />
        </div>
    );
}

// ============ HERO SECTION ============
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

function HeroSection() {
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
            <div className="min-h-screen grid grid-cols-1 lg:grid-cols-[80%_32%] relative z-10">
                {/* Left column — hero content */}
                <div className="flex items-center justify-center px-5 lg:pl-12 xl:pl-16 lg:pr-4 py-24 lg:py-0">
                    <div
                        className="w-full backdrop-blur-md rounded-xl py-8 px-6 lg:py-11 lg:px-8 xl:px-10 border border-[var(--border)]/60 shadow-xl"
                        style={{ backgroundColor: 'rgba(250, 249, 246, 0.92)' }}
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
                            className="font-serif tracking-heading text-3xl md:text-4xl xl:text-5xl mb-4 leading-[1.35] text-[var(--ink)] text-center lg:text-left"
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
                                    className="inline-block w-[2px] h-[0.85em] bg-[var(--primary)] ml-[1px] align-middle"
                                />
                            )}
                            {showPart2 && (
                                <span className="italic font-normal text-[var(--ink-muted)]">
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
                                        className="inline-block w-[2px] h-[0.85em] bg-[var(--primary)] ml-[1px] align-middle"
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
                            className="text-[15px] leading-body mb-6 text-[var(--ink-muted)] text-center lg:text-left"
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
                                    className="h-11 px-8 text-sm font-medium rounded-lg"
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
            <div className="relative z-10 max-w-3xl mx-auto px-5 pb-24 -mt-16">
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
            text: '#6b7280',
            dot: '#6b7280',
        },
    };

    return (
        <motion.div
            ref={ref}
            initial={{ opacity: 0, y: 40, scale: 0.98 }}
            animate={isInView ? { opacity: 1, y: 0, scale: 1 } : {}}
            transition={{ duration: 1.0, ease: [0.16, 1, 0.3, 1] }}
            className="relative mx-auto max-w-4xl"
        >
            {/* Subtle glow */}
            <div
                className="absolute -inset-5 rounded-2xl blur-3xl opacity-20"
                style={{
                    background:
                        'radial-gradient(circle at center, rgba(30,41,59,0.15), transparent 70%)',
                }}
            />

            {/* Main container */}
            <div
                className="relative rounded-xl border shadow-2xl overflow-hidden"
                style={{
                    backgroundColor: 'var(--surface-raised)',
                    borderColor: 'var(--border)',
                    boxShadow:
                        '0 25px 60px -12px rgba(0,0,0,0.15), 0 0 0 1px rgba(0,0,0,0.04)',
                }}
            >
                {/* Browser chrome */}
                <div
                    className="h-9 px-4 flex items-center gap-2 border-b"
                    style={{
                        backgroundColor: 'var(--surface-subtle)',
                        borderColor: 'var(--border)',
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
                            backgroundColor: 'var(--surface-raised)',
                            color: 'var(--ink-muted)',
                        }}
                    >
                        wavvtax.com/workspaces/q4-review
                    </div>
                </div>

                {/* App layout */}
                <div className="flex h-96">
                    {/* Sidebar */}
                    <div
                        className="hidden md:flex flex-col w-52 border-r shrink-0"
                        style={{
                            backgroundColor: 'var(--surface)',
                            borderColor: 'var(--border)',
                        }}
                    >
                        {/* User header */}
                        <div
                            className="px-3 py-3 border-b flex items-center gap-2"
                            style={{ borderColor: 'var(--border)' }}
                        >
                            <div
                                className="w-6 h-6 rounded flex items-center justify-center shrink-0"
                                style={{ backgroundColor: 'var(--primary)' }}
                            >
                                <span className="text-[#faf9f6] font-serif italic text-[11px] font-semibold">
                                    w
                                </span>
                            </div>
                            <div className="min-w-0">
                                <div className="text-[12px] font-semibold text-[var(--ink)] leading-tight truncate">
                                    Sarah Chen
                                </div>
                                <div className="text-[10px] text-[var(--ink-muted)] leading-tight truncate">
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
                                            ? 'var(--ink)'
                                            : 'var(--ink-muted)',
                                        backgroundColor: item.active
                                            ? 'var(--surface-subtle)'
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
                            <div className="section-label px-2 mb-1.5">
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
                                                ? 'var(--ink)'
                                                : 'var(--ink-muted)',
                                            backgroundColor: ws.active
                                                ? 'var(--surface-subtle)'
                                                : 'transparent',
                                            fontWeight: ws.active ? 500 : 400,
                                        }}
                                    >
                                        <Folder
                                            className="w-3 h-3 shrink-0"
                                            style={{
                                                color: ws.active
                                                    ? 'var(--primary)'
                                                    : 'var(--ink-muted)',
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
                        style={{ backgroundColor: 'var(--surface-raised)' }}
                    >
                        {/* Project header */}
                        <div
                            className="px-5 py-3 border-b flex items-center justify-between gap-3"
                            style={{ borderColor: 'var(--border)' }}
                        >
                            <div className="flex items-center gap-2 min-w-0">
                                <ChevronLeft className="w-4 h-4 text-[var(--ink-muted)] shrink-0" />
                                <div className="min-w-0">
                                    <div className="text-[13px] font-semibold text-[var(--ink)] truncate">
                                        Q4 Tax Review — Meridian Tax
                                    </div>
                                    <div className="text-[10px] text-[var(--ink-muted)]">
                                        4 tasks · 1 complete
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                                <div
                                    className="flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] text-[var(--ink-muted)]"
                                    style={{ borderColor: 'var(--border)' }}
                                >
                                    <Filter className="w-3 h-3" />
                                    Filter
                                </div>
                                <div
                                    className="flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] text-[#faf9f6] font-medium"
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
                                className="grid px-5 py-2 border-b text-[10px] font-medium uppercase tracking-wider text-[var(--ink-muted)]"
                                style={{
                                    borderColor: 'var(--border-light)',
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
                                        className="grid px-5 py-3 border-b items-center hover:bg-[var(--surface)] transition-colors cursor-pointer"
                                        style={{
                                            borderColor: 'var(--border-light)',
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
                                                            ? 'var(--ink-muted)'
                                                            : 'var(--ink)',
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
                                                className="inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium"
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
                                                    className="w-6 h-6 rounded-full flex items-center justify-center text-[9px] font-semibold text-[#faf9f6]"
                                                    style={{
                                                        backgroundColor:
                                                            'var(--primary)',
                                                    }}
                                                >
                                                    {task.assignee}
                                                </div>
                                            ) : (
                                                <span className="text-[11px] text-[var(--ink-muted)]">
                                                    —
                                                </span>
                                            )}
                                        </div>

                                        {/* Due date */}
                                        <div className="text-[11px] text-[var(--ink-muted)]">
                                            {task.date}
                                        </div>
                                    </motion.div>
                                );
                            })}

                            {/* Add task row */}
                            <div className="px-5 py-2.5 flex items-center gap-2.5 text-[12px] text-[var(--ink-muted)]/60 hover:text-[var(--ink-muted)] cursor-pointer transition-colors">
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

// ============ PROBLEM SECTION ============
function ProblemSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const problems = [
        {
            icon: Clock,
            title: 'Manual Processes',
            description:
                'Endless switching between tools. Repetitive tasks consuming valuable time. Your team deserves better.',
        },
        {
            icon: FileSearch,
            title: 'Lost Knowledge',
            description:
                'Critical information buried in SharePoint. Tribal knowledge walking out the door with every resignation.',
        },
        {
            icon: Users,
            title: 'Turnover Chaos',
            description:
                'New hires take months to ramp. Training costs compound. Margins shrink.',
        },
    ];

    return (
        <section
            ref={ref}
            className="py-20 md:py-24 relative overflow-hidden bg-[var(--surface)]"
        >
            <div className="max-w-5xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl mb-4 leading-section text-[var(--ink)]">
                        The Reality of Tax Work
                    </h2>
                    <p className="text-[15px] max-w-2xl mx-auto leading-body text-[var(--ink-muted)]">
                        Your profession demands precision. Your tools should
                        rise to meet it.
                    </p>
                </motion.div>

                <div className="grid md:grid-cols-3 gap-5">
                    {problems.map((problem, i) => (
                        <motion.div
                            key={problem.title}
                            initial={{ opacity: 0, y: 30 }}
                            animate={isInView ? { opacity: 1, y: 0 } : {}}
                            transition={{
                                duration: 0.6,
                                delay: 0.15 + i * 0.06,
                                ease: EASING,
                            }}
                        >
                            <Card className="h-full rounded-lg border shadow-none gap-0 py-0 bg-[var(--surface-raised)] border-[var(--border)]">
                                <CardHeader className="px-5 pt-5 pb-0">
                                    <div
                                        className="w-7 h-7 rounded-lg flex items-center justify-center mb-3"
                                        style={{
                                            backgroundColor: 'var(--primary)',
                                        }}
                                    >
                                        <problem.icon className="w-4 h-4 text-[#faf9f6]" />
                                    </div>
                                    <CardTitle className="font-serif text-base text-[var(--ink)]">
                                        {problem.title}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="px-5 pb-5 pt-2">
                                    <p className="leading-body text-[13px] text-[var(--ink-muted)]">
                                        {problem.description}
                                    </p>
                                </CardContent>
                            </Card>
                        </motion.div>
                    ))}
                </div>
            </div>
        </section>
    );
}

// ============ SOLUTION SECTION ============
function SolutionSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const features = [
        {
            icon: Search,
            title: 'Unified Search',
            description:
                'Query SharePoint, internal documents, and client files from a single search bar. Relevance-ranked with citations.',
            tooltip: 'Search across all your firm data in one place',
        },
        {
            icon: Brain,
            title: 'AI Assistant',
            description:
                'Natural-language Q&A over your documents. Get summaries, comparisons, and explanations instantly.',
            tooltip: 'Powered by advanced language models trained on tax law',
        },
        {
            icon: Layers,
            title: 'Semantic Understanding',
            description:
                'Not just keywords — Wavv understands tax concepts and connects related documents intelligently.',
            tooltip: 'Deep semantic indexing beyond keyword matching',
        },
        {
            icon: ShieldCheck,
            title: 'Secure & Private',
            description:
                "Enterprise-grade security with role-based access. Your firm's data stays exclusively yours.",
            tooltip: 'SOC 2 compliant with end-to-end encryption',
        },
    ];

    return (
        <section
            id="features"
            ref={ref}
            className="min-h-screen py-20 md:py-24 scroll-mt-20 relative overflow-hidden flex items-center bg-[var(--paper-bg)]"
        >
            {/* Subtle grid overlay */}
            <ExcelGridBackground className="z-0 opacity-50" />

            <div className="max-w-5xl mx-auto px-5 relative z-10">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl mb-4 leading-section text-[var(--ink)]">
                        One Hub. All Answers.
                    </h2>
                    <p className="text-[15px] max-w-2xl mx-auto leading-body text-[var(--ink-muted)]">
                        Stop switching between twelve tabs. Wavv unifies your
                        internal knowledge with external tax authority in a
                        single, intelligent search.
                    </p>
                </motion.div>

                <div className="grid lg:grid-cols-2 gap-10 items-center">
                    {/* Features list */}
                    <motion.div
                        initial={{ opacity: 0, x: -40 }}
                        animate={isInView ? { opacity: 1, x: 0 } : {}}
                        transition={{
                            duration: 0.6,
                            delay: 0.08,
                            ease: EASING,
                        }}
                        className="space-y-3"
                    >
                        {features.map((feature) => (
                            <HoverCard
                                key={feature.title}
                                openDelay={150}
                                closeDelay={100}
                            >
                                <HoverCardTrigger asChild>
                                    <div className="flex gap-2 p-4 rounded-lg border transition-all hover:shadow-md hover:border-[var(--border)] cursor-pointer bg-[var(--surface-raised)] border-[var(--border)]">
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <div
                                                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-default"
                                                    style={{
                                                        backgroundColor:
                                                            'var(--primary)',
                                                    }}
                                                >
                                                    <feature.icon className="w-4 h-4 text-[#faf9f6]" />
                                                </div>
                                            </TooltipTrigger>
                                            <TooltipContent
                                                side="left"
                                                className="text-xs max-w-45"
                                            >
                                                {feature.tooltip}
                                            </TooltipContent>
                                        </Tooltip>
                                        <div>
                                            <h4 className="font-serif text-sm mb-1 text-[var(--ink)]">
                                                {feature.title}
                                            </h4>
                                            <p className="text-[13px] leading-body text-[var(--ink-muted)]">
                                                {feature.description}
                                            </p>
                                        </div>
                                    </div>
                                </HoverCardTrigger>
                                <HoverCardContent
                                    side="right"
                                    className="w-72 border-[var(--border)] shadow-lg bg-[var(--surface-raised)]"
                                >
                                    <div className="flex items-start gap-3">
                                        <div
                                            className="w-8 h-8 rounded-md flex items-center justify-center shrink-0"
                                            style={{
                                                backgroundColor:
                                                    'var(--primary)',
                                            }}
                                        >
                                            <feature.icon className="w-4 h-4 text-[#faf9f6]" />
                                        </div>
                                        <div>
                                            <p className="font-serif text-sm mb-1 text-[var(--ink)]">
                                                {feature.title}
                                            </p>
                                            <p className="text-xs leading-body text-[var(--ink-muted)]">
                                                {feature.description}
                                            </p>
                                        </div>
                                    </div>
                                </HoverCardContent>
                            </HoverCard>
                        ))}
                    </motion.div>

                    {/* Knowledge graph visualization */}
                    <motion.div
                        initial={{ opacity: 0, x: 40 }}
                        animate={isInView ? { opacity: 1, x: 0 } : {}}
                        transition={{
                            duration: 0.6,
                            delay: 0.08,
                            ease: EASING,
                        }}
                        className="relative"
                    >
                        <KnowledgeGraphVisualization />
                    </motion.div>
                </div>
            </div>
        </section>
    );
}

// ============ KNOWLEDGE GRAPH VISUALIZATION ============
function KnowledgeGraphVisualization() {
    const graphNodes = [
        {
            angle: 0,
            icon: FileText,
            label: '10-K Filing',
            fallback: '10K',
            color: '#0c4a6e',
            description:
                'Annual SEC filings and financial disclosures indexed for instant retrieval.',
        },
        {
            angle: 72,
            icon: Database,
            label: 'SharePoint',
            fallback: 'SP',
            color: '#0d9488',
            description:
                'Your firm SharePoint fully integrated — no manual sync required.',
        },
        {
            angle: 144,
            icon: BookOpen,
            label: 'Tax Research',
            fallback: 'TR',
            color: '#0284c7',
            description:
                'Internal research memos and external tax authority in one index.',
        },
        {
            angle: 216,
            icon: Briefcase,
            label: 'Workpapers',
            fallback: 'WP',
            color: '#0369a1',
            description:
                'Historic workpapers surfaced automatically when you need them.',
        },
        {
            angle: 288,
            icon: Briefcase,
            label: 'Client Files',
            fallback: 'CF',
            color: '#0e7490',
            description:
                'Client engagement files organized and searchable across all engagements.',
        },
    ];

    return (
        <div className="aspect-square relative rounded-lg border p-8 z-20 bg-[var(--surface-raised)] border-[var(--border)]">
            {/* Connection lines */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none z-0">
                <circle
                    cx="50%"
                    cy="50%"
                    r="105"
                    fill="none"
                    stroke="var(--border)"
                    strokeWidth="1"
                    strokeDasharray="4 4"
                    opacity="0.6"
                />
            </svg>

            {/* Center node */}
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 z-10">
                <motion.div
                    animate={{ scale: [1, 1.04, 1] }}
                    transition={{
                        duration: 2.5,
                        repeat: Infinity,
                        ease: 'easeInOut',
                    }}
                    className="rounded-lg flex items-center justify-center shadow-lg"
                    style={{
                        backgroundColor: 'var(--primary)',
                        width: 60,
                        height: 60,
                    }}
                >
                    <Brain className="w-7 h-7 text-[#faf9f6]" />
                </motion.div>
            </div>

            {/* Orbiting nodes */}
            {graphNodes.map((node) => {
                const x = Math.cos((node.angle * Math.PI) / 180) * 105;
                const y = Math.sin((node.angle * Math.PI) / 180) * 105;

                return (
                    <motion.div
                        key={node.label}
                        className="absolute top-1/2 left-1/2 flex flex-col items-center gap-2 z-10"
                        style={{
                            transform: `translate(calc(-50% + ${x}px), calc(-50% + ${y}px))`,
                        }}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        transition={{ delay: node.angle / 360 + 0.5 }}
                    >
                        <HoverCard openDelay={200} closeDelay={100}>
                            <HoverCardTrigger asChild>
                                <div className="flex flex-col items-center gap-2 cursor-pointer">
                                    <Avatar
                                        className="w-9 h-9 rounded-lg border border-[var(--border)] shadow-sm"
                                        style={{
                                            backgroundColor: node.color,
                                        }}
                                    >
                                        <AvatarFallback
                                            className="rounded-lg text-white text-xs font-medium"
                                            style={{
                                                backgroundColor: node.color,
                                            }}
                                        >
                                            <node.icon className="w-4.5 h-4.5 text-white" />
                                        </AvatarFallback>
                                    </Avatar>
                                    <span
                                        className="text-[10px] font-medium whitespace-nowrap px-1.5 py-0.5 rounded"
                                        style={{
                                            backgroundColor:
                                                'var(--surface-subtle)',
                                            color: 'var(--ink-muted)',
                                        }}
                                    >
                                        {node.label}
                                    </span>
                                </div>
                            </HoverCardTrigger>
                            <HoverCardContent className="w-52 border-[var(--border)] shadow-lg text-xs bg-[var(--surface-raised)]">
                                <div className="flex items-start gap-2">
                                    <div
                                        className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
                                        style={{
                                            backgroundColor: node.color,
                                        }}
                                    >
                                        <node.icon className="w-3.5 h-3.5 text-[#faf9f6]" />
                                    </div>
                                    <div>
                                        <p className="font-serif text-sm mb-1 text-[var(--ink)]">
                                            {node.label}
                                        </p>
                                        <p className="text-[var(--ink-muted)]">
                                            {node.description}
                                        </p>
                                    </div>
                                </div>
                            </HoverCardContent>
                        </HoverCard>
                    </motion.div>
                );
            })}
        </div>
    );
}

// ============ FEATURES SECTION (Reviewer Flow) ============
function FeaturesSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const checklistItems = [
        'Drag-and-drop reviewer assignment',
        'Multi-level approval chains',
        'Real-time status tracking',
        'Automated notifications',
        'Audit-ready documentation',
    ];

    return (
        <section
            id="how-it-works"
            ref={ref}
            className="min-h-screen py-20 md:py-24 scroll-mt-20 relative overflow-hidden flex items-center bg-[var(--surface)]"
        >
            <div className="max-w-5xl mx-auto px-5 relative z-10">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl mb-4 leading-section text-[var(--ink)]">
                        Built for How You Work
                    </h2>
                    <p className="text-[15px] max-w-2xl mx-auto leading-body text-[var(--ink-muted)]">
                        From task creation to multi-level review approval, Wavv
                        streamlines your entire workflow.
                    </p>
                </motion.div>

                <div className="grid lg:grid-cols-2 gap-10 items-center">
                    {/* Text content */}
                    <motion.div
                        initial={{ opacity: 0, x: -40 }}
                        animate={isInView ? { opacity: 1, x: 0 } : {}}
                        transition={{
                            duration: 0.6,
                            delay: 0.08,
                            ease: EASING,
                        }}
                    >
                        <h3 className="font-serif tracking-heading text-xl md:text-2xl mb-5 leading-section text-[var(--ink)]">
                            Automated Review Workflows
                        </h3>

                        <div className="space-y-3">
                            {checklistItems.map((item, i) => (
                                <motion.div
                                    key={item}
                                    initial={{ opacity: 0, x: -20 }}
                                    animate={
                                        isInView ? { opacity: 1, x: 0 } : {}
                                    }
                                    transition={{
                                        duration: 0.5,
                                        delay: 0.15 + i * 0.06,
                                        ease: EASING,
                                    }}
                                    className="flex items-center gap-2"
                                >
                                    <div
                                        className="w-5 h-5 rounded-full flex items-center justify-center shrink-0"
                                        style={{
                                            backgroundColor: 'var(--primary)',
                                        }}
                                    >
                                        <Check className="w-3 h-3 text-[#faf9f6]" />
                                    </div>
                                    <span className="text-[15px] text-[var(--ink-muted)]">
                                        {item}
                                    </span>
                                </motion.div>
                            ))}
                        </div>

                        <Separator className="my-6 bg-[var(--border)]" />

                        <p className="text-[14px] leading-body italic text-[var(--ink-muted)]">
                            Designed with tax professionals in mind — every step
                            of the review process is tracked, auditable, and
                            built for compliance.
                        </p>
                    </motion.div>

                    {/* Reviewer Flow Animation */}
                    <motion.div
                        initial={{ opacity: 0, x: 40 }}
                        animate={isInView ? { opacity: 1, x: 0 } : {}}
                        transition={{
                            duration: 0.6,
                            delay: 0.08,
                            ease: EASING,
                        }}
                        className="hidden lg:block"
                    >
                        <ReviewerFlowAnimation />
                    </motion.div>
                </div>
            </div>
        </section>
    );
}

// ============ TESTIMONIAL SECTION ============
function TestimonialSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    return (
        <section
            id="why-wavv"
            ref={ref}
            className="py-20 md:py-24 scroll-mt-20 relative overflow-hidden bg-[var(--paper-bg)]"
        >
            <div className="max-w-4xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-11"
                >
                    <div className="section-label inline-flex items-center gap-2 mb-4">
                        Backed by Industry Veterans
                    </div>
                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl leading-section text-[var(--ink)]">
                        Built with practitioners,
                        <br />
                        <span className="italic font-normal text-[var(--ink-muted)]">
                            for practitioners.
                        </span>
                    </h2>
                </motion.div>

                <motion.div
                    initial={{ opacity: 0, y: 30 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, delay: 0.1, ease: EASING }}
                    className="relative"
                >
                    {/* Quote card */}
                    <div className="rounded-xl border p-6 md:p-8 relative overflow-hidden bg-[var(--surface-raised)] border-[var(--border)]">
                        {/* Large decorative quote mark */}
                        <div
                            className="absolute top-5 left-6 font-serif text-[90px] leading-none select-none pointer-events-none"
                            style={{ color: 'var(--border)' }}
                            aria-hidden
                        >
                            &ldquo;
                        </div>

                        <div className="relative z-10">
                            <blockquote className="text-[17px] leading-body text-[var(--ink-soft)] mb-6">
                                I've spent over two decades navigating some of
                                the most complex tax environments in the world —
                                Big 4 firms, Fortune 500 treasury departments.
                                The inefficiencies in tax workflows have been a
                                persistent pain point throughout my entire
                                career. Wavv is the first platform I've seen
                                that genuinely addresses how modern tax teams
                                actually operate. This will change the industry.
                            </blockquote>

                            <div className="flex items-center gap-4">
                                {/* Avatar */}
                                <div
                                    className="w-9 h-9 rounded-full flex items-center justify-center text-[#faf9f6] font-sans font-bold text-sm shrink-0"
                                    style={{
                                        backgroundColor: 'var(--primary)',
                                    }}
                                >
                                    R
                                </div>

                                <div>
                                    <div className="font-semibold text-[var(--ink)] text-sm">
                                        Frank C., CPA
                                    </div>
                                    <div className="text-[13px] text-[var(--ink-muted)] mt-0.5">
                                        20+ Year Tax Veteran · Big 4 · Fortune
                                        500
                                    </div>
                                    <div className="flex items-center gap-1.5 mt-2">
                                        <Badge
                                            className="text-[10px] px-2 py-0.5 font-medium rounded border-0"
                                            style={{
                                                backgroundColor:
                                                    'rgba(13, 148, 136, 0.1)',
                                                color: 'var(--accent-teal)',
                                            }}
                                        >
                                            Advisor &amp; Investor
                                        </Badge>
                                        <Badge
                                            className="text-[10px] px-2 py-0.5 font-medium rounded border-0"
                                            style={{
                                                backgroundColor:
                                                    'var(--surface-subtle)',
                                                color: 'var(--ink-muted)',
                                            }}
                                        >
                                            Tax Strategy
                                        </Badge>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </motion.div>
            </div>
        </section>
    );
}

// ============ FAQ SECTION ============
function FAQSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const faqs = [
        {
            value: 'faq-1',
            question: 'How does Wavv integrate with our existing firm tools?',
            answer: 'Wavv connects directly to your existing SharePoint environment, internal document stores, and client file systems through secure OAuth integrations. Setup typically takes less than a day and requires no changes to your current workflows. Your data stays in your existing infrastructure — Wavv indexes it without copying it to external servers.',
        },
        {
            value: 'faq-2',
            question:
                'Is our client data safe and compliant with data protection regulations?',
            answer: 'Absolutely. Wavv is built with enterprise-grade security from the ground up. All data is encrypted at rest and in transit. Role-based access controls ensure each team member only sees what they are authorized to see. We are actively pursuing SOC 2 Type II certification, and our architecture is designed for compliance with IRS data security standards and client confidentiality obligations.',
        },
        {
            value: 'faq-3',
            question:
                'How accurate is the AI when answering tax research questions?',
            answer: 'Wavv answers questions grounded in your own firm documents and verified tax authority — not hallucinated general knowledge. Every answer is accompanied by citations to the underlying source documents so your team can verify the reasoning. Wavv surfaces what exists in your knowledge base; it does not fabricate statutes or create unsupported conclusions.',
        },
        {
            value: 'faq-4',
            question:
                'What does onboarding look like and how quickly can our team get up to speed?',
            answer: 'Most firms are fully operational within one to two weeks. We provide a dedicated onboarding specialist who configures your integrations, helps curate your initial document index, and trains your team on search and review workflows. Because Wavv is designed to feel familiar — it works like a smart search bar — the learning curve is minimal even for non-technical staff.',
        },
    ];

    return (
        <section
            ref={ref}
            className="py-20 md:py-24 relative overflow-hidden bg-[var(--surface)]"
        >
            <div className="max-w-2xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl mb-4 leading-section text-[var(--ink)]">
                        Common Questions
                    </h2>
                    <p className="text-[15px] max-w-xl mx-auto leading-body text-[var(--ink-muted)]">
                        Everything you need to know before bringing Wavv to your
                        firm.
                    </p>
                </motion.div>

                <Separator className="mb-6 bg-[var(--border)]" />

                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, delay: 0.1, ease: EASING }}
                >
                    <Accordion type="single" collapsible className="w-full">
                        {faqs.map((faq) => (
                            <AccordionItem
                                key={faq.value}
                                value={faq.value}
                                className="border-b border-[var(--border)]"
                            >
                                <AccordionTrigger className="font-serif text-sm text-left hover:no-underline py-5 text-[var(--ink)] cursor-pointer">
                                    {faq.question}
                                </AccordionTrigger>
                                <AccordionContent className="text-[14px] leading-body pb-5 text-[var(--ink-muted)]">
                                    {faq.answer}
                                </AccordionContent>
                            </AccordionItem>
                        ))}
                    </Accordion>
                </motion.div>

                <Separator className="mt-6 bg-[var(--border)]" />
            </div>
        </section>
    );
}

// ============ CTA SECTION ============
function CTASection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    return (
        <section
            ref={ref}
            className="py-24 md:py-32 relative overflow-hidden bg-[var(--paper-bg)]"
        >
            <div className="max-w-3xl mx-auto px-5 relative z-10">
                <motion.div
                    initial={{ opacity: 0, y: 30 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center"
                >
                    {/* Accent line */}
                    <motion.div
                        initial={{ width: 0 }}
                        animate={isInView ? { width: '48px' } : {}}
                        transition={{
                            duration: 0.6,
                            delay: 0.1,
                            ease: EASING,
                        }}
                        className="h-px mx-auto mb-8 bg-[var(--primary)]"
                    />

                    <h2 className="font-serif tracking-heading text-3xl md:text-4xl lg:text-5xl mb-5 leading-section text-[var(--ink)]">
                        Join the firms that work like the 1%.
                    </h2>

                    <p className="text-[17px] mb-10 max-w-2xl mx-auto leading-body text-[var(--ink-muted)]">
                        See how Wavv transforms tax practice. Schedule a
                        personalized demo with our team.
                    </p>

                    <Link href="/contact">
                        <Button
                            size="lg"
                            className="h-13 px-12 text-base font-medium rounded-lg transition-all hover:scale-[1.02] shadow-sm group"
                        >
                            Request Access
                            <ArrowRight className="w-5 h-5 ml-2 transition-transform group-hover:translate-x-1" />
                        </Button>
                    </Link>
                </motion.div>
            </div>
        </section>
    );
}
