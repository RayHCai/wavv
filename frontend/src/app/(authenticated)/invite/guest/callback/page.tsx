'use client';

import { Loader2 } from 'lucide-react';
import { useInviteCallback } from '@/hooks/useInviteCallback';

export default function GuestInviteCallbackPage() {
    const { error, statusMessage } = useInviteCallback({ type: 'guest' });

    return (
        <div className="min-h-screen bg-background flex flex-col items-center justify-center gap-3">
            {error ? (
                <div className="w-full max-w-sm px-4">
                    <div className="relative bg-card border border-border rounded-lg p-6 shadow-sm text-center">
                        <div className="text-destructive">
                            <p className="font-semibold">
                                Error accepting guest invitation
                            </p>
                            <p className="text-sm mt-1.5">{error}</p>
                        </div>
                        <p className="text-sm text-muted-foreground mt-3">
                            Redirecting...
                        </p>
                    </div>
                </div>
            ) : (
                <div className="w-full max-w-sm px-4">
                    <div className="relative bg-card border border-border rounded-lg p-6 shadow-sm text-center">
                        <Loader2 className="h-10 w-10 animate-spin text-primary mx-auto mb-4" />
                        <h2 className="text-xl font-semibold mb-2">
                            {statusMessage}
                        </h2>
                        <p className="text-muted-foreground text-sm">
                            Please wait while we set up your guest access
                        </p>
                    </div>
                </div>
            )}
        </div>
    );
}
