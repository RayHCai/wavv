import { toast } from 'sonner';
import { getErrorMessage } from './errorUtils';

/**
 * Acquire an auth token and run `fn` with it.
 * Returns `undefined` when no token is available.
 * On error, shows a toast and returns `undefined`.
 */
export async function withToken<T>(
    getToken: () => Promise<string | null>,
    fn: (token: string) => Promise<T>,
    fallbackError = 'An error occurred',
): Promise<T | undefined> {
    const token = await getToken();
    if (!token) return undefined;
    try {
        return await fn(token);
    } catch (err) {
        toast.error(getErrorMessage(err, fallbackError));
        return undefined;
    }
}
