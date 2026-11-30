'use client';

import { useState, useEffect } from 'react';

/**
 * Returns the elapsed seconds since `startedAt`.
 * Resets to 0 when `startedAt` is null.
 */
export function useThinkingTimer(startedAt: number | null): number {
    const [elapsed, setElapsed] = useState(0);

    useEffect(() => {
        if (!startedAt) {
            setElapsed(0);
            return;
        }

        // Set initial value immediately
        setElapsed(Math.floor((Date.now() - startedAt) / 1000));

        const interval = setInterval(() => {
            setElapsed(Math.floor((Date.now() - startedAt) / 1000));
        }, 1000);

        return () => clearInterval(interval);
    }, [startedAt]);

    return elapsed;
}
