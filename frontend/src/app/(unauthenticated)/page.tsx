import type { Metadata } from 'next';
import HomeClient from './HomeClient';

export const metadata: Metadata = {
    title: 'WAVV',
    description:
        'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    openGraph: {
        title: 'WAVV',
        description:
            'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    },
};

export default function Home() {
    return <HomeClient />;
}
