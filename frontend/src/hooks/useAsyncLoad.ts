import { useState, useEffect, useRef } from 'react';

interface UseAsyncLoadResult<T> {
    data: T | null;
    loading: boolean;
    error: string | null;
}

/**
 * Hook that manages async data loading with cancellation support.
 *
 * Re-runs the loader whenever `deps` change. Automatically cancels
 * stale loads when the component unmounts or deps change.
 */
export function useAsyncLoad<T>(
    loader: (signal: { cancelled: boolean }) => Promise<T>,
    deps: React.DependencyList,
    errorMessage = 'Failed to load',
): UseAsyncLoadResult<T> {
    const [data, setData] = useState<T | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const loaderRef = useRef(loader);
    loaderRef.current = loader;

    useEffect(() => {
        const signal = { cancelled: false };
        setLoading(true);
        setError(null);

        (async () => {
            try {
                const result = await loaderRef.current(signal);
                if (!signal.cancelled) {
                    setData(result);
                    setLoading(false);
                }
            } catch {
                if (!signal.cancelled) {
                    setError(errorMessage);
                    setLoading(false);
                }
            }
        })();

        return () => {
            signal.cancelled = true;
        };
    }, deps);

    return { data, loading, error };
}
