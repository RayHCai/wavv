'use client';

import { useState } from 'react';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';

interface ConfirmDeleteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title: string;
    description: string;
    confirmValue: string;
    onConfirm: () => void | Promise<void>;
    isDeleting: boolean;
    deleteLabel?: string;
}

export function ConfirmDeleteDialog({
    open,
    onOpenChange,
    title,
    description,
    confirmValue,
    onConfirm,
    isDeleting,
    deleteLabel = 'Delete',
}: ConfirmDeleteDialogProps) {
    const [confirmation, setConfirmation] = useState('');

    const handleOpenChange = (nextOpen: boolean) => {
        if (!nextOpen) setConfirmation('');
        onOpenChange(nextOpen);
    };

    return (
        <Dialog open={open} onOpenChange={handleOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>{description}</DialogDescription>
                </DialogHeader>
                <div className="py-3 space-y-3">
                    <Label>
                        Type <span className="font-bold">{confirmValue}</span>{' '}
                        to confirm
                    </Label>
                    <Input
                        value={confirmation}
                        onChange={(e) => setConfirmation(e.target.value)}
                        placeholder={`Enter ${title.toLowerCase().includes('workspace') ? 'workspace' : 'name'} to confirm`}
                        autoFocus
                    />
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        onClick={() => handleOpenChange(false)}
                        disabled={isDeleting}
                    >
                        Cancel
                    </Button>
                    <Button
                        variant="destructive"
                        onClick={onConfirm}
                        disabled={isDeleting || confirmation !== confirmValue}
                    >
                        {isDeleting ? 'Deleting...' : deleteLabel}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
