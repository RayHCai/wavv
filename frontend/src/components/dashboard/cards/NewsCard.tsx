'use client';

import React from 'react';
import { Newspaper, Scale, TrendingUp, Building2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';

interface NewsItem {
    id: string;
    title: string;
    subtitle: string;
    icon: React.ReactNode;
    dotColor: string;
}

const NEWS_ITEMS: NewsItem[] = [
    {
        id: 'irs-updates',
        title: 'IRS Updates',
        subtitle: 'Latest regulatory changes',
        icon: <Building2 className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#5e8ead]',
    },
    {
        id: 'tax-law',
        title: 'Tax Law Changes',
        subtitle: '2026 filing season updates',
        icon: <Scale className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#4caf50]',
    },
    {
        id: 'industry-news',
        title: 'Industry News',
        subtitle: 'Accounting & tax trends',
        icon: <Newspaper className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#b5880a]',
    },
    {
        id: 'market-updates',
        title: 'Market Updates',
        subtitle: 'Economic indicators & impact',
        icon: <TrendingUp className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#8494a4]',
    },
];

export function NewsCard({ className }: { className?: string }) {
    return (
        <div
            className={cn(
                'bg-dashboard-surface rounded-xl border border-dashboard-border',
                'overflow-hidden',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4.5 py-3 border-b border-dashboard-border">
                <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                    News
                </h2>
            </div>

            {/* News items list */}
            <div>
                {NEWS_ITEMS.map((item, index) => (
                    <React.Fragment key={item.id}>
                        <button
                            className={cn(
                                'flex items-center gap-2.5 w-full text-left px-4.5 py-2.5',
                                'transition-colors duration-150 cursor-pointer',
                                'hover:bg-accent-row-hover',
                            )}
                        >
                            {/* Icon */}
                            <div className="relative shrink-0">
                                <div className="w-7 h-7 rounded-lg bg-accent-subtle flex items-center justify-center text-(--accent)">
                                    {item.icon}
                                </div>
                            </div>

                            {/* Text */}
                            <div className="flex-1 min-w-0">
                                <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary truncate">
                                    {item.title}
                                </p>
                                <p className="font-sans text-[10px] font-normal text-dashboard-text-muted truncate">
                                    {item.subtitle}
                                </p>
                            </div>
                        </button>
                        {index < NEWS_ITEMS.length - 1 && (
                            <Separator className="bg-dashboard-border-light" />
                        )}
                    </React.Fragment>
                ))}
            </div>
        </div>
    );
}
