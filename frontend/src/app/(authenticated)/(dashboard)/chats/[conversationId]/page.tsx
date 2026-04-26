'use client';

import { use } from 'react';
import dynamic from 'next/dynamic';

const ExpandedChatView = dynamic(
    () =>
        import('@/components/chat/ExpandedChatView').then((mod) => ({
            default: mod.ExpandedChatView,
        })),
    { ssr: false },
);

export default function ChatPage({
    params,
}: {
    params: Promise<{ conversationId: string }>;
}) {
    const { conversationId } = use(params);
    return <ExpandedChatView conversationId={conversationId} />;
}
