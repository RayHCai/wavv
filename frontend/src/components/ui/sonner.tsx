'use client';

import { Toaster as Sonner, ToasterProps as SonnerProps } from 'sonner';

interface ToasterProps extends Omit<SonnerProps, 'toastOptions'> {
    errorClassName?: string;
}

const Toaster = ({ errorClassName, ...props }: ToasterProps) => {
    return (
        <Sonner
            className="toaster group"
            closeButton
            toastOptions={{
                classNames: {
                    toast: 'group toast group-[.toaster]:bg-[var(--surface-raised)] group-[.toaster]:text-[var(--ink)] group-[.toaster]:border-[var(--border)] group-[.toaster]:shadow-lg',
                    description: 'group-[.toast]:text-[var(--ink-muted)]',
                    actionButton:
                        'group-[.toast]:bg-[var(--primary)] group-[.toast]:text-[#faf9f6]',
                    cancelButton:
                        'group-[.toast]:bg-[var(--surface-subtle)] group-[.toast]:text-[var(--ink-muted)]',
                    closeButton:
                        'group-[.toaster]:!bg-transparent group-[.toaster]:!border-none group-[.toaster]:!text-current group-[.toaster]:hover:!bg-[#1a1a1a]/5',
                    error:
                        errorClassName ||
                        'group-[.toaster]:!bg-[#fef2f2] group-[.toaster]:!text-[#b91c1c] group-[.toaster]:!border-[#fecaca]',
                },
            }}
            {...props}
        />
    );
};

export { Toaster };
export type { ToasterProps };
