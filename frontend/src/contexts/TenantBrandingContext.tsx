'use client';

import {
    createContext,
    useContext,
    useState,
    useEffect,
    useCallback,
    useMemo,
    useRef,
    type ReactNode,
} from 'react';
import { useAuth } from '@clerk/nextjs';
import { useUser } from '@/contexts/UserContext';
import { brandingApi } from '@/lib/api';

export interface TenantBranding {
    logoUrl: string | null;
    brandColor: string | null;
    accentColor: string | null;
    organizationName: string;
    isLoading: boolean;
    refetchBranding: () => Promise<void>;
}

const TenantBrandingCtx = createContext<TenantBranding | null>(null);

export function TenantBrandingProvider({ children }: { children: ReactNode }) {
    const { user, isLoading: isUserLoading } = useUser();
    const { getToken } = useAuth();

    const [logoUrl, setLogoUrl] = useState<string | null>(null);
    const [brandColor, setBrandColor] = useState<string | null>(null);
    const [accentColor, setAccentColor] = useState<string | null>(null);
    const [isBrandingLoading, setIsBrandingLoading] = useState(true);

    // Use a ref so getToken is never a useCallback dependency (same pattern as UserContext)
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;

    const organizationId = user?.organizationId ?? null;

    const fetchBranding = useCallback(async () => {
        if (!organizationId) {
            setIsBrandingLoading(false);
            return;
        }

        try {
            setIsBrandingLoading(true);
            const token = await getTokenRef.current();
            if (!token) {
                setIsBrandingLoading(false);
                return;
            }

            const response = await brandingApi.getBranding(
                token,
                organizationId,
            );
            if (response.data) {
                setLogoUrl(response.data.logoUrl);
                setBrandColor(response.data.brandColor);
                setAccentColor(response.data.accentColor);
            }
        } catch (err) {
            console.error('Error fetching branding:', err);
        } finally {
            setIsBrandingLoading(false);
        }
    }, [organizationId]);

    // Fetch branding when organizationId becomes available
    useEffect(() => {
        fetchBranding();
    }, [fetchBranding]);

    const value = useMemo<TenantBranding>(
        () => ({
            logoUrl,
            brandColor,
            accentColor,
            organizationName: user?.organization?.name ?? '',
            isLoading: isUserLoading || isBrandingLoading,
            refetchBranding: fetchBranding,
        }),
        [
            logoUrl,
            brandColor,
            accentColor,
            user?.organization?.name,
            isUserLoading,
            isBrandingLoading,
            fetchBranding,
        ],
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
