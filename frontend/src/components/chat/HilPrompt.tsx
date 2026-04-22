'use client';

import { useState } from 'react';
import { ArrowUp, Loader2 } from 'lucide-react';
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
        <motion.div {...entrance}>
            <div className="flex-1 min-w-0 rounded-xl border border-gray-200 bg-gray-50 p-3">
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
                                className="h-7 px-2.5 font-sans text-[11px] rounded-full"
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
                            className="flex-1 min-h-7 max-h-24 resize-none rounded-md border border-gray-200 bg-white px-2 py-1 font-sans text-[12px] leading-snug text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-gray-300"
                        />
                        <Button
                            size="icon"
                            disabled={!reply.trim() || submitting}
                            onClick={() => submit(reply.trim())}
                            className="shrink-0 h-7 w-7 rounded-full bg-dashboard-text-primary text-white hover:bg-dashboard-text-body disabled:opacity-40 cursor-pointer"
                        >
                            {submitting ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                                <ArrowUp className="h-3 w-3" />
                            )}
                        </Button>
                    </div>
                )}
            </div>
        </motion.div>
    );
}
