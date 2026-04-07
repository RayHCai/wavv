'use client';

import { useState } from 'react';
import { useAuth } from '@clerk/nextjs';
import { adminApi } from '@/lib/api';
import { toast } from 'sonner';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Loader2 } from 'lucide-react';

interface CreateOrganizationDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onCreated: () => void;
}

export function CreateOrganizationDialog({
    open,
    onOpenChange,
    onCreated,
}: CreateOrganizationDialogProps) {
    const { getToken } = useAuth();
    const [name, setName] = useState('');
    const [isCreating, setIsCreating] = useState(false);

    const handleCreate = async () => {
        if (!name.trim()) return;
        try {
            setIsCreating(true);
            const token = await getToken();
            if (!token) return;
            const res = await adminApi.createOrganization(token, {
                name: name.trim(),
            });
            if (res.success) {
                toast.success('Organization created');
                setName('');
                onOpenChange(false);
                onCreated();
            } else {
                toast.error(
                    res.error?.message || 'Failed to create organization',
                );
            }
        } catch {
            toast.error('Failed to create organization');
        } finally {
            setIsCreating(false);
        }
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-[400px] bg-dashboard-surface border-dashboard-border">
                <DialogHeader>
                    <DialogTitle className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                        New Organization
                    </DialogTitle>
                </DialogHeader>
                <div className="py-3">
                    <label className="text-[12px] text-dashboard-text-muted block mb-1.5">
                        Organization Name
                    </label>
                    <Input
                        placeholder="Enter organization name"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && name.trim())
                                handleCreate();
                        }}
                        className="text-[12px] border-dashboard-border text-dashboard-text-body"
                        autoFocus
                    />
                </div>
                <DialogFooter>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onOpenChange(false)}
                        className="text-[12px] border-dashboard-border text-dashboard-text-body"
                    >
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        onClick={handleCreate}
                        disabled={!name.trim() || isCreating}
                        className="text-[12px]"
                    >
                        {isCreating && (
                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                        )}
                        Create
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
