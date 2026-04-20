'use client';

import { useState } from 'react';
import { Send, Loader2, HelpCircle } from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { type PendingHilRequest } from '@/hooks/useAgentTaskSSE';
import { phaseEntrance, noMotion } from './chat-animations';

interface HilPromptProps {
    request: PendingHilRequest;
    onSubmit: (response: unknown) => Promise<void>;
    reduceMotion?: boolean;
}

export function HilPrompt({
    request,
    onSubmit,
    reduceMotion = false,
}: HilPromptProps) {
    const [reply, setReply] = useState('');
    const [submitting, setSubmitting] = useState(false);
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    const submit = async (value: unknown) => {
        if (submitting) return;
        setSubmitting(true);
        try {
            await onSubmit(value);
        } finally {
            setSubmitting(false);
        }
    };

    return (
        <motion.div className="flex gap-2.5" {...entrance}>
            <div className="h-5 w-5 rounded-lg bg-(--accent)/15 flex items-center justify-center shrink-0 mt-0.5">
                <HelpCircle className="h-3 w-3 text-(--accent)" />
            </div>
            <div className="flex-1 min-w-0 rounded-lg border border-(--accent)/30 bg-(--accent)/5 p-2.5">
                <p className="font-sans text-[12px] font-medium text-dashboard-text-primary">
                    {request.question}
                </p>
                {request.options && request.options.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                        {request.options.map((opt) => (
                            <Button
                                key={opt}
                                size="sm"
                                variant="outline"
                                disabled={submitting}
                                onClick={() => submit(opt)}
                                className="h-7 px-2.5 font-sans text-[11px]"
                            >
                                {opt}
                            </Button>
                        ))}
                    </div>
                ) : (
                    <div className="mt-2 flex items-end gap-1.5">
                        <textarea
                            value={reply}
                            onChange={(e) => setReply(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter' && !e.shiftKey) {
                                    e.preventDefault();
                                    if (reply.trim()) submit(reply.trim());
                                }
                            }}
                            placeholder="Type your reply..."
                            disabled={submitting}
                            rows={1}
                            className="flex-1 min-h-7 max-h-24 resize-none rounded-md border border-dashboard-border bg-white px-2 py-1 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent)"
                        />
                        <Button
                            size="icon"
                            disabled={!reply.trim() || submitting}
                            onClick={() => submit(reply.trim())}
                            className="shrink-0 h-7 w-7 rounded-full bg-(--accent) text-white hover:bg-accent-light disabled:opacity-40 cursor-pointer"
                        >
                            {submitting ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <Send className="h-3 w-3" />
                            )}
                        </Button>
                    </div>
                )}
            </div>
        </motion.div>
    );
}
