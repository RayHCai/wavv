import type { Metadata } from 'next';
import ContactClient from './ContactClient';

export const metadata: Metadata = {
    title: 'Contact Us',
    description:
        'Get in touch with the Wavv team. Request a demo and see how AI-powered tax automation can transform your firm.',
    openGraph: {
        title: 'Contact Wavv',
        description:
            'Get in touch with the Wavv team. Request a demo and see how AI-powered tax automation can transform your firm.',
    },
};

export default function ContactPage() {
    return <ContactClient />;
}
