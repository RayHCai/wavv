'use client';

import { Trash2, X, Pencil, Layers } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogFooter,
    DialogTrigger,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuTrigger,
    DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { Checkbox } from '@/components/ui/checkbox';
import type { CustomField, Section } from '@/lib/api';

export interface BulkActionsBarProps {
    selectedCount: number;
    sections: Section[];
    displayedFields: CustomField[];
    bulkMoveSectionOpen: boolean;
    setBulkMoveSectionOpen: (open: boolean) => void;
    bulkFieldOpen: boolean;
    setBulkFieldOpen: (open: boolean) => void;
    bulkFieldId: string | null;
    setBulkFieldId: (id: string | null) => void;
    bulkFieldValue: string;
    setBulkFieldValue: (value: string) => void;
    onDeselectAll: () => void;
    onBulkDelete: () => void;
    onBulkMoveSection: (sectionId: string | null) => void;
    onBulkSetField: () => void;
    onToggleAllTasks: (selected: boolean) => void;
}

export function BulkActionsBar({
    selectedCount,
    sections,
    displayedFields,
    bulkMoveSectionOpen,
    setBulkMoveSectionOpen,
    bulkFieldOpen,
    setBulkFieldOpen,
    bulkFieldId,
    setBulkFieldId,
    bulkFieldValue,
    setBulkFieldValue,
    onDeselectAll,
    onBulkDelete,
    onBulkMoveSection,
    onBulkSetField,
    onToggleAllTasks,
}: BulkActionsBarProps) {
    if (selectedCount === 0) return null;

    return (
        <div className="absolute inset-0 z-50 bg-[var(--accent-500)]/8 backdrop-blur-sm flex items-center justify-between px-4 border-b border-[#e4e4e7]">
            <div className="flex items-center gap-3">
                <Checkbox
                    checked={true}
                    onCheckedChange={() => onToggleAllTasks(false)}
                    aria-label="Deselect all"
                />
                <span className="text-[12px] font-medium text-[#1a1a2e]">
                    {selectedCount} selected
                </span>
            </div>
            <div className="flex items-center gap-2">
                {/* Move to Section */}
                {sections.length > 0 && (
                    <DropdownMenu
                        open={bulkMoveSectionOpen}
                        onOpenChange={setBulkMoveSectionOpen}
                    >
                        <DropdownMenuTrigger asChild>
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-[12px] gap-1.5 cursor-pointer"
                            >
                                <Layers className="h-3.5 w-3.5" />
                                Move to
                            </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="w-48">
                            <DropdownMenuLabel>
                                Move to Section
                            </DropdownMenuLabel>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                                onClick={() => onBulkMoveSection(null)}
                            >
                                No Section
                            </DropdownMenuItem>
                            {sections.map((s) => (
                                <DropdownMenuItem
                                    key={s.id}
                                    onClick={() => onBulkMoveSection(s.id)}
                                >
                                    {s.name}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}

                {/* Set Field Value */}
                {displayedFields.length > 0 && (
                    <Dialog
                        open={bulkFieldOpen}
                        onOpenChange={(open) => {
                            setBulkFieldOpen(open);
                            if (!open) {
                                setBulkFieldId(null);
                                setBulkFieldValue('');
                            }
                        }}
                    >
                        <DialogTrigger asChild>
                            <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-[12px] gap-1.5 cursor-pointer"
                                onClick={() => setBulkFieldOpen(true)}
                            >
                                <Pencil className="h-3.5 w-3.5" />
                                Set field
                            </Button>
                        </DialogTrigger>
                        <DialogContent className="sm:max-w-sm">
                            <DialogHeader>
                                <DialogTitle>
                                    Set field for {selectedCount} task
                                    {selectedCount !== 1 ? 's' : ''}
                                </DialogTitle>
                            </DialogHeader>
                            <div className="flex flex-col gap-3 py-2">
                                <div className="flex flex-col gap-1.5">
                                    <label className="text-sm font-medium">
                                        Field
                                    </label>
                                    <select
                                        className="border border-input rounded-md px-3 py-2 text-sm bg-background"
                                        value={bulkFieldId ?? ''}
                                        onChange={(e) => {
                                            setBulkFieldId(
                                                e.target.value || null,
                                            );
                                            setBulkFieldValue('');
                                        }}
                                    >
                                        <option value="">
                                            Select a field…
                                        </option>
                                        {displayedFields
                                            .filter(
                                                (f) =>
                                                    f.dataType === 'STRING' ||
                                                    f.dataType === 'NUMBER' ||
                                                    f.dataType === 'CUSTOM',
                                            )
                                            .map((f) => (
                                                <option key={f.id} value={f.id}>
                                                    {f.name}
                                                </option>
                                            ))}
                                    </select>
                                </div>
                                {bulkFieldId &&
                                    (() => {
                                        const field = displayedFields.find(
                                            (f) => f.id === bulkFieldId,
                                        );
                                        if (!field) return null;
                                        if (
                                            field.dataType === 'CUSTOM' &&
                                            (field.customOptions || []).length >
                                                0
                                        ) {
                                            return (
                                                <div className="flex flex-col gap-1.5">
                                                    <label className="text-sm font-medium">
                                                        Value
                                                    </label>
                                                    <select
                                                        className="border border-input rounded-md px-3 py-2 text-sm bg-background"
                                                        value={bulkFieldValue}
                                                        onChange={(e) =>
                                                            setBulkFieldValue(
                                                                e.target.value,
                                                            )
                                                        }
                                                    >
                                                        <option value="">
                                                            Select…
                                                        </option>
                                                        {(
                                                            field.customOptions ||
                                                            []
                                                        ).map((opt) => (
                                                            <option
                                                                key={opt}
                                                                value={opt}
                                                            >
                                                                {opt}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </div>
                                            );
                                        }
                                        return (
                                            <div className="flex flex-col gap-1.5">
                                                <label className="text-sm font-medium">
                                                    Value
                                                </label>
                                                <input
                                                    type={
                                                        field.dataType ===
                                                        'NUMBER'
                                                            ? 'number'
                                                            : 'text'
                                                    }
                                                    className="border border-input rounded-md px-3 py-2 text-sm bg-background"
                                                    value={bulkFieldValue}
                                                    onChange={(e) =>
                                                        setBulkFieldValue(
                                                            e.target.value,
                                                        )
                                                    }
                                                    placeholder="Enter value…"
                                                />
                                            </div>
                                        );
                                    })()}
                            </div>
                            <DialogFooter>
                                <Button
                                    variant="outline"
                                    onClick={() => setBulkFieldOpen(false)}
                                >
                                    Cancel
                                </Button>
                                <Button
                                    onClick={onBulkSetField}
                                    disabled={!bulkFieldId || !bulkFieldValue}
                                >
                                    Apply to {selectedCount} task
                                    {selectedCount !== 1 ? 's' : ''}
                                </Button>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>
                )}

                <Button
                    variant="ghost"
                    size="sm"
                    onClick={onBulkDelete}
                    className="h-7 text-[12px] text-destructive hover:text-destructive hover:bg-destructive/10 gap-1.5 cursor-pointer"
                >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                </Button>
                <div className="h-4 w-px bg-[#ebebeb] mx-1" />
                <Button
                    variant="ghost"
                    size="icon"
                    onClick={onDeselectAll}
                    className="h-7 w-7 text-[#a1a1aa] cursor-pointer"
                >
                    <X className="h-3.5 w-3.5" />
                </Button>
            </div>
        </div>
    );
}
