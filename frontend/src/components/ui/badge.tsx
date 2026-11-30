import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

const badgeVariants = cva(
    'inline-flex items-center rounded-sm border-none px-2 py-0.5 text-[11px] font-medium transition-colors focus:outline-none focus:ring-2 focus:ring-accent-500/25 focus:ring-offset-1',
    {
        variants: {
            variant: {
                default: 'bg-gray-100 text-gray-700',
                secondary: 'bg-gray-100 text-gray-600',
                destructive: 'bg-[#FCEAEA] text-[#B22424]',
                priority: 'bg-[#FCEAEA] text-[#B22424]',
                outline: 'text-gray-700 border border-gray-200 bg-transparent',
            },
        },
        defaultVariants: {
            variant: 'default',
        },
    },
);

export interface BadgeProps
    extends
        React.HTMLAttributes<HTMLDivElement>,
        VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
    return (
        <div className={cn(badgeVariants({ variant }), className)} {...props} />
    );
}

export { Badge, badgeVariants };
