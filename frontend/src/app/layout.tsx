import { type Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { Inter, Source_Serif_4 } from 'next/font/google';
import { Analytics } from '@vercel/analytics/next';
import { Toaster } from '@/components/ui/sonner';
import './globals.css';

// ─── GLOBAL FONT CONFIG ───────────────────────────────────────────────────────
// Linear uses Inter as its primary font. Update --font-sans in globals.css to match.

const inter = Inter({
    variable: '--font-inter',
    subsets: ['latin'],
    weight: ['300', '400', '500', '600', '700'],
});

const sourceSerif4 = Source_Serif_4({
    variable: '--font-source-serif-4',
    subsets: ['latin'],
    weight: ['400', '600'],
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
                    className={`${inter.variable} ${sourceSerif4.variable} antialiased`}
                >
                    {children}
                    <Toaster />
                    <Analytics />
                </body>
            </html>
        </ClerkProvider>
    );
}
