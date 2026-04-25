'use client';

import { useState, useEffect } from 'react';
import { useAuth } from '@clerk/nextjs';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Loader2, X, Check, Pencil } from 'lucide-react';
import { organizationApi, OrganizationDetails } from '@/lib/api';
import { useUser } from '@/contexts/UserContext';
import { toast } from 'sonner';

// ─── Types ───────────────────────────────────────────────────────────────────

export interface OrganizationTabProps {
    organizationId?: string;
}

// ─── OrganizationTab ─────────────────────────────────────────────────────────

export function OrganizationTab({ organizationId }: OrganizationTabProps) {
    const { getToken } = useAuth();
    const { user, refreshUser } = useUser();
    const [orgDetails, setOrgDetails] = useState<OrganizationDetails | null>(
        null,
    );
    const [isLoading, setIsLoading] = useState(false);
    const [isEditing, setIsEditing] = useState(false);
    const [nameInput, setNameInput] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    // Shell limits state
    const [isEditingLimits, setIsEditingLimits] = useState(false);
    const [userLimitInput, setUserLimitInput] = useState('');
    const [documentLimitInput, setDocumentLimitInput] = useState('');
    const [chatLimitInput, setChatLimitInput] = useState('');
    const [isSavingLimits, setIsSavingLimits] = useState(false);

    useEffect(() => {
        if (organizationId) {
            loadOrgDetails();
        }
    }, [organizationId]);

    const loadOrgDetails = async () => {
        if (!organizationId) return;
        try {
            setIsLoading(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.getOrganization(
                token,
                organizationId,
            );
            if (response.data) {
                setOrgDetails(response.data);
                setNameInput(response.data.name);
                setUserLimitInput(
                    response.data.userLimit !== null &&
                        response.data.userLimit !== undefined
                        ? String(response.data.userLimit)
                        : '',
                );
                setDocumentLimitInput(
                    response.data.documentLimit !== null &&
                        response.data.documentLimit !== undefined
                        ? String(response.data.documentLimit)
                        : '',
                );
                setChatLimitInput(
                    response.data.chatLimit !== null &&
                        response.data.chatLimit !== undefined
                        ? String(response.data.chatLimit)
                        : '',
                );
            }
        } catch {
            toast.error('Failed to load organization details');
        } finally {
            setIsLoading(false);
        }
    };

    const handleRename = async () => {
        if (!organizationId || !nameInput.trim()) return;
        try {
            setIsSaving(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.renameOrganization(
                token,
                organizationId,
                nameInput.trim(),
            );
            if (response.data) {
                setOrgDetails(response.data);
                setIsEditing(false);
                await refreshUser();
                toast.success('Organization renamed successfully');
            }
        } catch {
            toast.error('Failed to rename organization');
        } finally {
            setIsSaving(false);
        }
    };

    const handleCancelEdit = () => {
        setIsEditing(false);
        setNameInput(orgDetails?.name || user?.organization?.name || '');
    };

    const handleSaveLimits = async () => {
        if (!organizationId) return;
        try {
            setIsSavingLimits(true);
            const token = await getToken();
            if (!token) return;
            const response = await organizationApi.updateLimits(
                token,
                organizationId,
                {
                    userLimit:
                        userLimitInput === '' ? null : Number(userLimitInput),
                    documentLimit:
                        documentLimitInput === ''
                            ? null
                            : Number(documentLimitInput),
                    chatLimit:
                        chatLimitInput === '' ? null : Number(chatLimitInput),
                },
            );
            if (response.data) {
                setOrgDetails((prev) =>
                    prev ? { ...prev, ...response.data } : prev,
                );
                setIsEditingLimits(false);
                toast.success('Limits updated successfully');
            }
        } catch {
            toast.error('Failed to update limits');
        } finally {
            setIsSavingLimits(false);
        }
    };

    const handleCancelLimitsEdit = () => {
        setIsEditingLimits(false);
        setUserLimitInput(
            orgDetails?.userLimit !== null &&
                orgDetails?.userLimit !== undefined
                ? String(orgDetails.userLimit)
                : '',
        );
        setDocumentLimitInput(
            orgDetails?.documentLimit !== null &&
                orgDetails?.documentLimit !== undefined
                ? String(orgDetails.documentLimit)
                : '',
        );
        setChatLimitInput(
            orgDetails?.chatLimit !== null &&
                orgDetails?.chatLimit !== undefined
                ? String(orgDetails.chatLimit)
                : '',
        );
    };

    const displayName =
        orgDetails?.name || user?.organization?.name || '\u2014';
    const memberCount = orgDetails?._count?.users ?? orgDetails?.users?.length;
    const documentCount = orgDetails?._count?.documents;
    const chatCount = orgDetails?._count?.chatConversations;
    const createdAt = orgDetails?.createdAt;

    return (
        <>
            {/* Section Header */}
            <div className="mb-4">
                <h2 className="font-semibold tracking-[-0.02em] text-[20px] text-gray-900 mb-1">
                    Organization
                </h2>
                <p className="text-[13px] text-gray-500">
                    General settings for your organization
                </p>
            </div>

            {/* Organization Name Card */}
            <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden mb-4">
                <div className="px-4 py-3 border-b border-[color:var(--gray-100)]">
                    <h3 className="font-semibold tracking-[-0.02em] text-[12px] text-gray-900 mb-0.5">
                        Organization Name
                    </h3>
                    <p className="text-[10px] text-gray-500">
                        The display name for your organization
                    </p>
                </div>
                <div className="p-5">
                    {isLoading ? (
                        <div className="flex items-center gap-2 text-gray-500">
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span className="text-[11px]">Loading...</span>
                        </div>
                    ) : isEditing ? (
                        <div className="flex items-center gap-2">
                            <Input
                                value={nameInput}
                                onChange={(e) => setNameInput(e.target.value)}
                                className="h-8 text-[11px] rounded-md border-[1.5px] border-gray-200 focus:border-primary focus:ring-1 focus:ring-[rgba(0,0,0,0.1)] max-w-xs"
                                onKeyDown={(e) => {
                                    if (e.key === 'Enter') handleRename();
                                    if (e.key === 'Escape') handleCancelEdit();
                                }}
                                autoFocus
                            />
                            <Button
                                size="sm"
                                onClick={handleRename}
                                disabled={
                                    isSaving ||
                                    !nameInput.trim() ||
                                    nameInput.trim() === displayName
                                }
                                className="h-8 text-[11px]"
                            >
                                {isSaving ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    <Check className="h-3 w-3" />
                                )}
                            </Button>
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleCancelEdit}
                                disabled={isSaving}
                                className="h-8 text-[11px]"
                            >
                                <X className="h-3 w-3" />
                            </Button>
                        </div>
                    ) : (
                        <div className="flex items-center gap-3">
                            <span className="text-[13px] font-medium text-gray-900">
                                {displayName}
                            </span>
                            <button
                                onClick={() => setIsEditing(true)}
                                className="text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                            >
                                <Pencil className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    )}
                </div>
            </div>

            {/* Organization Details Card */}
            {!isLoading && orgDetails && (
                <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden">
                    <div className="px-4 py-3 border-b border-[color:var(--gray-100)]">
                        <h3 className="font-semibold tracking-[-0.02em] text-[12px] text-gray-900 mb-0.5">
                            Details
                        </h3>
                        <p className="text-[10px] text-gray-500">
                            Information about your organization
                        </p>
                    </div>
                    <div className="divide-y divide-[color:var(--gray-100)]">
                        <div className="flex items-center justify-between px-5 py-3">
                            <span className="text-[11px] text-gray-500">
                                Organization ID
                            </span>
                            <span className="text-[11px] text-gray-900">
                                {organizationId}
                            </span>
                        </div>
                        {memberCount !== undefined && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-gray-500">
                                    Members
                                </span>
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {memberCount}
                                </span>
                            </div>
                        )}
                        {documentCount !== undefined && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-gray-500">
                                    Documents
                                </span>
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {documentCount}
                                </span>
                            </div>
                        )}
                        {createdAt && (
                            <div className="flex items-center justify-between px-5 py-3">
                                <span className="text-[11px] text-gray-500">
                                    Created
                                </span>
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {new Date(createdAt).toLocaleDateString(
                                        'en-US',
                                        {
                                            year: 'numeric',
                                            month: 'long',
                                            day: 'numeric',
                                        },
                                    )}
                                </span>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Shell Limits Card */}
            {!isLoading && orgDetails && (
                <div className="bg-card rounded-md border border-gray-200 shadow-sm overflow-hidden mt-4">
                    <div className="flex items-center justify-between px-4 py-3 border-b border-[color:var(--gray-100)]">
                        <div>
                            <h3 className="font-semibold tracking-[-0.02em] text-[12px] text-gray-900 mb-0.5">
                                Shell Limits
                            </h3>
                            <p className="text-[10px] text-gray-500">
                                Maximum resources allowed for this organization
                                (leave blank for unlimited)
                            </p>
                        </div>
                        {!isEditingLimits && (
                            <button
                                onClick={() => setIsEditingLimits(true)}
                                className="text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                            >
                                <Pencil className="h-3.5 w-3.5" />
                            </button>
                        )}
                    </div>
                    <div className="divide-y divide-[color:var(--gray-100)]">
                        {/* Users limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-gray-500">
                                    Users
                                </span>
                                <span className="ml-2 text-[10px] text-gray-200">
                                    {memberCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={userLimitInput}
                                    onChange={(e) =>
                                        setUserLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-md border-[1.5px] border-gray-200 tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {orgDetails.userLimit !== null &&
                                    orgDetails.userLimit !== undefined
                                        ? orgDetails.userLimit
                                        : '\u221E'}
                                </span>
                            )}
                        </div>

                        {/* Documents limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-gray-500">
                                    Documents
                                </span>
                                <span className="ml-2 text-[10px] text-gray-200">
                                    {documentCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={documentLimitInput}
                                    onChange={(e) =>
                                        setDocumentLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-md border-[1.5px] border-gray-200 tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {orgDetails.documentLimit !== null &&
                                    orgDetails.documentLimit !== undefined
                                        ? orgDetails.documentLimit
                                        : '\u221E'}
                                </span>
                            )}
                        </div>

                        {/* Chats limit row */}
                        <div className="flex items-center justify-between px-5 py-3 gap-4">
                            <div>
                                <span className="text-[11px] text-gray-500">
                                    Chats
                                </span>
                                <span className="ml-2 text-[10px] text-gray-200">
                                    {chatCount ?? 0} used
                                </span>
                            </div>
                            {isEditingLimits ? (
                                <Input
                                    type="number"
                                    min="1"
                                    placeholder="Unlimited"
                                    value={chatLimitInput}
                                    onChange={(e) =>
                                        setChatLimitInput(e.target.value)
                                    }
                                    className="w-28 h-7 text-[11px] rounded-md border-[1.5px] border-gray-200 tabular-nums"
                                />
                            ) : (
                                <span className="text-[11px] text-gray-900 tabular-nums">
                                    {orgDetails.chatLimit !== null &&
                                    orgDetails.chatLimit !== undefined
                                        ? orgDetails.chatLimit
                                        : '\u221E'}
                                </span>
                            )}
                        </div>
                    </div>

                    {isEditingLimits && (
                        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t border-[color:var(--gray-100)]">
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={handleCancelLimitsEdit}
                                disabled={isSavingLimits}
                                className="h-7 text-[11px]"
                            >
                                Cancel
                            </Button>
                            <Button
                                size="sm"
                                onClick={handleSaveLimits}
                                disabled={isSavingLimits}
                                className="h-7 text-[11px]"
                            >
                                {isSavingLimits ? (
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                ) : (
                                    'Save'
                                )}
                            </Button>
                        </div>
                    )}
                </div>
            )}
        </>
    );
}
