import { type Transition } from 'framer-motion';

/** Phase entrance: each timeline section fades in with small translateY */
export const phaseEntrance = {
    initial: { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0 },
    transition: { duration: 0.2, ease: 'easeOut' } as Transition,
};

/** Whole turn fades into the chat with small translateY */
export const turnEntrance = {
    initial: { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.2, ease: 'easeOut' } as Transition,
};

/** User message entrance — simple fade, no scale */
export const messagePop = {
    initial: { opacity: 0, y: 4 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.2, ease: 'easeOut' } as Transition,
};

export const collapseTransition: Transition = {
    duration: 0.2,
    ease: 'easeOut',
};

/** For reduced motion: instant, no animation */
export const noMotion = {
    initial: { opacity: 1, y: 0 },
    animate: { opacity: 1, y: 0 },
    exit: { opacity: 0 },
    transition: { duration: 0 },
};
