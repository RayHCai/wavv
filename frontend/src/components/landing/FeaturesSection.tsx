'use client';

import { useRef } from 'react';
import { motion, useInView } from 'framer-motion';
import { Check } from 'lucide-react';
import { Separator } from '@/components/ui/separator';
import { ReviewerFlowAnimation } from './ReviewerFlowAnimation';
import { EASING } from '@/lib/animation';

export function FeaturesSection() {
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
            className="min-h-screen py-16 md:py-16 scroll-mt-20 relative overflow-hidden flex items-center bg-card"
        >
            <div className="max-w-4xl mx-auto px-5 relative z-10">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="tracking-tight text-2xl md:text-4xl mb-4 leading-section text-gray-900">
                        Built for How You Work
                    </h2>
                    <p className="text-[11px] max-w-xl mx-auto leading-body text-gray-500">
                        From task creation to multi-level review approval, WAVV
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
                        <h3 className="tracking-tight text-xl md:text-2xl mb-4 leading-section text-gray-900">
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
                                        <Check className="w-3 h-3 text-white" />
                                    </div>
                                    <span className="text-[15px] text-gray-500">
                                        {item}
                                    </span>
                                </motion.div>
                            ))}
                        </div>

                        <Separator className="my-6 bg-gray-200" />

                        <p className="text-[14px] leading-body italic text-gray-500">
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
