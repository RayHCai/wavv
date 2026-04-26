/**
 * Shared date utilities used across dashboard cards, task views, and calendars.
 */

/** Format a due date as a human-readable relative string. */
export function formatDueDate(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = date.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return 'Today';
    if (diffDays === 1) return 'Tomorrow';
    if (diffDays < 0) return `${Math.abs(diffDays)}d overdue`;
    if (diffDays <= 7) return `${diffDays}d left`;

    return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Return a Tailwind text-color class based on how urgent the due date is. */
export function getDueDateColor(dateStr: string): string {
    const date = new Date(dateStr);
    const now = new Date();
    const diffMs = date.getTime() - now.getTime();
    const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

    if (diffDays < 0) return 'text-[var(--status-urgent)]';
    if (diffDays <= 1) return 'text-[var(--status-pending)]';
    return 'text-gray-500 opacity-60';
}

/** Check whether two Date objects represent the same calendar day. */
export function isSameDay(d1: Date, d2: Date): boolean {
    return (
        d1.getFullYear() === d2.getFullYear() &&
        d1.getMonth() === d2.getMonth() &&
        d1.getDate() === d2.getDate()
    );
}

/** Format a date/timestamp as a compact relative time string (e.g. "3h ago"). */
export function formatRelativeTime(date: Date): string {
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMs / 3600000);
    const diffDays = Math.floor(diffMs / 86400000);

    if (diffMins < 1) return 'Just now';
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffHours < 24) return `${diffHours}h ago`;
    if (diffDays < 7) return `${diffDays}d ago`;

    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
    });
}

/** Return the English ordinal suffix for a number (e.g. 1→"st", 2→"nd"). */
export function ordinal(n: number): string {
    const s = ['th', 'st', 'nd', 'rd'];
    const v = n % 100;
    return s[(v - 20) % 10] ?? s[v] ?? s[0];
}

/**
 * Format a Date object as a date-only string (YYYY-MM-DD) using local time.
 * Avoids timezone shift that occurs with Date.toISOString() (which uses UTC).
 */
export function formatDateOnly(date: Date): string {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
}

/**
 * Parse a date-only string (YYYY-MM-DD) or ISO datetime string into a local Date
 * without timezone shift. Returns a Date set to midnight local time for the given date.
 */
export function parseDateOnly(dateStr: string): Date {
    // Extract just the date portion (handles both "2026-03-17" and "2026-03-17T12:00:00.000Z")
    const datePart = dateStr.split('T')[0];
    const [year, month, day] = datePart.split('-').map(Number);
    return new Date(year, month - 1, day);
}
