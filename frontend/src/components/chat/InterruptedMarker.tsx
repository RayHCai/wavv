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
            <span className="font-sans text-[10px] text-dashboard-text-muted italic">
                Stopped
            </span>
            {canContinue && (
                <Button
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 gap-1 text-[10px] font-medium"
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
