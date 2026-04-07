'use client';

import {
    createContext,
    useContext,
    useState,
    useEffect,
    useCallback,
    useMemo,
    type ReactNode,
} from 'react';

const STORAGE_KEY = 'wavv_impersonate_org';

interface ImpersonationState {
    isImpersonating: boolean;
    impersonatedOrgId: string | null;
    impersonatedOrgName: string | null;
    startImpersonation: (orgId: string, orgName: string) => void;
    stopImpersonation: () => void;
}

const ImpersonationCtx = createContext<ImpersonationState | null>(null);

interface StoredImpersonation {
    orgId: string;
    orgName: string;
}

export function ImpersonationProvider({ children }: { children: ReactNode }) {
    const [impersonatedOrgId, setImpersonatedOrgId] = useState<string | null>(
        null,
    );
    const [impersonatedOrgName, setImpersonatedOrgName] = useState<
        string | null
    >(null);

    // Restore from sessionStorage on mount
    useEffect(() => {
        try {
            const stored = sessionStorage.getItem(STORAGE_KEY);
            if (stored) {
                const parsed: StoredImpersonation = JSON.parse(stored);
                setImpersonatedOrgId(parsed.orgId);
                setImpersonatedOrgName(parsed.orgName);
            }
        } catch {
            // Ignore parse errors
        }
    }, []);

    const startImpersonation = useCallback((orgId: string, orgName: string) => {
        const data: StoredImpersonation = { orgId, orgName };
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(data));
        setImpersonatedOrgId(orgId);
        setImpersonatedOrgName(orgName);
    }, []);

    const stopImpersonation = useCallback(() => {
        sessionStorage.removeItem(STORAGE_KEY);
        setImpersonatedOrgId(null);
        setImpersonatedOrgName(null);
    }, []);

    const value = useMemo<ImpersonationState>(
        () => ({
            isImpersonating: impersonatedOrgId !== null,
            impersonatedOrgId,
            impersonatedOrgName,
            startImpersonation,
            stopImpersonation,
        }),
        [
            impersonatedOrgId,
            impersonatedOrgName,
            startImpersonation,
            stopImpersonation,
        ],
    );

    return (
        <ImpersonationCtx.Provider value={value}>
            {children}
        </ImpersonationCtx.Provider>
    );
}

export function useImpersonation(): ImpersonationState {
    const ctx = useContext(ImpersonationCtx);
    if (!ctx) {
        throw new Error(
            'useImpersonation must be used within an ImpersonationProvider',
        );
    }
    return ctx;
}
