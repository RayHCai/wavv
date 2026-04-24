'use client';

import React from 'react';
import {
    Newspaper,
    Scale,
    TrendingUp,
    Building2,
    ExternalLink,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Separator } from '@/components/ui/separator';

interface NewsItem {
    id: string;
    title: string;
    subtitle: string;
    url: string;
    icon: React.ReactNode;
    dotColor: string;
}

const NEWS_ITEMS: NewsItem[] = [
    {
        id: 'irs-updates',
        title: 'IRS Newsroom',
        subtitle: 'Latest IRS news releases & updates',
        url: 'https://www.irs.gov/newsroom',
        icon: <Building2 className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#0c4a6e]',
    },
    {
        id: 'tax-law',
        title: 'Tax Policy Center',
        subtitle: 'Tax policy analysis & research',
        url: 'https://www.taxpolicycenter.org/taxvox',
        icon: <Scale className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#0d9488]',
    },
    {
        id: 'industry-news',
        title: 'Journal of Accountancy',
        subtitle: 'Accounting & tax industry news',
        url: 'https://www.journalofaccountancy.com/news.html',
        icon: <Newspaper className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#0284c7]',
    },
    {
        id: 'market-updates',
        title: 'Accounting Today',
        subtitle: 'Tax & accounting headlines',
        url: 'https://www.accountingtoday.com/tax',
        icon: <TrendingUp className="w-3.5 h-3.5" />,
        dotColor: 'bg-[#475569]',
    },
];

export function NewsCard({ className }: { className?: string }) {
    return (
        <div
            className={cn(
                'bg-card rounded-md border border-gray-200',
                'overflow-hidden shadow-sm',
                'transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]',
                className,
            )}
        >
            {/* Header */}
            <div className="flex items-center justify-between px-3 py-2.5 border-b border-gray-200">
                <h2 className="font-semibold tracking-[-0.02em] text-[11px] text-gray-900">
                    News
                </h2>
            </div>

            {/* News items list */}
            <div>
                {NEWS_ITEMS.map((item, index) => (
                    <React.Fragment key={item.id}>
                        <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className={cn(
                                'flex items-center gap-2.5 w-full text-left px-4 py-2.5',
                                'transition-colors duration-150 cursor-pointer',
                                'hover:bg-gray-50',
                            )}
                        >
                            {/* Icon */}
                            <div className="relative shrink-0">
                                <div className="w-7 h-7 rounded-md bg-gray-50 flex items-center justify-center text-primary">
                                    {item.icon}
                                </div>
                            </div>

                            {/* Text */}
                            <div className="flex-1 min-w-0">
                                <p className="font-sans text-[13px] font-medium text-gray-900 truncate">
                                    {item.title}
                                </p>
                                <p className="font-sans text-[11px] font-normal text-gray-500 truncate">
                                    {item.subtitle}
                                </p>
                            </div>

                            {/* External link icon */}
                            <ExternalLink className="shrink-0 w-3 h-3 text-gray-400" />
                        </a>
                        {index < NEWS_ITEMS.length - 1 && (
                            <Separator className="bg-[color:var(--gray-100)]" />
                        )}
                    </React.Fragment>
                ))}
            </div>
        </div>
    );
}
