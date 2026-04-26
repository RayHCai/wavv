'use client';

import { useState, useEffect } from 'react';
import { cn } from '@/lib/utils';

interface NavItem {
    id: string;
    label: string;
    badge?: number;
}

const NAV_ITEMS: NavItem[] = [
    { id: 'up-next', label: 'Up next' },
    { id: 'your-tasks', label: 'Your tasks' },
    { id: 'day-ahead', label: 'The day ahead' },
    { id: 'worth-knowing', label: 'Worth knowing' },
];

export function OnThisPageNav() {
    const [activeSection, setActiveSection] = useState('up-next');

    useEffect(() => {
        const observer = new IntersectionObserver(
            (entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        setActiveSection(entry.target.id);
                    }
                }
            },
            { rootMargin: '-20% 0px -60% 0px' },
        );

        for (const item of NAV_ITEMS) {
            const el = document.getElementById(item.id);
            if (el) observer.observe(el);
        }

        return () => observer.disconnect();
    }, []);

    const handleClick = (id: string) => {
        const el = document.getElementById(id);
        if (el) {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    };

    return (
        <nav className="hidden xl:block sticky top-8">
            <span className="eyebrow text-gray-400 mb-3 block">
                ON THIS PAGE
            </span>
            <ul className="space-y-0.5">
                {NAV_ITEMS.map((item) => (
                    <li key={item.id}>
                        <button
                            onClick={() => handleClick(item.id)}
                            className={cn(
                                'flex items-center justify-between w-full text-left px-3 py-1.5 rounded-sm text-[13px] transition-colors',
                                activeSection === item.id
                                    ? 'text-gray-900 font-medium border-l-2 border-gray-900 rounded-none'
                                    : 'text-gray-500 hover:text-gray-700 border-l-2 border-transparent rounded-none',
                            )}
                        >
                            {item.label}
                        </button>
                    </li>
                ))}
            </ul>
        </nav>
    );
}
