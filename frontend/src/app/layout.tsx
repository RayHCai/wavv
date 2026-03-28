import { type Metadata } from 'next';
import { ClerkProvider } from '@clerk/nextjs';
import { Inter } from 'next/font/google';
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

export const metadata: Metadata = {
    title: 'Wavv - AI-Powered Tax Workspace',
    description: 'Integrated AI-powered workspace for tax professionals',
};

export default function RootLayout({
    children,
}: Readonly<{
    children: React.ReactNode;
}>) {
    return (
        <ClerkProvider>
            <html lang="en">
                <body className={`${inter.variable} antialiased`}>
                    {children}
                    <Toaster />
                    <Analytics />
                </body>
            </html>
        </ClerkProvider>
    );
}
