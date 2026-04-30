'use client';

import { useRef } from 'react';
import { motion, useInView } from 'framer-motion';
import { Separator } from '@/components/ui/separator';
import {
    Accordion,
    AccordionItem,
    AccordionTrigger,
    AccordionContent,
} from '@/components/ui/accordion';
import { EASING } from '@/lib/animation';

export function FAQSection() {
    const ref = useRef(null);
    const isInView = useInView(ref, { once: true, margin: '-100px' });

    const faqs = [
        {
            value: 'faq-1',
            question: 'How does WAVV integrate with our existing firm tools?',
            answer: 'WAVV connects directly to your existing SharePoint environment, internal document stores, and client file systems through secure OAuth integrations. Setup typically takes less than a day and requires no changes to your current workflows. Your data stays in your existing infrastructure — WAVV indexes it without copying it to external servers.',
        },
        {
            value: 'faq-2',
            question:
                'Is our client data safe and compliant with data protection regulations?',
            answer: 'Absolutely. WAVV is built with enterprise-grade security from the ground up. All data is encrypted at rest and in transit. Role-based access controls ensure each team member only sees what they are authorized to see. We are actively pursuing SOC 2 Type II certification, and our architecture is designed for compliance with IRS data security standards and client confidentiality obligations.',
        },
        {
            value: 'faq-3',
            question:
                'How accurate is the AI when answering tax research questions?',
            answer: 'WAVV answers questions grounded in your own firm documents and verified tax authority — not hallucinated general knowledge. Every answer is accompanied by citations to the underlying source documents so your team can verify the reasoning. WAVV surfaces what exists in your knowledge base; it does not fabricate statutes or create unsupported conclusions.',
        },
        {
            value: 'faq-4',
            question:
                'What does onboarding look like and how quickly can our team get up to speed?',
            answer: 'Most firms are fully operational within one to two weeks. We provide a dedicated onboarding specialist who configures your integrations, helps curate your initial document index, and trains your team on search and review workflows. Because WAVV is designed to feel familiar — it works like a smart search bar — the learning curve is minimal even for non-technical staff.',
        },
    ];

    return (
        <section
            ref={ref}
            className="py-16 md:py-16 relative overflow-hidden bg-card"
        >
            <div className="max-w-2xl mx-auto px-5">
                <motion.div
                    initial={{ opacity: 0, y: 20 }}
                    animate={isInView ? { opacity: 1, y: 0 } : {}}
                    transition={{ duration: 0.65, ease: EASING }}
                    className="text-center mb-12"
                >
                    <h2 className="tracking-tight text-2xl md:text-4xl mb-4 leading-section text-gray-900">
                        Common Questions
                    </h2>
                    <p className="text-[15px] max-w-xl mx-auto leading-body text-gray-500">
                        Everything you need to know before bringing WAVV to your
                        firm.
                    </p>
                </motion.div>

                <Separator className="mb-6 bg-gray-200" />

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
                                className="border-b border-gray-200"
                            >
                                <AccordionTrigger className="text-sm text-left hover:no-underline py-5 text-gray-900 cursor-pointer">
                                    {faq.question}
                                </AccordionTrigger>
                                <AccordionContent className="text-[14px] leading-body pb-5 text-gray-500">
                                    {faq.answer}
                                </AccordionContent>
                            </AccordionItem>
                        ))}
                    </Accordion>
                </motion.div>

                <Separator className="mt-6 bg-gray-200" />
            </div>
        </section>
    );
}
