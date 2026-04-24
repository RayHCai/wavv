import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { Slot } from 'radix-ui';

import { cn } from '@/lib/utils';

const buttonVariants = cva(
    "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-sm text-xs font-medium transition-colors duration-150 ease-out cursor-pointer disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 aria-invalid:border-destructive active:opacity-90",
    {
        variants: {
            variant: {
                default: 'bg-primary text-white hover:bg-primary/90',
                destructive:
                    'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20',
                outline:
                    'border border-gray-200 bg-transparent hover:bg-gray-100 text-gray-700',
                secondary: 'bg-gray-100 text-gray-700 hover:bg-gray-200/70',
                ghost: 'hover:bg-gray-100 text-gray-700',
                link: 'text-primary underline-offset-4 hover:underline',
            },
            size: {
                default: 'h-7 px-2 py-1.5 text-[10px] has-[>svg]:px-2.5',
                xs: "h-5 gap-0.5 rounded-sm px-1.5 text-[10px] has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
                sm: 'h-6 rounded-sm gap-1 px-1.5 text-[10px] has-[>svg]:px-1.5',
                lg: 'h-9 rounded-sm px-4 has-[>svg]:px-4',
                icon: 'size-7',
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
