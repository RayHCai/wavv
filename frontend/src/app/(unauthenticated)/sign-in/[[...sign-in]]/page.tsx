import type { Metadata } from 'next';
import SignInClient from './SignInClient';

export const metadata: Metadata = {
    title: 'Sign In',
    description:
        'Sign in to your Wavv account to access your AI-powered tax workspace.',
    openGraph: {
        title: 'Sign In | Wavv',
        description:
            'Sign in to your Wavv account to access your AI-powered tax workspace.',
    },
};

export default function SignInPage() {
    return <SignInClient />;
}
