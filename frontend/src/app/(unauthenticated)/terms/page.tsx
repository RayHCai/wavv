import type { Metadata } from 'next';
import TermsClient from './TermsClient';

export const metadata: Metadata = {
    title: 'Terms of Service',
    description:
        'Review the terms of service for using WAVV, the AI-powered tax workspace for professionals.',
    openGraph: {
        title: 'Terms of Service | WAVV',
        description:
            'Review the terms of service for using WAVV, the AI-powered tax workspace for professionals.',
    },
};

export default function TermsPage() {
    return <TermsClient />;
}
