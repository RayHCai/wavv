'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import { useUser } from '@/contexts/UserContext';

export interface TenantBranding {
    logoUrl: string | null;
    brandColor: string | null;
    accentColor: string | null;
    organizationName: string;
    isLoading: boolean;
}

const TenantBrandingCtx = createContext<TenantBranding | null>(null);

export function TenantBrandingProvider({ children }: { children: ReactNode }) {
    const { user, isLoading } = useUser();

    const value = useMemo<TenantBranding>(
        () => ({
            // TODO: Fetch logo URL from backend tenant branding API
            logoUrl: null,
            // TODO: Fetch brand color from backend tenant branding API
            brandColor: null,
            // TODO: Fetch accent color from backend tenant branding API
            accentColor: null,
            organizationName: user?.organization?.name ?? '',
            isLoading,
        }),
        [user?.organization?.name, isLoading],
    );

    return (
        <TenantBrandingCtx.Provider value={value}>
            {children}
        </TenantBrandingCtx.Provider>
    );
}

export function useTenantBranding(): TenantBranding {
    const ctx = useContext(TenantBrandingCtx);
    if (!ctx) {
        throw new Error(
            'useTenantBranding must be used within a TenantBrandingProvider',
        );
    }
    return ctx;
}
