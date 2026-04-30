'use client';

import { useRef } from 'react';
import { motion, useInView } from 'framer-motion';
import {
    Search,
    Brain,
    Layers,
    ShieldCheck,
    FileText,
    Database,
    BookOpen,
    Briefcase,
} from 'lucide-react';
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
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { ExcelGridBackground } from './ExcelGridBackground';
import { EASING } from '@/lib/animation';

export function SolutionSection() {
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
                'Not just keywords — WAVV understands tax concepts and connects related documents intelligently.',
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
            className="min-h-screen py-16 md:py-16 scroll-mt-20 relative overflow-hidden flex items-center bg-background"
        >
            {/* Subtle grid overlay */}
            <ExcelGridBackground className="z-0 opacity-50" />

            <div className="max-w-4xl mx-auto px-5 relative z-10">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="tracking-tight text-2xl md:text-4xl mb-4 leading-section text-gray-900">
                        One Hub. All Answers.
                    </h2>
                    <p className="text-[11px] max-w-xl mx-auto leading-body text-gray-500">
                        Stop switching between twelve tabs. WAVV unifies your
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
                                    <div className="flex gap-2 p-4 rounded-lg border transition-all hover:shadow-md hover:border-gray-200 cursor-pointer bg-card border-gray-200">
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <div
                                                    className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 cursor-default"
                                                    style={{
                                                        backgroundColor:
                                                            'var(--primary)',
                                                    }}
                                                >
                                                    <feature.icon className="w-4 h-4 text-white" />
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
                                            <h4 className="text-sm mb-1 text-gray-900">
                                                {feature.title}
                                            </h4>
                                            <p className="text-[13px] leading-body text-gray-500">
                                                {feature.description}
                                            </p>
                                        </div>
                                    </div>
                                </HoverCardTrigger>
                                <HoverCardContent
                                    side="right"
                                    className="w-72 border-gray-200 shadow-lg bg-card"
                                >
                                    <div className="flex items-start gap-3">
                                        <div
                                            className="w-8 h-8 rounded-md flex items-center justify-center shrink-0"
                                            style={{
                                                backgroundColor:
                                                    'var(--primary)',
                                            }}
                                        >
                                            <feature.icon className="w-4 h-4 text-white" />
                                        </div>
                                        <div>
                                            <p className="text-sm mb-1 text-gray-900">
                                                {feature.title}
                                            </p>
                                            <p className="text-xs leading-body text-gray-500">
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
        <div className="aspect-square relative rounded-lg border p-6 z-20 bg-card border-gray-200">
            {/* Connection lines */}
            <svg className="absolute inset-0 w-full h-full pointer-events-none z-0">
                <circle
                    cx="50%"
                    cy="50%"
                    r="105"
                    fill="none"
                    stroke="var(--gray-200)"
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
                    <Brain className="w-7 h-7 text-white" />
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
                                        className="w-9 h-9 rounded-lg border border-gray-200 shadow-sm"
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
                                            backgroundColor: 'var(--gray-50)',
                                            color: 'var(--gray-500)',
                                        }}
                                    >
                                        {node.label}
                                    </span>
                                </div>
                            </HoverCardTrigger>
                            <HoverCardContent className="w-52 border-gray-200 shadow-lg text-xs bg-card">
                                <div className="flex items-start gap-2">
                                    <div
                                        className="w-7 h-7 rounded-md flex items-center justify-center shrink-0"
                                        style={{
                                            backgroundColor: node.color,
                                        }}
                                    >
                                        <node.icon className="w-3.5 h-3.5 text-white" />
                                    </div>
                                    <div>
                                        <p className="text-sm mb-1 text-gray-900">
                                            {node.label}
                                        </p>
                                        <p className="text-gray-500">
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
