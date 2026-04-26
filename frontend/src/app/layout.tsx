import { type Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { Fraunces } from 'next/font/google';
import { GeistSans } from 'geist/font/sans';
import { GeistMono } from 'geist/font/mono';
import { Analytics } from '@vercel/analytics/next';
import { Toaster } from '@/components/ui/sonner';
import './globals.css';

// ─── GLOBAL FONT CONFIG ───────────────────────────────────────────────────────
// Three families, three jobs:
//   Serif  (Fraunces)    — editorial headlines, greetings, display
//   Sans   (Geist Sans)  — body, UI, navigation, labels
//   Mono   (Geist Mono)  — times, durations, data, codes

const fraunces = Fraunces({
    variable: '--font-fraunces',
    subsets: ['latin'],
    weight: ['300', '400', '500', '600', '700'],
});

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://wavv.app';

export const metadata: Metadata = {
    title: {
        default: 'Wavv - AI-Powered Tax Workspace',
        template: '%s | Wavv',
    },
    description:
        'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    metadataBase: new URL(SITE_URL),
    openGraph: {
        type: 'website',
        locale: 'en_US',
        url: SITE_URL,
        siteName: 'Wavv',
        title: 'Wavv - AI-Powered Tax Workspace',
        description:
            'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    },
    twitter: {
        card: 'summary_large_image',
        title: 'Wavv - AI-Powered Tax Workspace',
        description:
            'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    },
    robots: {
        index: true,
        follow: true,
        googleBot: {
            index: true,
            follow: true,
            'max-video-preview': -1,
            'max-image-preview': 'large',
            'max-snippet': -1,
        },
    },
};

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    return (
        <ClerkProvider>
            <html lang="en">
                <body
                    className={`${GeistSans.variable} ${GeistMono.variable} ${fraunces.variable} antialiased`}
                >
                    {children}
                    <Toaster />
                    <Analytics />
                </body>
            </html>
        </ClerkProvider>
    );
}
