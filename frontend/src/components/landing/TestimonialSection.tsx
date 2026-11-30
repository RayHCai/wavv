'use client';

import { useRef } from 'react';
import { motion, useInView } from 'framer-motion';
import { Badge } from '@/components/ui/badge';
import { EASING } from '@/lib/animation';

export function TestimonialSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    return (
        <section
            id="why-wavv"
            ref={ref}
            className="py-16 md:py-16 scroll-mt-20 relative overflow-hidden bg-background"
        >
            <div className="max-w-3xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-11"
                >
                    <div className="text-xs font-medium text-gray-400 inline-flex items-center gap-2 mb-4">
                        Backed by Industry Veterans
                    </div>
                    <h2 className="tracking-tight text-2xl md:text-4xl leading-section text-gray-900">
                        Built with practitioners,
                        <br />
                        <span className="italic font-normal text-gray-500">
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
                    <div className="rounded-lg border p-6 md:p-6 relative overflow-hidden bg-card border-gray-200">
                        {/* Large decorative quote mark */}
                        <div
                            className="absolute top-5 left-6 text-[68px] leading-none select-none pointer-events-none"
                            style={{ color: 'var(--gray-200)' }}
                            aria-hidden
                        >
                            &ldquo;
                        </div>

                        <div className="relative z-10">
                            <blockquote className="text-[17px] leading-body text-gray-800 mb-6">
                                I've spent over two decades navigating some of
                                the most complex tax environments in the world —
                                Big 4 firms, Fortune 500 treasury departments.
                                The inefficiencies in tax workflows have been a
                                persistent pain point throughout my entire
                                career. WAVV is the first platform I've seen
                                that genuinely addresses how modern tax teams
                                actually operate. This will change the industry.
                            </blockquote>

                            <div className="flex items-center gap-4">
                                {/* Avatar */}
                                <div
                                    className="w-9 h-9 rounded-full flex items-center justify-center text-white font-sans font-bold text-sm shrink-0"
                                    style={{
                                        backgroundColor: 'var(--primary)',
                                    }}
                                >
                                    R
                                </div>

                                <div>
                                    <div className="font-semibold text-gray-900 text-sm">
                                        Frank C., CPA
                                    </div>
                                    <div className="text-[13px] text-gray-500 mt-0.5">
                                        20+ Year Tax Veteran · Big 4 · Fortune
                                        500
                                    </div>
                                    <div className="flex items-center gap-1.5 mt-2">
                                        <Badge
                                            className="text-xs px-2 py-0.5 font-medium rounded-md border-0"
                                            style={{
                                                backgroundColor:
                                                    'var(--accent-50)',
                                                color: 'var(--accent-500)',
                                            }}
                                        >
                                            Advisor &amp; Investor
                                        </Badge>
                                        <Badge
                                            className="text-xs px-2 py-0.5 font-medium rounded-md border-0"
                                            style={{
                                                backgroundColor:
                                                    'var(--gray-100)',
                                                color: 'var(--gray-500)',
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
