import type { Metadata } from 'next';
import HomeClient from './HomeClient';

export const metadata: Metadata = {
    title: { absolute: 'WAVV' },
    description:
        'Streamline your tax workflow with intelligent automation. WAVV is the AI-powered workspace built for tax professionals.',
    openGraph: {
        title: 'WAVV',
        description:
            'Streamline your tax workflow with intelligent automation. WAVV is the AI-powered workspace built for tax professionals.',
    },
};

export default function Home() {
    return <HomeClient />;
}
