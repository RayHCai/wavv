'use client';

import React from 'react';
import { Newspaper, Scale, TrendingUp, Building2 } from 'lucide-react';
import { cn } from '@/lib/utils';

interface NewsItem {
    id: string;
    title: string;
    subtitle: string;
    color: string;
    icon: React.ReactNode;
}

const NEWS_ITEMS: NewsItem[] = [
    {
        id: 'irs-updates',
        title: 'IRS Updates',
        subtitle: 'Latest regulatory changes',
        color: 'bg-blue-100 text-blue-700',
        icon: <Building2 className="w-4 h-4" />,
    },
    {
        id: 'tax-law',
        title: 'Tax Law Changes',
        subtitle: '2026 filing season updates',
        color: 'bg-emerald-100 text-emerald-700',
        icon: <Scale className="w-4 h-4" />,
    },
    {
        id: 'industry-news',
        title: 'Industry News',
        subtitle: 'Accounting & tax trends',
        color: 'bg-amber-100 text-amber-700',
        icon: <Newspaper className="w-4 h-4" />,
    },
    {
        id: 'market-updates',
        title: 'Market Updates',
        subtitle: 'Economic indicators & impact',
        color: 'bg-violet-100 text-violet-700',
        icon: <TrendingUp className="w-4 h-4" />,
    },
];

export function NewsCard({ className }: { className?: string }) {
    return (
        <div
            className={cn(
                'bg-[var(--dashboard-surface)] rounded-xl border border-[var(--dashboard-border)]',
                'overflow-hidden',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-3 border-b border-[var(--dashboard-border)]">
                <h2 className="text-[14px] font-semibold tracking-tight text-[var(--dashboard-text-primary)]">
                    News
                </h2>
            </div>

            {/* 2x2 Grid */}
            <div className="grid grid-cols-2 gap-3 p-4">
                {NEWS_ITEMS.map((item) => (
                    <button
                        key={item.id}
                        className={cn(
                            'flex items-start gap-3 p-3.5 rounded-lg',
                            'border border-[var(--dashboard-border)] bg-[var(--dashboard-surface)]',
                            'text-left cursor-pointer',
                            'transition-all duration-150',
                            'hover:bg-[var(--accent-hover)] hover:shadow-sm',
                        )}
                    >
                        <div
                            className={cn(
                                'flex items-center justify-center w-9 h-9 rounded-lg shrink-0',
                                item.color,
                            )}
                        >
                            {item.icon}
                        </div>
                        <div className="min-w-0">
                            <p className="text-[12px] font-medium text-[var(--dashboard-text-primary)] truncate">
                                {item.title}
                            </p>
                            <p className="text-[11px] text-[var(--dashboard-text-muted)] mt-0.5 truncate">
                                {item.subtitle}
                            </p>
                        </div>
                    </button>
                ))}
            </div>
        </div>
    );
}
