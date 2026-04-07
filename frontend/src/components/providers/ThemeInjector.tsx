'use client';

import { useEffect } from 'react';
import { useTenantBranding } from '@/contexts/TenantBrandingContext';

// ── Color helpers ──

function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
    const cleaned = hex.replace('#', '');
    if (cleaned.length !== 6) return null;
    const num = parseInt(cleaned, 16);
    return {
        r: (num >> 16) & 255,
        g: (num >> 8) & 255,
        b: num & 255,
    };
}

function rgbToHex(r: number, g: number, b: number): string {
    const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
    return `#${[clamp(r), clamp(g), clamp(b)].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** Lighten a hex color by blending toward white. amount 0..1 */
function lighten(hex: string, amount: number): string {
    const rgb = hexToRgb(hex);
    if (!rgb) return hex;
    return rgbToHex(
        rgb.r + (255 - rgb.r) * amount,
        rgb.g + (255 - rgb.g) * amount,
        rgb.b + (255 - rgb.b) * amount,
    );
}

/** Return an rgba() string for a hex color at the given opacity */
function withOpacity(hex: string, opacity: number): string {
    const rgb = hexToRgb(hex);
    if (!rgb) return hex;
    return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${opacity})`;
}

// ── CSS variable names managed by this component ──

const BRAND_VARS = [
    '--accent',
    '--accent-light',
    '--accent-subtle',
    '--accent-hover',
    '--accent-row-hover',
    '--accent-foreground',
    '--sidebar-primary',
    '--sidebar-accent',
    '--sidebar-accent-foreground',
    '--sidebar-ring',
    '--ring',
] as const;

function applyBrandColor(color: string) {
    const el = document.documentElement.style;
    el.setProperty('--accent', color);
    el.setProperty('--accent-light', lighten(color, 0.15));
    el.setProperty('--accent-subtle', withOpacity(color, 0.08));
    el.setProperty('--accent-hover', withOpacity(color, 0.06));
    el.setProperty('--accent-row-hover', withOpacity(color, 0.025));
    el.setProperty('--accent-foreground', '#ffffff');

    // Sidebar variables that derive from accent
    el.setProperty('--sidebar-primary', color);
    el.setProperty('--sidebar-accent', withOpacity(color, 0.08));
    el.setProperty('--sidebar-accent-foreground', color);
    el.setProperty('--sidebar-ring', color);
    el.setProperty('--ring', color);
}

function removeBrandOverrides() {
    const el = document.documentElement.style;
    for (const v of BRAND_VARS) {
        el.removeProperty(v);
    }
}

/**
 * Reads tenant branding from context and injects CSS custom property overrides
 * onto the document root so the brand/accent colors cascade through the entire UI.
 *
 * Renders nothing — pure side-effect component.
 */
export function ThemeInjector() {
    const { brandColor, accentColor } = useTenantBranding();

    useEffect(() => {
        // Use accentColor if available, otherwise fall back to brandColor
        const color = accentColor ?? brandColor;

        if (color && hexToRgb(color)) {
            applyBrandColor(color);
        }

        return () => {
            removeBrandOverrides();
        };
    }, [brandColor, accentColor]);

    return null;
}
