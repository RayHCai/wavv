'use client';

import { use } from 'react';
import { ExpandedChatView } from '@/components/chat/ExpandedChatView';

export default function ChatPage({
    params,
}: {
    params: Promise<{ conversationId: string }>;
}) {
    const { conversationId } = use(params);
    return <ExpandedChatView conversationId={conversationId} />;
}
