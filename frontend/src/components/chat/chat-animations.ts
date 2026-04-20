import { type Transition } from 'framer-motion';

/** Smooth ease curve matching Apple/Claude feel */
const smoothEase = [0.25, 0.1, 0.25, 1.0] as const;

/** Phase entrance: each timeline section slides up + fades in */
export const phaseEntrance = {
    initial: { opacity: 0, y: 8 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0, y: -4 },
    transition: { duration: 0.25, ease: smoothEase } as Transition,
};

/** Whole turn slides up + fades into the chat */
export const turnEntrance = {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.3, ease: smoothEase } as Transition,
};

/** User message pop-in with subtle scale */
export const messagePop = {
    initial: { opacity: 0, scale: 0.95, y: 4 },
    animate: { opacity: 1, scale: 1, y: 0 },
    transition: { duration: 0.2, ease: smoothEase } as Transition,
};

export const collapseTransition: Transition = {
    duration: 0.3,
    ease: smoothEase,
};

/** For reduced motion: instant, no animation */
export const noMotion = {
    initial: { opacity: 1, y: 0 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0 },
    transition: { duration: 0 },
};
