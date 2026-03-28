'use client';

import { Copy, Download, ThumbsUp, ThumbsDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from '@/components/ui/tooltip';
import { Separator } from '@/components/ui/separator';
import { toast } from 'sonner';
import type { ChatMessageFeedback } from '@/lib/api';

interface ChatActionBarProps {
    content: string;
    className?: string;
    feedback?: ChatMessageFeedback;
    onFeedback?: (feedback: 'POSITIVE' | 'NEGATIVE') => void;
}

export function ChatActionBar({
    content,
    className,
    feedback,
    onFeedback,
}: ChatActionBarProps) {
    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(content);
            toast.success('Copied to clipboard');
        } catch (error) {
            console.error('Failed to copy:', error);
            toast.error('Failed to copy');
        }
    };

    const handleExport = () => {
        try {
            const blob = new Blob([content], { type: 'text/plain' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `chat-response-${Date.now()}.txt`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            toast.success('Response exported as TXT');
        } catch (error) {
            console.error('Failed to export:', error);
            toast.error('Failed to export');
        }
    };

    return (
        <TooltipProvider delayDuration={300}>
            <div className={`flex items-center gap-1 ${className || ''}`}>
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={handleCopy}
                            className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-all"
                        >
                            <Copy className="h-4 w-4" />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                        <p>Copy to clipboard</p>
                    </TooltipContent>
                </Tooltip>

                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={handleExport}
                            className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-muted/50 transition-all"
                        >
                            <Download className="h-4 w-4" />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top">
                        <p>Export as TXT</p>
                    </TooltipContent>
                </Tooltip>

                {onFeedback && (
                    <>
                        <Separator
                            orientation="vertical"
                            className="mx-1 h-4"
                        />
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => onFeedback('POSITIVE')}
                                    className={`h-8 w-8 rounded-lg transition-all ${
                                        feedback === 'POSITIVE'
                                            ? 'text-foreground bg-muted/50'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                                    }`}
                                >
                                    <ThumbsUp className="h-4 w-4" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                                <p>
                                    {feedback === 'POSITIVE'
                                        ? 'Remove rating'
                                        : 'Good response'}
                                </p>
                            </TooltipContent>
                        </Tooltip>

                        <Tooltip>
                            <TooltipTrigger asChild>
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    onClick={() => onFeedback('NEGATIVE')}
                                    className={`h-8 w-8 rounded-lg transition-all ${
                                        feedback === 'NEGATIVE'
                                            ? 'text-foreground bg-muted/50'
                                            : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
                                    }`}
                                >
                                    <ThumbsDown className="h-4 w-4" />
                                </Button>
                            </TooltipTrigger>
                            <TooltipContent side="top">
                                <p>
                                    {feedback === 'NEGATIVE'
                                        ? 'Remove rating'
                                        : 'Bad response'}
                                </p>
                            </TooltipContent>
                        </Tooltip>
                    </>
                )}
            </div>
        </TooltipProvider>
    );
}
