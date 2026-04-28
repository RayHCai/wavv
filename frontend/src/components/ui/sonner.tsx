'use client';

import { Toaster as Sonner, ToasterProps as SonnerProps } from 'sonner';

interface ToasterProps extends Omit<SonnerProps, 'toastOptions'> {
    errorClassName?: string;
}

const Toaster = ({ errorClassName, ...props }: ToasterProps) => {
    return (
        <Sonner
            position="top-right"
            className="toaster group"
            closeButton
            toastOptions={{
                classNames: {
                    toast: 'group toast group-[.toaster]:bg-white group-[.toaster]:text-gray-900 group-[.toaster]:border-gray-200 group-[.toaster]:shadow-[var(--shadow-popover)] group-[.toaster]:rounded-md',
                    description: 'group-[.toast]:text-gray-500',
                    actionButton:
                        'group-[.toast]:bg-primary group-[.toast]:text-white',
                    cancelButton:
                        'group-[.toast]:bg-gray-50 group-[.toast]:text-gray-500',
                    closeButton:
                        'group-[.toaster]:!bg-gray-100 group-[.toaster]:!border group-[.toaster]:!border-gray-200 group-[.toaster]:!text-gray-500 group-[.toaster]:hover:!bg-gray-200 group-[.toaster]:!rounded-full group-[.toaster]:!right-2 group-[.toaster]:!top-2 group-[.toaster]:!left-auto group-[.toaster]:!transform-none',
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
