'use client';

import { Plus } from 'lucide-react';
import {
    Popover,
    PopoverContent,
    PopoverTrigger,
} from '@/components/ui/popover';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { DataType } from '@/lib/api';
import { FIELD_TYPES } from './TaskListTypes';

export interface FieldCreationPopoverProps {
    isCreatingField: boolean;
    fieldName: string;
    fieldType: DataType;
    showRoleSelection: boolean;
    roleName: string;
    selectedApprovalRole: string;
    isSubmitting: boolean;
    onOpenChange: (open: boolean) => void;
    onFieldNameChange: (name: string) => void;
    onFieldTypeSelect: (type: DataType) => void;
    onCreateField: (typeOverride?: DataType) => void;
    onCancel: () => void;
    onRoleNameChange: (name: string) => void;
    onApprovalRoleSelect: (role: string) => void;
}

export function FieldCreationPopover({
    isCreatingField,
    fieldName,
    fieldType,
    showRoleSelection,
    roleName,
    selectedApprovalRole,
    isSubmitting,
    onOpenChange,
    onFieldNameChange,
    onFieldTypeSelect,
    onCreateField,
    onCancel,
    onRoleNameChange,
    onApprovalRoleSelect,
}: FieldCreationPopoverProps) {
    return (
        <div className="w-[150px] shrink-0 px-2 py-1 bg-white border-r border-[#e4e4e7]">
            <Popover open={isCreatingField} onOpenChange={onOpenChange}>
                <PopoverTrigger asChild>
                    <Button
                        variant="ghost"
                        size="sm"
                        className="w-full justify-start text-[#a1a1aa] hover:text-[#1a1a2e]"
                    >
                        <Plus className="h-4 w-4 mr-2" />
                        New field
                    </Button>
                </PopoverTrigger>
                <PopoverContent
                    className="w-auto p-3"
                    align="start"
                    sideOffset={5}
                    collisionPadding={20}
                    onOpenAutoFocus={(e) => e.preventDefault()}
                >
                    {!showRoleSelection ? (
                        <div className="space-y-2">
                            <input
                                type="text"
                                value={fieldName}
                                onChange={(e) =>
                                    onFieldNameChange(e.target.value)
                                }
                                placeholder="Type property name..."
                                className="w-full px-2 py-1.5 text-sm border border-border rounded-md bg-background outline-none focus:outline-none focus-visible:outline-none focus:ring-0 focus:border-ring"
                                autoFocus
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter' && fieldName.trim()) {
                                        onCreateField(fieldType);
                                    }
                                    if (e.key === 'Escape') {
                                        onCancel();
                                    }
                                }}
                            />
                            <div className="flex gap-1">
                                {FIELD_TYPES.map((type) => {
                                    const Icon = type.icon;
                                    return (
                                        <button
                                            key={type.value}
                                            onClick={() =>
                                                onFieldTypeSelect(type.value)
                                            }
                                            className={cn(
                                                'flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-sm hover:bg-muted transition-colors cursor-pointer whitespace-nowrap',
                                                fieldType === type.value &&
                                                    'bg-muted',
                                            )}
                                        >
                                            <Icon className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                            {type.label}
                                        </button>
                                    );
                                })}
                            </div>
                            <div className="flex gap-2 pt-1">
                                <Button
                                    size="sm"
                                    onClick={() => onCreateField(fieldType)}
                                    disabled={!fieldName.trim() || isSubmitting}
                                    className="flex-1 cursor-pointer"
                                >
                                    {isSubmitting ? 'Creating...' : 'Create'}
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={onCancel}
                                    disabled={isSubmitting}
                                    className="cursor-pointer"
                                >
                                    Cancel
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3 w-48">
                            <div>
                                <Label htmlFor="role-name" className="text-xs">
                                    Display label
                                </Label>
                                <p className="text-xs text-muted-foreground mt-0.5 mb-1.5">
                                    e.g. &quot;Preparer&quot;,
                                    &quot;Reviewer&quot;, &quot;Manager&quot;
                                </p>
                                <input
                                    id="role-name"
                                    type="text"
                                    value={roleName}
                                    onChange={(e) =>
                                        onRoleNameChange(e.target.value)
                                    }
                                    placeholder="Label..."
                                    className="w-full px-2 py-1.5 text-sm border border-border rounded-md bg-background outline-none focus:ring-0 focus:border-ring"
                                    autoFocus
                                    onKeyDown={(e) => {
                                        if (
                                            e.key === 'Enter' &&
                                            roleName.trim()
                                        ) {
                                            onCreateField('USER');
                                        }
                                        if (e.key === 'Escape') {
                                            onCancel();
                                        }
                                    }}
                                />
                            </div>
                            <div>
                                <Label className="text-xs">Select role</Label>
                                <div className="flex flex-col gap-1.5 mt-1.5">
                                    {(
                                        [
                                            {
                                                value: 'PREPARER',
                                                label: 'Preparer',
                                            },
                                            {
                                                value: 'REVIEWER_1',
                                                label: '1st-level Reviewer',
                                            },
                                            {
                                                value: 'REVIEWER_2',
                                                label: '2nd-level Reviewer',
                                            },
                                        ] as const
                                    ).map((opt) => (
                                        <button
                                            key={opt.value}
                                            type="button"
                                            onClick={() => {
                                                onApprovalRoleSelect(opt.value);
                                                if (!roleName.trim()) {
                                                    onRoleNameChange(opt.label);
                                                }
                                            }}
                                            className={`px-2.5 py-1.5 text-xs text-left rounded-md border transition-colors cursor-pointer ${
                                                selectedApprovalRole ===
                                                opt.value
                                                    ? 'bg-primary text-primary-foreground border-primary'
                                                    : 'bg-background text-muted-foreground border-border hover:border-ring'
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <div className="flex gap-2 pt-1">
                                <Button
                                    size="sm"
                                    onClick={() => onCreateField('USER')}
                                    disabled={!roleName.trim() || isSubmitting}
                                    className="flex-1"
                                >
                                    {isSubmitting ? 'Creating...' : 'Create'}
                                </Button>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    onClick={onCancel}
                                    disabled={isSubmitting}
                                >
                                    Back
                                </Button>
                            </div>
                        </div>
                    )}
                </PopoverContent>
            </Popover>
        </div>
    );
}
