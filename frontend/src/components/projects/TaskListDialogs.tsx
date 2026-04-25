'use client';

import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
} from '@/components/ui/dialog';
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import type { Task, CustomField } from '@/lib/api';

// ─── Bulk Delete Confirmation ─────────────────────────────────────────

export interface BulkDeleteDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    selectedCount: number;
    onConfirm: () => void;
}

export function BulkDeleteDialog({
    open,
    onOpenChange,
    selectedCount,
    onConfirm,
}: BulkDeleteDialogProps) {
    return (
        <AlertDialog open={open} onOpenChange={onOpenChange}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        Delete {selectedCount} task
                        {selectedCount !== 1 ? 's' : ''}?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        This will permanently delete {selectedCount} selected
                        task
                        {selectedCount !== 1 ? 's' : ''}. This action cannot be
                        undone.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction
                        onClick={onConfirm}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                        {`Delete ${selectedCount} task${selectedCount !== 1 ? 's' : ''}`}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

// ─── Delete Field Confirmation ────────────────────────────────────────

export interface DeleteFieldDialogProps {
    fieldToDelete: CustomField | null;
    isDeletingField: boolean;
    onOpenChange: (open: boolean) => void;
    onConfirm: () => void;
}

export function DeleteFieldDialog({
    fieldToDelete,
    isDeletingField,
    onOpenChange,
    onConfirm,
}: DeleteFieldDialogProps) {
    return (
        <AlertDialog
            open={!!fieldToDelete}
            onOpenChange={(open) => {
                if (!open) onOpenChange(false);
            }}
        >
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>
                        Delete &quot;{fieldToDelete?.name}&quot; field?
                    </AlertDialogTitle>
                    <AlertDialogDescription>
                        This will permanently delete the field and all its
                        values across every task. This action cannot be undone.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={isDeletingField}>
                        Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                        onClick={onConfirm}
                        disabled={isDeletingField}
                        className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                    >
                        {isDeletingField ? 'Deleting...' : 'Delete field'}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}

// ─── Save as Template Dialog ──────────────────────────────────────────

export interface SaveTemplateDialogProps {
    templateTask: Task | null;
    templateName: string;
    onOpenChange: (open: boolean) => void;
    onTemplateNameChange: (name: string) => void;
    onSave: () => void;
    onCancel: () => void;
}

export function SaveTemplateDialog({
    templateTask,
    templateName,
    onOpenChange,
    onTemplateNameChange,
    onSave,
    onCancel,
}: SaveTemplateDialogProps) {
    return (
        <Dialog
            open={!!templateTask}
            onOpenChange={(open) => {
                if (!open) onOpenChange(false);
            }}
        >
            <DialogContent className="sm:max-w-[300px]">
                <DialogHeader>
                    <DialogTitle>Save as Template</DialogTitle>
                </DialogHeader>
                <div className="py-3 space-y-3">
                    <p className="text-sm text-muted-foreground">
                        {(templateTask?.customFieldValues?.length ?? 0) > 0
                            ? `Saves ${templateTask?.customFieldValues?.filter((cfv) => cfv.value?.trim()).length ?? 0} custom field value(s) from "${templateTask?.name}".`
                            : `"${templateTask?.name}" has no custom field values — the template will be saved empty.`}
                    </p>
                    <input
                        type="text"
                        value={templateName}
                        onChange={(e) => onTemplateNameChange(e.target.value)}
                        placeholder="Template name..."
                        className="w-full px-3 py-2 text-sm border border-border rounded-md bg-background outline-none focus:ring-1 focus:ring-ring"
                        autoFocus
                        onKeyDown={(e) => {
                            if (e.key === 'Enter' && templateName.trim()) {
                                onSave();
                            }
                        }}
                    />
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onCancel}>
                        Cancel
                    </Button>
                    <Button disabled={!templateName.trim()} onClick={onSave}>
                        Save Template
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
