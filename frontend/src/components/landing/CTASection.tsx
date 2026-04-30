'use client';

import { useRef } from 'react';
import Link from 'next/link';
import { motion, useInView } from 'framer-motion';
import { ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EASING } from '@/lib/animation';

export function CTASection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    return (
        <section
            ref={ref}
            className="py-16 md:py-32 relative overflow-hidden bg-background"
        >
            <div className="max-w-2xl mx-auto px-5 relative z-10">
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
                        className="h-px mx-auto mb-8 bg-primary"
                    />

                    <h2 className="tracking-tight text-2xl md:text-4xl lg:text-5xl mb-4 leading-section text-gray-900">
                        Join the firms that work like the 1%.
                    </h2>

                    <p className="text-[17px] mb-10 max-w-2xl mx-auto leading-body text-gray-500">
                        See how WAVV transforms tax practice. Schedule a
                        personalized demo with our team.
                    </p>

                    <Link href="/contact">
                        <Button
                            size="lg"
                            className="h-9 px-8 text-xs font-medium rounded-md transition-all hover:scale-[1.02] group"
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
