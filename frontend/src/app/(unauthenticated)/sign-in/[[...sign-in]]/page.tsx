import type { Metadata } from 'next';
import SignInClient from './SignInClient';

export const metadata: Metadata = {
    title: 'Sign In',
    description:
        'Sign in to your WAVV account to access your AI-powered tax workspace.',
    openGraph: {
        title: 'Sign In | WAVV',
        description:
            'Sign in to your WAVV account to access your AI-powered tax workspace.',
    },
};

export default function SignInPage() {
    return <SignInClient />;
}
