'use client';

import { UserProfile } from '@clerk/nextjs';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

const clerkAppearance = {
    variables: {
        colorPrimary: '#0c4a6e',
        colorBackground: '#f8f7f4',
        colorInputBackground: '#faf9f6',
        colorInputText: '#1a1a1a',
        colorText: '#1a1a1a',
        colorTextSecondary: '#6b7280',
        colorTextOnPrimaryBackground: '#faf9f6',
        colorDanger: '#b91c1c',
        colorSuccess: '#0d9488',
        colorWarning: '#b5880a',
        fontFamily: '"Inter", system-ui, sans-serif',
        fontFamilyButtons: '"Inter", system-ui, sans-serif',
        fontSize: '13px',
        borderRadius: '0.45rem',
        spacingUnit: '1rem',
    },
    elements: {
        rootBox: 'w-full h-full flex flex-col',
        card: 'shadow-none border-0 bg-transparent p-0 rounded-none w-full h-full flex flex-col',
        navbar: 'hidden',
        navbarMobileMenuButton: 'hidden',
        pageScrollBox: 'flex-1 overflow-y-auto p-0',
        header: 'hidden',
        profileSection:
            'bg-[var(--surface-raised)] rounded-lg border border-[color:var(--border)] p-5 mb-3 shadow-sm',
        profileSectionTitle:
            'text-[15px] font-medium text-[color:var(--ink)] pb-3 mb-3 border-b border-[color:var(--border-light)]',
        profileSectionContent: 'text-[color:var(--ink-soft)] text-[13px]',
        profileSectionPrimaryButton:
            'text-[color:var(--primary-light)] hover:text-[color:var(--primary)] text-[13px] font-medium transition-colors',
        formButtonPrimary:
            'bg-[var(--primary)] hover:bg-[var(--primary-hover)] text-[#faf9f6] shadow-sm hover:shadow-md transition-all rounded-md text-[13px] font-medium px-4 py-2',
        formButtonReset:
            'text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] text-[13px] transition-colors border border-[color:var(--border)] rounded-md px-4 py-2',
        formFieldLabel:
            'text-[color:var(--ink-soft)] text-[12px] font-medium mb-1',
        formFieldInput:
            'border border-[color:var(--border)] bg-[var(--surface-raised)] rounded-md focus:border-[var(--primary)] focus:ring-2 focus:ring-[rgba(12,74,110,0.15)] text-[color:var(--ink)] text-[13px] transition-all placeholder:text-[color:var(--ink-muted)]',
        formFieldInputShowPasswordButton:
            'text-[color:var(--ink-muted)] hover:text-[color:var(--ink)] transition-colors',
        formFieldErrorText: 'text-[color:var(--destructive)] text-[11px] mt-1',
        formFieldWarningText: 'text-[#b5880a] text-[11px] mt-1',
        formFieldSuccessText:
            'text-[color:var(--accent-teal)] text-[11px] mt-1',
        badge: 'bg-[rgba(12,74,110,0.07)] text-[color:var(--primary)] border border-[rgba(12,74,110,0.2)] rounded-md text-[11px] font-medium',
        avatarBox:
            'border-2 border-[color:var(--border)] shadow-sm rounded-full',
        avatarImageActionsUpload:
            'text-[color:var(--primary-light)] hover:text-[color:var(--primary)] transition-colors',
        dividerRow:
            'before:border-[color:var(--border-light)] after:border-[color:var(--border-light)]',
        identityPreviewText: 'text-[color:var(--ink-soft)] text-[13px]',
        identityPreviewEditButton:
            'text-[color:var(--primary-light)] hover:text-[color:var(--primary)] transition-colors',
        accordionTriggerButton:
            'text-[color:var(--ink)] hover:bg-[var(--surface-subtle)] rounded-md transition-colors',
        menuList:
            'border border-[color:var(--border)] shadow-md rounded-lg bg-[var(--surface-raised)]',
        menuItem:
            'text-[color:var(--ink-soft)] hover:bg-[var(--surface-subtle)] text-[13px] rounded-md',
        menuItemDestructive:
            'text-[color:var(--destructive)] hover:bg-[rgba(185,28,28,0.05)]',
        actionCard:
            'border border-[color:var(--border)] rounded-lg bg-[var(--surface-raised)] shadow-sm text-[color:var(--ink-soft)]',
        alert: 'border border-[color:var(--border)] rounded-lg bg-[var(--surface-subtle)] text-[color:var(--ink-soft)]',
        alertText: 'text-[color:var(--ink-soft)] text-[13px]',
    },
};

export default function UserSettingsPage() {
    return (
        <div className="h-full w-full bg-[var(--paper-bg)] flex flex-col">
            {/* Header - Fixed */}
            <motion.header
                className="shrink-0 flex items-center px-7 py-3.5 bg-[var(--paper-bg)]/85 backdrop-blur-xl border-b border-[color:var(--border)]"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
            >
                <div className="flex flex-col gap-1">
                    <h1 className="font-serif font-semibold tracking-[-0.02em] text-[20px] text-[color:var(--ink)]">
                        <span className="italic">Profile</span> Settings
                    </h1>
                    <p className="font-sans text-[11px] font-normal text-[color:var(--ink-muted)]">
                        Manage your personal account settings
                    </p>
                </div>
            </motion.header>

            {/* Main Content Area - Fixed, no page scroll */}
            <motion.main
                className="flex-1 min-h-0 overflow-hidden px-8 py-6"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.21 }}
            >
                {/* Force Clerk card to fill full width/height, overriding its internal max-width inline style */}
                <div className="h-full w-full [&_.cl-rootBox]:h-full [&_.cl-card]:max-w-none! [&_.cl-card]:h-full [&_.cl-cardBox]:h-full [&_.cl-cardBox]:max-w-none! [&_.cl-scrollBox]:h-full">
                    <UserProfile appearance={clerkAppearance} />
                </div>
            </motion.main>
        </div>
    );
}
