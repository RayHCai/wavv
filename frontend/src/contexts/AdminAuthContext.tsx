'use client';

import React, {
    createContext,
    useContext,
    useState,
    useEffect,
    useCallback,
} from 'react';
import { adminDashboardApi } from '@/lib/api';

interface AdminAuthContextValue {
    isAuthenticated: boolean;
    isLoading: boolean;
    token: string | null;
    login: (password: string) => Promise<boolean>;
    logout: () => void;
}

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

const STORAGE_KEY = 'wavv-admin-token';

function getTokenExpiry(raw: string): number | null {
    try {
        const [encoded] = raw.split('.');
        if (!encoded) return null;
        const payload = JSON.parse(
            atob(encoded.replace(/-/g, '+').replace(/_/g, '/')),
        );
        return typeof payload.exp === 'number' ? payload.exp : null;
    } catch {
        return null;
    }
}

function isTokenExpired(raw: string): boolean {
    const exp = getTokenExpiry(raw);
    return exp === null || exp < Date.now();
}

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
    const [token, setToken] = useState<string | null>(null);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        const stored = localStorage.getItem(STORAGE_KEY);
        if (stored && !isTokenExpired(stored)) {
            setToken(stored);
        } else if (stored) {
            localStorage.removeItem(STORAGE_KEY);
        }
        setIsLoading(false);
    }, []);

    const login = useCallback(async (password: string): Promise<boolean> => {
        try {
            const res = await adminDashboardApi.login(password);
            if (res.success && res.data?.token) {
                localStorage.setItem(STORAGE_KEY, res.data.token);
                setToken(res.data.token);
                return true;
            }
            return false;
        } catch {
            return false;
        }
    }, []);

    const logout = useCallback(() => {
        localStorage.removeItem(STORAGE_KEY);
        setToken(null);
    }, []);

    // Auto-logout when token expires mid-session
    useEffect(() => {
        if (!token) return;
        const exp = getTokenExpiry(token);
        if (!exp) return;
        const ms = exp - Date.now();
        if (ms <= 0) {
            logout();
            return;
        }
        const timer = setTimeout(logout, ms);
        return () => clearTimeout(timer);
    }, [token, logout]);

    return (
        <AdminAuthContext.Provider
            value={{
                isAuthenticated: !!token,
                isLoading,
                token,
                login,
                logout,
            }}
        >
            {children}
        </AdminAuthContext.Provider>
    );
}

export function useAdminAuth() {
    const ctx = useContext(AdminAuthContext);
    if (!ctx) {
        throw new Error('useAdminAuth must be used within AdminAuthProvider');
    }
    return ctx;
}
