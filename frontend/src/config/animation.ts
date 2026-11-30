/** Typewriter animation timings (LandingPage hero) */
export const TYPEWRITER = {
    /** Milliseconds per character when typing */
    TYPE_MS: 42,
    /** Milliseconds per character when erasing */
    BACKSPACE_MS: 26,
    /** Milliseconds to hold the completed word before erasing */
    HOLD_MS: 2200,
    /** Initial delay before the first character */
    INITIAL_DELAY_MS: 350,
    /** Pause after part1 finishes before starting part2 */
    PART1_DONE_DELAY_MS: 300,
    /** Pause after completion finishes before holding */
    COMPLETION_DONE_DELAY_MS: 50,
} as const;
