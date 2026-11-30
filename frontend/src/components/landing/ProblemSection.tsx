'use client';

import { useRef } from 'react';
import { motion, useInView } from 'framer-motion';
import { Clock, FileSearch, Users } from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { EASING } from '@/lib/animation';

export function ProblemSection() {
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
            className="py-16 md:py-16 relative overflow-hidden bg-card"
        >
            <div className="max-w-4xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="tracking-tight text-2xl md:text-4xl mb-4 leading-section text-gray-900">
                        The Reality of Tax Work
                    </h2>
                    <p className="text-[11px] max-w-xl mx-auto leading-body text-gray-500">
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
                            <Card className="h-full rounded-lg border shadow-none gap-0 py-0 bg-card border-gray-200">
                                <CardHeader className="px-5 pt-5 pb-0">
                                    <div
                                        className="w-7 h-7 rounded-lg flex items-center justify-center mb-3"
                                        style={{
                                            backgroundColor: 'var(--primary)',
                                        }}
                                    >
                                        <problem.icon className="w-4 h-4 text-white" />
                                    </div>
                                    <CardTitle className="text-base text-gray-900">
                                        {problem.title}
                                    </CardTitle>
                                </CardHeader>
                                <CardContent className="px-5 pb-5 pt-2">
                                    <p className="leading-body text-[13px] text-gray-500">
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
