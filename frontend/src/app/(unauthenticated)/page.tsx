import type { Metadata } from 'next';
import HomeClient from './HomeClient';

export const metadata: Metadata = {
    title: 'Wavv - AI-Powered Tax Workspace',
    description:
        'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    openGraph: {
        title: 'Wavv - AI-Powered Tax Workspace',
        description:
            'Streamline your tax workflow with intelligent automation. Wavv is the AI-powered workspace built for tax professionals.',
    },
};

export default function Home() {
    return <HomeClient />;
}
