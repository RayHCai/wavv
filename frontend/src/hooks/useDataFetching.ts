'use client';

import { useState, useEffect, useCallback } from 'react';
import { useAuth } from '@clerk/nextjs';
import { toast } from 'sonner';
import { getErrorMessage } from '@/lib/errorUtils';
import type { ApiResponse } from '@/lib/api';

interface UseDataFetchingOptions<T> {
    /** The API call to make. Receives a valid auth token. */
    fetchFn: (token: string) => Promise<ApiResponse<T>>;
    /** Error message shown in the toast when the request fails. */
    errorMessage?: string;
    /** Set to `false` to defer fetching until enabled becomes true. */
    enabled?: boolean;
}

interface UseDataFetchingResult<T> {
    data: T | null;
    isLoading: boolean;
    error: Error | null;
    /** Re-run the fetch imperatively (e.g. after a mutation). */
    refetch: () => Promise<void>;
}

/**
 * Generic hook that wraps the common pattern of:
 *   getToken → call API → set data / show error toast → set loading false
 *
 * Avoids duplicating try/catch/finally + loading state across every component
 * that reads data behind authentication.
 */
export function useDataFetching<T>({
    fetchFn,
    errorMessage = 'Failed to load data',
    enabled = true,
}: UseDataFetchingOptions<T>): UseDataFetchingResult<T> {
    const { getToken } = useAuth();
    const [data, setData] = useState<T | null>(null);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<Error | null>(null);

    const refetch = useCallback(async () => {
        try {
            setIsLoading(true);
            setError(null);
            const token = await getToken();
            if (!token) return;
            const response = await fetchFn(token);
            setData(response.data ?? null);
        } catch (err) {
            console.error(errorMessage, err);
            const msg = getErrorMessage(err, errorMessage);
            setError(err instanceof Error ? err : new Error(msg));
            toast.error(msg);
        } finally {
            setIsLoading(false);
        }
    }, [fetchFn, getToken, errorMessage]);

    useEffect(() => {
        if (enabled) {
            refetch();
        }
    }, [enabled, refetch]);

    return { data, isLoading, error, refetch };
}
