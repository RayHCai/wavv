import type { Metadata } from 'next';
import PrivacyClient from './PrivacyClient';

export const metadata: Metadata = {
    title: 'Privacy Policy',
    description:
        'Learn how WAVV protects your data. Our privacy policy covers data collection, usage, and your rights as a user.',
    openGraph: {
        title: 'Privacy Policy | WAVV',
        description:
            'Learn how WAVV protects your data. Our privacy policy covers data collection, usage, and your rights as a user.',
    },
};

export default function PrivacyPage() {
    return <PrivacyClient />;
}
