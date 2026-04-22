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
        dotColor: 'bg-[#0c4a6e]',
    },
    {
        id: 'tax-law',
        title: 'Tax Law Changes',
        subtitle: '2026 filing season updates',
        icon: <Scale className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#0d9488]',
    },
    {
        id: 'industry-news',
        title: 'Industry News',
        subtitle: 'Accounting & tax trends',
        icon: <Newspaper className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#0284c7]',
    },
    {
        id: 'market-updates',
        title: 'Market Updates',
        subtitle: 'Economic indicators & impact',
        icon: <TrendingUp className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#475569]',
    },
];

export function NewsCard({ className }: { className?: string }) {
    return (
        <div
            className={cn(
                'bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)]',
                'overflow-hidden shadow-sm',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-[color:var(--border)]">
                <h2 className="font-serif font-semibold tracking-[-0.02em] text-[14px] text-[color:var(--ink)]">
                    News
                </h2>
            </div>

            {/* News items list */}
            <div>
                {NEWS_ITEMS.map((item, index) => (
                    <React.Fragment key={item.id}>
                        <button
                            className={cn(
                                'flex items-center gap-2.5 w-full text-left px-4 py-2.5',
                                'transition-colors duration-150 cursor-pointer',
                                'hover:bg-[var(--surface-subtle)]',
                            )}
                        >
                            {/* Icon */}
                            <div className="relative shrink-0">
                                <div className="w-7 h-7 rounded-lg bg-[var(--surface-subtle)] flex items-center justify-center text-[color:var(--primary)]">
                                    {item.icon}
                                </div>
                            </div>

                            {/* Text */}
                            <div className="flex-1 min-w-0">
                                <p className="font-sans text-[13px] font-medium text-[color:var(--ink)] truncate">
                                    {item.title}
                                </p>
                                <p className="font-sans text-[11px] font-normal text-[color:var(--ink-muted)] truncate">
                                    {item.subtitle}
                                </p>
                            </div>

                            {/* Dot accent */}
                            <span
                                className={cn(
                                    'shrink-0 w-1.5 h-1.5 rounded-full',
                                    item.dotColor,
                                )}
                            />
                        </button>
                        {index < NEWS_ITEMS.length - 1 && (
                            <Separator className="bg-[color:var(--border-light)]" />
                        )}
                    </React.Fragment>
                ))}
            </div>
        </div>
    );
}
