'use client';

import { UserProfile } from '@clerk/nextjs';
import { motion } from 'framer-motion';

const EASING = [0.22, 0.8, 0.26, 1] as const;

const clerkAppearance = {
    variables: {
        colorPrimary: '#0c4a6e',
        colorBackground: '#fafaf7',
        colorInputBackground: '#ffffff',
        colorInputText: '#1a1a18',
        colorText: '#1a1a18',
        colorTextSecondary: '#8a8578',
        colorTextOnPrimaryBackground: '#ffffff',
        colorDanger: '#b91c1c',
        colorSuccess: '#0d9488',
        colorWarning: '#b5880a',
        fontFamily: 'var(--font-geist-sans), system-ui, sans-serif',
        fontFamilyButtons: 'var(--font-geist-sans), system-ui, sans-serif',
        fontSize: '10px',
        borderRadius: '0.34rem',
        spacingUnit: '0.75rem',
    },
    elements: {
        rootBox: 'w-full h-full flex flex-col',
        card: 'shadow-none border-0 bg-transparent p-0 rounded-none w-full h-full flex flex-col',
        navbar: 'hidden',
        navbarMobileMenuButton: 'hidden',
        pageScrollBox: 'flex-1 overflow-y-auto p-0',
        header: 'hidden',
        profileSection:
            'bg-card rounded-lg border border-gray-200 p-4 mb-2 shadow-sm',
        profileSectionTitle:
            'text-[15px] font-medium text-gray-900 pb-2 mb-2 border-b border-[color:var(--gray-100)]',
        profileSectionContent: 'text-gray-800 text-[13px]',
        profileSectionPrimaryButton:
            'text-accent-500 hover:text-primary text-[13px] font-medium transition-colors',
        formButtonPrimary:
            'bg-primary hover:bg-primary/90 text-white shadow-sm hover:shadow-md transition-all rounded-md text-[13px] font-medium px-3 py-1.5',
        formButtonReset:
            'text-gray-500 hover:text-gray-900 text-[13px] transition-colors border border-gray-200 rounded-md px-3 py-1.5',
        formFieldLabel: 'text-gray-800 text-[12px] font-medium mb-1',
        formFieldInput:
            'border border-gray-200 bg-card rounded-md focus:border-primary focus:ring-2 focus:ring-[rgba(0,0,0,0.08)] text-gray-900 text-[13px] transition-all placeholder:text-gray-500',
        formFieldInputShowPasswordButton:
            'text-gray-500 hover:text-gray-900 transition-colors',
        formFieldErrorText: 'text-[color:var(--destructive)] text-[11px] mt-1',
        formFieldWarningText: 'text-[#b5880a] text-[11px] mt-1',
        formFieldSuccessText:
            'text-[color:var(--accent-teal)] text-[11px] mt-1',
        badge: 'bg-[rgba(12,74,110,0.07)] text-primary border border-[rgba(0,0,0,0.1)] rounded-md text-[11px] font-medium',
        avatarBox: 'border-2 border-gray-200 shadow-sm rounded-full',
        avatarImageActionsUpload:
            'text-accent-500 hover:text-primary transition-colors',
        dividerRow:
            'before:border-[color:var(--gray-100)] after:border-[color:var(--gray-100)]',
        identityPreviewText: 'text-gray-800 text-[13px]',
        identityPreviewEditButton:
            'text-accent-500 hover:text-primary transition-colors',
        accordionTriggerButton:
            'text-gray-900 hover:bg-gray-50 rounded-md transition-colors',
        menuList: 'border border-gray-200 shadow-md rounded-lg bg-card',
        menuItem: 'text-gray-800 hover:bg-gray-50 text-[13px] rounded-md',
        menuItemDestructive:
            'text-[color:var(--destructive)] hover:bg-[rgba(185,28,28,0.05)]',
        actionCard:
            'border border-gray-200 rounded-lg bg-card shadow-sm text-gray-800',
        alert: 'border border-gray-200 rounded-lg bg-gray-50 text-gray-800',
        alertText: 'text-gray-800 text-[13px]',
    },
};

export default function UserSettingsPage() {
    return (
        <div className="h-full w-full bg-background flex flex-col">
            {/* Header - Fixed */}
            <motion.header
                className="shrink-0 flex items-center px-5 py-3 bg-background/85 backdrop-blur-xl border-b border-gray-200"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.5, ease: EASING, delay: 0.15 }}
            >
                <div className="flex flex-col gap-1">
                    <h1 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900">
                        <span className="italic">Profile</span> Settings
                    </h1>
                    <p className="font-sans text-[11px] font-normal text-gray-500">
                        Manage your personal account settings
                    </p>
                </div>
            </motion.header>

            {/* Main Content Area - Fixed, no page scroll */}
            <motion.main
                className="flex-1 min-h-0 overflow-hidden px-6 py-4"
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
