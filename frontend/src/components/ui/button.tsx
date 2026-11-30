import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-[13px] font-medium transition-colors duration-150 ease-out cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-accent-500/25 focus-visible:ring-offset-1 aria-invalid:ring-destructive/20 aria-invalid:border-destructive active:opacity-90",
    {
        variants: {
            variant: {
                default: 'bg-gray-900 text-white hover:bg-gray-800',
                destructive:
                    'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20',
                outline:
                    'border border-gray-200 bg-white text-gray-800 hover:bg-gray-100',
                secondary: 'bg-gray-100 text-gray-700 hover:bg-gray-200/70',
                ghost: 'hover:bg-gray-100 text-gray-700',
                link: 'text-accent-600 underline-offset-4 hover:underline',
            },
            size: {
                default: 'h-8 px-3 has-[>svg]:px-3',
                xs: "h-5 gap-0.5 rounded-sm px-1.5 text-[11px] has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
                sm: 'h-7 rounded-sm gap-1 px-2 text-[12px] has-[>svg]:px-2',
                lg: 'h-9 rounded-sm px-4 has-[>svg]:px-4',
                icon: 'size-8',
                'icon-xs':
                    "size-5 rounded-sm [&_svg:not([class*='size-'])]:size-3",
                'icon-sm': 'size-7',
                'icon-lg': 'size-9',
            },
        },
        defaultVariants: {
            variant: 'default',
            size: 'default',
        },
    },
);

function Button({
    className,
    variant = 'default',
    size = 'default',
    asChild = false,
    ...props
}: React.ComponentProps<'button'> &
    VariantProps<typeof buttonVariants> & {
        asChild?: boolean;
    }) {
    const Comp = asChild ? Slot.Root : 'button';

    return (
        <Comp
            data-slot="button"
            data-variant={variant}
            data-size={size}
            className={cn(buttonVariants({ variant, size, className }))}
            {...props}
        />
    );
}

export { Button, buttonVariants };
