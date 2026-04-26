'use client';

import { motion } from 'framer-motion';
import { EASING } from '@/lib/animation';

export interface NewsItem {
    id: string;
    source: string;
    timeAgo: string;
    title: string;
    summary?: string;
    affectsYou?: boolean;
    url?: string;
}

interface WorthKnowingSectionProps {
    items: NewsItem[];
    totalUpdates: number;
    affectsYouCount: number;
}

export function WorthKnowingSection({
    items,
    totalUpdates,
    affectsYouCount,
}: WorthKnowingSectionProps) {
    if (items.length === 0) return null;

    const featured = items[0];
    const secondary = items.slice(1);

    return (
        <motion.section
            id="worth-knowing"
            className="pb-10"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45, ease: EASING, delay: 0.3 }}
        >
            <div className="flex items-baseline justify-between gap-3 mb-4 flex-wrap">
                <h2 className="text-section text-gray-900">Worth knowing</h2>
                <span className="text-[13px] text-gray-500 shrink-0">
                    {totalUpdates} tax updates
                    {affectsYouCount > 0 &&
                        ` \u00B7 ${affectsYouCount} affects you`}
                </span>
            </div>

            {/* Featured card */}
            {featured && (
                <a
                    href={featured.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="block bg-white rounded-lg border border-gray-200 p-4 sm:p-5 mb-3 transition-shadow hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]"
                >
                    <div className="flex items-center gap-2 mb-2.5 flex-wrap">
                        <span className="text-[13px] font-medium text-gray-700">
                            {featured.source}
                        </span>
                        <span className="text-[12px] text-gray-400">
                            &middot; {featured.timeAgo}
                        </span>
                        {featured.affectsYou && (
                            <span className="inline-flex items-center rounded-sm px-1.5 py-0.5 text-[11px] font-medium bg-[#FCEAEA] text-[#B22424]">
                                Affects you
                            </span>
                        )}
                    </div>
                    <h3 className="font-serif text-[18px] sm:text-[22px] font-normal tracking-[-0.01em] leading-[1.25] text-gray-900 mb-2 break-words">
                        {featured.title}
                    </h3>
                    {featured.summary && (
                        <p className="text-[14px] text-gray-500 leading-relaxed">
                            {featured.summary}
                        </p>
                    )}
                </a>
            )}

            {/* Secondary cards grid */}
            {secondary.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {secondary.map((item) => (
                        <a
                            key={item.id}
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="block bg-white rounded-lg border border-gray-200 p-4 transition-shadow hover:shadow-[0_2px_16px_rgba(12,74,110,0.06)]"
                        >
                            <div className="flex items-center gap-2 mb-2">
                                <span className="text-[12px] font-medium text-gray-700">
                                    {item.source}
                                </span>
                                <span className="text-[11px] text-gray-400">
                                    &middot; {item.timeAgo}
                                </span>
                            </div>
                            <h4 className="text-[14px] font-medium text-gray-900 leading-snug">
                                {item.title}
                            </h4>
                        </a>
                    ))}
                </div>
            )}
        </motion.section>
    );
}
