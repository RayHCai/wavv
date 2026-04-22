'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useAdminAuth } from '@/contexts/AdminAuthContext';
import { Button } from '@/components/ui/button';
import { Building2, Server, LogOut } from 'lucide-react';

const NAV_LINKS = [
    {
        href: '/admin',
        label: 'Organizations',
        icon: Building2,
        match: (p: string) =>
            p === '/admin' || p.startsWith('/admin/organizations'),
    },
    {
        href: '/admin/system',
        label: 'System',
        icon: Server,
        match: (p: string) => p.startsWith('/admin/system'),
    },
];

export function AdminNav() {
    const { logout } = useAdminAuth();
    const pathname = usePathname();
    const router = useRouter();

    const handleLogout = () => {
        logout();
        router.replace('/admin/login');
    };

    return (
        <header className="sticky top-0 z-50 border-b border-[color:var(--border)] bg-[var(--paper-bg)]/95 backdrop-blur-sm">
            <div className="mx-auto flex h-14 max-w-7xl items-center justify-between px-6">
                <div className="flex items-center gap-6">
                    <span className="font-serif text-[20px] font-semibold tracking-[-0.02em] text-[color:var(--ink)]">
                        WAVV Admin
                    </span>
                    <nav className="flex items-center gap-1">
                        {NAV_LINKS.map((link) => (
                            <Link key={link.href} href={link.href}>
                                <Button
                                    variant={
                                        link.match(pathname || '')
                                            ? 'secondary'
                                            : 'ghost'
                                    }
                                    size="sm"
                                    className={`gap-2 ${
                                        link.match(pathname || '')
                                            ? 'bg-[var(--surface-subtle)] text-[color:var(--ink)]'
                                            : 'text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] hover:bg-[var(--surface-subtle)]'
                                    }`}
                                >
                                    <link.icon className="h-4 w-4" />
                                    {link.label}
                                </Button>
                            </Link>
                        ))}
                    </nav>
                </div>
                <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleLogout}
                    className="gap-2 text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] hover:bg-[var(--surface-subtle)]"
                >
                    <LogOut className="h-4 w-4" />
                    Logout
                </Button>
            </div>
        </header>
    );
}
