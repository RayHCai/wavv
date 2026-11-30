'use client';

import { useState, useEffect } from 'react';
import {
    DndContext,
    closestCenter,
    PointerSensor,
    KeyboardSensor,
    useSensor,
    useSensors,
    DragEndEvent,
} from '@dnd-kit/core';
import {
    SortableContext,
    sortableKeyboardCoordinates,
    verticalListSortingStrategy,
    useSortable,
    arrayMove,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, X, GitBranch, Plus } from 'lucide-react';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { toast } from 'sonner';
import { useAuth } from '@clerk/nextjs';
import {
    type CustomField,
    type ApprovalWorkflowStep,
    approvalApi,
} from '@/lib/api';
import { cn } from '@/lib/utils';

// ── Hard-coded first three levels ─────────────────────────────────────────────
const FIXED_LEVELS: { label: string; type: 'PREPARER' | 'REVIEWER' }[] = [
    { label: 'Preparer', type: 'PREPARER' },
    { label: 'L1 Reviewer', type: 'REVIEWER' },
    { label: 'L2 Reviewer', type: 'REVIEWER' },
];

interface StepEntry {
    localId: string;
    customFieldId: string;
    fieldName: string;
    type: 'PREPARER' | 'REVIEWER';
}

function roleBadgeClass(type: 'PREPARER' | 'REVIEWER') {
    return type === 'PREPARER'
        ? 'bg-violet-100 text-violet-700 border-violet-200'
        : 'bg-blue-100 text-blue-700 border-blue-200';
}

// ── Sortable row (extra levels only) ──────────────────────────────────────────
function SortableStep({
    step,
    index,
    onRemove,
}: {
    step: StepEntry;
    index: number;
    onRemove: (localId: string) => void;
}) {
    const {
        attributes,
        listeners,
        setNodeRef,
        transform,
        transition,
        isDragging,
    } = useSortable({ id: step.localId });

    const style = {
        transform: CSS.Translate.toString(transform),
        transition,
    };

    return (
        <div
            ref={setNodeRef}
            style={style}
            className={cn(
                'flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border/40 bg-background/60',
                isDragging && 'opacity-50 shadow-lg',
            )}
        >
            <button
                className="shrink-0 cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground focus:outline-none"
                {...attributes}
                {...listeners}
                aria-label="Drag to reorder"
            >
                <GripVertical className="w-4 h-4" />
            </button>

            <span className="shrink-0 w-5 h-5 rounded-full bg-muted flex items-center justify-center text-[10px] font-semibold text-muted-foreground">
                {FIXED_LEVELS.length + index + 1}
            </span>

            <Badge
                variant="outline"
                className={cn(
                    'text-[10px] px-1.5 py-0 shrink-0',
                    roleBadgeClass(step.type),
                )}
            >
                Reviewer
            </Badge>

            <span className="flex-1 text-sm truncate">{step.fieldName}</span>

            <button
                onClick={() => onRemove(step.localId)}
                className="shrink-0 text-muted-foreground hover:text-destructive transition-colors focus:outline-none"
                aria-label={`Remove ${step.fieldName}`}
            >
                <X className="w-3.5 h-3.5" />
            </button>
        </div>
    );
}

// ── Fixed level row ────────────────────────────────────────────────────────────
function FixedLevelRow({
    index,
    label,
    type,
    value,
    options,
    onChange,
}: {
    index: number;
    label: string;
    type: 'PREPARER' | 'REVIEWER';
    value: string;
    options: CustomField[];
    onChange: (fieldId: string) => void;
}) {
    return (
        <div className="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border/40 bg-muted/30">
            {/* Placeholder for drag handle alignment */}
            <div className="shrink-0 w-4 h-4" />

            <span className="shrink-0 w-5 h-5 rounded-full bg-muted flex items-center justify-center text-[10px] font-semibold text-muted-foreground">
                {index + 1}
            </span>

            <Badge
                variant="outline"
                className={cn(
                    'text-[10px] px-1.5 py-0 shrink-0',
                    roleBadgeClass(type),
                )}
            >
                {label}
            </Badge>

            <Select value={value} onValueChange={onChange}>
                <SelectTrigger className="flex-1 h-7 text-sm">
                    <SelectValue placeholder="Select column…" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="__none__">— None —</SelectItem>
                    {options.map((f) => (
                        <SelectItem key={f.id} value={f.id}>
                            {f.name}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
        </div>
    );
}

// ── Main dialog ───────────────────────────────────────────────────────────────
export interface ApprovalWorkflowDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    /** USER-type custom fields for this project */
    userCustomFields: CustomField[];
    /** Called after workflow is saved successfully */
    onSuccess?: () => void;
}

export function ApprovalWorkflowDialog({
    open,
    onOpenChange,
    projectId,
    userCustomFields,
    onSuccess,
}: ApprovalWorkflowDialogProps) {
    const { getToken } = useAuth();

    // Fixed slot field IDs ('' = unassigned)
    const [fixedFields, setFixedFields] = useState<string[]>(['', '', '']);
    // Extra levels beyond the fixed 3
    const [extraSteps, setExtraSteps] = useState<StepEntry[]>([]);

    const [loading, setLoading] = useState(false);
    const [saving, setSaving] = useState(false);
    const [addFieldId, setAddFieldId] = useState<string>('');

    const sensors = useSensors(
        useSensor(PointerSensor),
        useSensor(KeyboardSensor, {
            coordinateGetter: sortableKeyboardCoordinates,
        }),
    );

    // Fields already used in fixed slots or extra steps
    const usedFieldIds = new Set([
        ...fixedFields.filter(Boolean),
        ...extraSteps.map((s) => s.customFieldId),
    ]);
    const availableToAdd = userCustomFields.filter(
        (f) => !usedFieldIds.has(f.id),
    );
    // Options for a given fixed slot = not used elsewhere (but include the current value)
    function optionsForSlot(slotIndex: number) {
        return userCustomFields.filter(
            (f) => !usedFieldIds.has(f.id) || f.id === fixedFields[slotIndex],
        );
    }

    // Load existing workflow when dialog opens
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        setLoading(true);
        (async () => {
            try {
                const token = await getToken();
                if (!token) return;
                const response = await approvalApi.getWorkflow(
                    token,
                    projectId,
                );
                if (cancelled) return;
                const existing: ApprovalWorkflowStep[] = (
                    response.data ?? []
                ).sort((a, b) => a.order - b.order);

                // Map backend steps back onto the 3 fixed slots by TYPE, not index
                const newFixed = ['', '', ''];
                const newExtra: StepEntry[] = [];
                // Separate by type
                const preparerSteps = existing.filter(
                    (ws) => ws.type === 'PREPARER',
                );
                const reviewerSteps = existing.filter(
                    (ws) => ws.type === 'REVIEWER',
                );
                // Slot 0 = PREPARER (at most one)
                if (preparerSteps[0]) {
                    newFixed[0] = preparerSteps[0].customFieldId;
                }
                // Slots 1-2 = first two REVIEWERs, rest go to extras
                reviewerSteps.forEach((ws, i) => {
                    if (i < 2) {
                        newFixed[i + 1] = ws.customFieldId;
                    } else {
                        newExtra.push({
                            localId: ws.id,
                            customFieldId: ws.customFieldId,
                            fieldName: ws.customField?.name ?? ws.customFieldId,
                            type: ws.type,
                        });
                    }
                });

                // Auto-fill empty fixed slots by matching USER fields
                // based on their customOptions role label or field name
                const usedIds = new Set([
                    ...newFixed.filter(Boolean),
                    ...newExtra.map((s) => s.customFieldId),
                ]);
                const unassigned = userCustomFields.filter(
                    (f) => !usedIds.has(f.id),
                );
                const ROLE_MATCHERS: ((f: CustomField) => boolean)[] = [
                    // Slot 0: Preparer
                    (f) => {
                        const opt = (f.customOptions?.[0] ?? '').toLowerCase();
                        const name = f.name.toLowerCase();
                        return (
                            opt.includes('preparer') ||
                            name.includes('preparer')
                        );
                    },
                    // Slot 1: 1st-level Reviewer
                    (f) => {
                        const opt = (f.customOptions?.[0] ?? '').toLowerCase();
                        const name = f.name.toLowerCase();
                        return (
                            opt.includes('1st') ||
                            name.includes('1st') ||
                            opt.includes('l1') ||
                            name.includes('l1') ||
                            ((opt.includes('reviewer') ||
                                name.includes('reviewer')) &&
                                !opt.includes('2nd') &&
                                !name.includes('2nd') &&
                                !opt.includes('l2') &&
                                !name.includes('l2'))
                        );
                    },
                    // Slot 2: 2nd-level Reviewer
                    (f) => {
                        const opt = (f.customOptions?.[0] ?? '').toLowerCase();
                        const name = f.name.toLowerCase();
                        return (
                            opt.includes('2nd') ||
                            name.includes('2nd') ||
                            opt.includes('l2') ||
                            name.includes('l2')
                        );
                    },
                ];
                for (let i = 0; i < FIXED_LEVELS.length; i++) {
                    if (!newFixed[i]) {
                        const match = unassigned.find((f) =>
                            ROLE_MATCHERS[i](f),
                        );
                        if (match) {
                            newFixed[i] = match.id;
                            usedIds.add(match.id);
                        }
                    }
                }

                setFixedFields(newFixed);
                setExtraSteps(newExtra);
            } catch (err) {
                console.error('Failed to load workflow', err);
                toast.error('Failed to load approval workflow');
            } finally {
                if (!cancelled) setLoading(false);
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open, projectId, getToken]);

    function handleDragEnd(event: DragEndEvent) {
        const { active, over } = event;
        if (!over || active.id === over.id) return;
        setExtraSteps((prev) => {
            const oldIndex = prev.findIndex((s) => s.localId === active.id);
            const newIndex = prev.findIndex((s) => s.localId === over.id);
            return arrayMove(prev, oldIndex, newIndex);
        });
    }

    function handleAddStep() {
        if (!addFieldId) return;
        const field = userCustomFields.find((f) => f.id === addFieldId);
        if (!field) return;
        setExtraSteps((prev) => [
            ...prev,
            {
                localId: `new-${addFieldId}-${Date.now()}`,
                customFieldId: addFieldId,
                fieldName: field.name,
                type: 'REVIEWER',
            },
        ]);
        setAddFieldId('');
    }

    function handleRemoveExtra(localId: string) {
        setExtraSteps((prev) => prev.filter((s) => s.localId !== localId));
    }

    async function handleSave() {
        setSaving(true);
        try {
            const token = await getToken();
            if (!token) throw new Error('Not authenticated');

            // Build ordered step list: fixed levels (skip unassigned), then extras
            const stepsToSave: {
                type: 'PREPARER' | 'REVIEWER';
                customFieldId: string;
                order: number;
            }[] = [];
            let order = 0;
            FIXED_LEVELS.forEach((level, i) => {
                const fieldId = fixedFields[i];
                if (fieldId) {
                    stepsToSave.push({
                        type: level.type,
                        customFieldId: fieldId,
                        order: order++,
                    });
                }
            });
            extraSteps.forEach((s) => {
                stepsToSave.push({
                    type: s.type,
                    customFieldId: s.customFieldId,
                    order: order++,
                });
            });

            await approvalApi.setWorkflow(token, projectId, stepsToSave);
            toast.success('Approval workflow saved');
            onOpenChange(false);
            onSuccess?.();
        } catch (err) {
            console.error('Failed to save workflow', err);
            toast.error('Failed to save approval workflow');
        } finally {
            setSaving(false);
        }
    }

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <GitBranch className="w-4 h-4 text-primary" />
                        Approval Workflow
                    </DialogTitle>
                    <DialogDescription>
                        Person columns with roles are automatically assigned to
                        their approval levels. Add additional reviewer levels
                        below if needed.
                    </DialogDescription>
                </DialogHeader>

                <div className="space-y-2 py-2">
                    {userCustomFields.length === 0 ? (
                        <div className="text-sm text-muted-foreground text-center py-6 border border-dashed border-border/40 rounded-lg">
                            No person columns found. Add a{' '}
                            <span className="font-medium">Person</span> column
                            to this project first.
                        </div>
                    ) : loading ? (
                        <div className="text-sm text-muted-foreground text-center py-4">
                            Loading…
                        </div>
                    ) : (
                        <>
                            {/* Fixed levels */}
                            {FIXED_LEVELS.map((level, i) => (
                                <FixedLevelRow
                                    key={i}
                                    index={i}
                                    label={level.label}
                                    type={level.type}
                                    value={fixedFields[i]}
                                    options={optionsForSlot(i)}
                                    onChange={(fieldId) => {
                                        setFixedFields((prev) => {
                                            const next = [...prev];
                                            next[i] =
                                                fieldId === '__none__'
                                                    ? ''
                                                    : fieldId;
                                            return next;
                                        });
                                    }}
                                />
                            ))}

                            {/* Extra levels */}
                            {extraSteps.length > 0 && (
                                <DndContext
                                    sensors={sensors}
                                    collisionDetection={closestCenter}
                                    onDragEnd={handleDragEnd}
                                >
                                    <SortableContext
                                        items={extraSteps.map((s) => s.localId)}
                                        strategy={verticalListSortingStrategy}
                                    >
                                        <div className="space-y-2">
                                            {extraSteps.map((step, i) => (
                                                <SortableStep
                                                    key={step.localId}
                                                    step={step}
                                                    index={i}
                                                    onRemove={handleRemoveExtra}
                                                />
                                            ))}
                                        </div>
                                    </SortableContext>
                                </DndContext>
                            )}

                            {/* Add extra level */}
                            {availableToAdd.length > 0 && (
                                <>
                                    <Separator className="my-1" />
                                    <div className="flex items-center gap-2">
                                        <Select
                                            value={addFieldId}
                                            onValueChange={setAddFieldId}
                                        >
                                            <SelectTrigger className="flex-1 h-8 text-sm">
                                                <SelectValue placeholder="Add reviewer level…" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {availableToAdd.map((f) => (
                                                    <SelectItem
                                                        key={f.id}
                                                        value={f.id}
                                                    >
                                                        {f.name}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={handleAddStep}
                                            disabled={!addFieldId}
                                            className="h-8 px-2"
                                        >
                                            <Plus className="w-4 h-4" />
                                        </Button>
                                    </div>
                                </>
                            )}
                        </>
                    )}
                </div>

                <DialogFooter>
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => onOpenChange(false)}
                        disabled={saving}
                    >
                        Cancel
                    </Button>
                    <Button
                        size="sm"
                        onClick={handleSave}
                        disabled={saving || loading}
                    >
                        {saving ? 'Saving…' : 'Save Workflow'}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
