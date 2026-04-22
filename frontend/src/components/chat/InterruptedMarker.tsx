'use client';

import { RotateCcw } from 'lucide-react';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { phaseEntrance, noMotion } from './chat-animations';

interface InterruptedMarkerProps {
    canContinue: boolean;
    onContinue: () => void;
    isSubmitting: boolean;
    reduceMotion?: boolean;
}

export function InterruptedMarker({
    canContinue,
    onContinue,
    isSubmitting,
    reduceMotion = false,
}: InterruptedMarkerProps) {
    const entrance = reduceMotion ? noMotion : phaseEntrance;

    return (
        <motion.div className="flex items-center gap-2" {...entrance}>
            <span className="font-sans text-[11px] text-dashboard-text-muted italic">
                Stopped
            </span>
            {canContinue && (
                <Button
                    variant="outline"
                    size="sm"
                    className="h-6 px-2.5 gap-1 text-[11px] font-medium rounded-full"
                    onClick={onContinue}
                    disabled={isSubmitting}
                >
                    <RotateCcw className="h-2.5 w-2.5" />
                    Continue
                </Button>
            )}
        </motion.div>
    );
}
