'use client';

import { useImpersonation } from '@/contexts/ImpersonationContext';

export function ImpersonationBanner() {
    const { isImpersonating, impersonatedOrgName, stopImpersonation } =
        useImpersonation();

    if (!isImpersonating) return null;

    return (
        <div className="fixed top-0 left-0 right-0 z-50 h-8 bg-amber-500 text-white flex items-center justify-between px-4 text-[12px] font-medium">
            <span>Viewing as {impersonatedOrgName}</span>
            <button
                onClick={stopImpersonation}
                className="text-white/80 hover:text-white text-[11px] underline cursor-pointer"
            >
                Exit
            </button>
        </div>
    );
}
