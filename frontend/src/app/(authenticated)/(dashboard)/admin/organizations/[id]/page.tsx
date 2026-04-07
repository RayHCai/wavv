'use client';

import { useState, useEffect, useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useAuth } from '@clerk/nextjs';
import {
    ArrowLeft,
    Building2,
    Users,
    FileText,
    MessageSquare,
    FolderKanban,
    Layers,
    Loader2,
    Zap,
    Briefcase,
    Save,
    Upload,
    Trash2,
    Palette,
    Plus,
    Link2,
    Copy,
    Check,
    Eye,
} from 'lucide-react';
import { adminApi, brandingApi, type AdminOrganizationDetail } from '@/lib/api';
import { extractColors } from '@/lib/colorExtractor';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { cn } from '@/lib/utils';
import { useImpersonation } from '@/contexts/ImpersonationContext';

export default function AdminOrgDetailPage() {
    const params = useParams();
    const router = useRouter();
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;
    const orgId = params.id as string;
    const { startImpersonation } = useImpersonation();

    const [org, setOrg] = useState<AdminOrganizationDetail | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [saving, setSaving] = useState(false);

    // Editable limits
    const [userLimit, setUserLimit] = useState('');
    const [documentLimit, setDocumentLimit] = useState('');
    const [chatLimit, setChatLimit] = useState('');

    // Branding state
    const [logoUrl, setLogoUrl] = useState<string | null>(null);
    const [brandColor, setBrandColor] = useState('#000000');
    const [accentColor, setAccentColor] = useState('#3b82f6');
    const [savingBranding, setSavingBranding] = useState(false);
    const [uploadingLogo, setUploadingLogo] = useState(false);
    const [deletingLogo, setDeletingLogo] = useState(false);
    const [extractedColors, setExtractedColors] = useState<string[]>([]);
    const [colorTarget, setColorTarget] = useState<'brand' | 'accent'>('brand');

    // Add user form state
    const [showAddUser, setShowAddUser] = useState(false);
    const [addUserEmail, setAddUserEmail] = useState('');
    const [addUserFirstName, setAddUserFirstName] = useState('');
    const [addUserLastName, setAddUserLastName] = useState('');
    const [addUserRole, setAddUserRole] = useState<'ADMIN' | 'MEMBER'>(
        'MEMBER',
    );
    const [addingUser, setAddingUser] = useState(false);

    // Invite link state
    const [showInviteLink, setShowInviteLink] = useState(false);
    const [inviteLinkEmail, setInviteLinkEmail] = useState('');
    const [inviteLinkFirstName, setInviteLinkFirstName] = useState('');
    const [inviteLinkLastName, setInviteLinkLastName] = useState('');
    const [generatingLink, setGeneratingLink] = useState(false);
    const [generatedLinkId, setGeneratedLinkId] = useState<string | null>(null);
    const [linkCopied, setLinkCopied] = useState(false);

    const fetchOrg = async () => {
        try {
            const token = await getTokenRef.current();
            if (!token) return;
            const res = await adminApi.getOrganization(token, orgId);
            if (res.data) setOrg(res.data);
        } catch {
            toast.error('Failed to load organization');
        }
    };

    const handleAddUser = async () => {
        if (!addUserEmail.trim()) {
            toast.error('Email is required');
            return;
        }
        try {
            setAddingUser(true);
            const token = await getTokenRef.current();
            if (!token) return;
            const res = await adminApi.addUserToOrganization(token, orgId, {
                email: addUserEmail.trim(),
                firstName: addUserFirstName.trim() || undefined,
                lastName: addUserLastName.trim() || undefined,
                role: addUserRole,
            });
            if (res.error) {
                toast.error(res.error.message || 'Failed to add user');
                return;
            }
            toast.success('User added to organization');
            setAddUserEmail('');
            setAddUserFirstName('');
            setAddUserLastName('');
            setAddUserRole('MEMBER');
            setShowAddUser(false);
            await fetchOrg();
        } catch {
            toast.error('Failed to add user');
        } finally {
            setAddingUser(false);
        }
    };

    const handleGenerateInviteLink = async () => {
        if (!inviteLinkEmail.trim()) {
            toast.error('Email is required');
            return;
        }
        try {
            setGeneratingLink(true);
            const token = await getTokenRef.current();
            if (!token) return;
            const res = await adminApi.createAccessLink(token, orgId, {
                email: inviteLinkEmail.trim(),
                firstName: inviteLinkFirstName.trim() || undefined,
                lastName: inviteLinkLastName.trim() || undefined,
            });
            if (res.error) {
                toast.error(
                    res.error.message || 'Failed to generate invite link',
                );
                return;
            }
            if (res.data) {
                setGeneratedLinkId(res.data.id);
                toast.success('Invite link generated');
            }
        } catch {
            toast.error('Failed to generate invite link');
        } finally {
            setGeneratingLink(false);
        }
    };

    const handleCopyInviteLink = async () => {
        if (!generatedLinkId) return;
        const link = `${window.location.origin}/invite/accept/${generatedLinkId}`;
        try {
            await navigator.clipboard.writeText(link);
            setLinkCopied(true);
            toast.success('Link copied to clipboard');
            setTimeout(() => setLinkCopied(false), 2000);
        } catch {
            toast.error('Failed to copy link');
        }
    };

    useEffect(() => {
        const load = async () => {
            try {
                await fetchOrg();
            } finally {
                setIsLoading(false);
            }
        };
        load();
    }, [orgId]);

    useEffect(() => {
        if (!org) return;
        const loadBranding = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                const res = await brandingApi.getBranding(token, orgId);
                if (res.data) {
                    setLogoUrl(res.data.logoUrl ?? null);
                    if (res.data.brandColor) setBrandColor(res.data.brandColor);
                    if (res.data.accentColor)
                        setAccentColor(res.data.accentColor);
                }
            } catch {
                // Branding may not exist yet
            }
        };
        loadBranding();
    }, [org, orgId]);

    const handleLogoUpload = async (file: File) => {
        try {
            setUploadingLogo(true);
            const token = await getTokenRef.current();
            if (!token) return;
            const urlRes = await brandingApi.getLogoUploadUrl(
                token,
                orgId,
                file.type,
            );
            if (!urlRes.data) {
                toast.error('Failed to get upload URL');
                return;
            }
            await fetch(urlRes.data.uploadUrl, {
                method: 'PUT',
                body: file,
                headers: { 'Content-Type': file.type },
            });
            const brandRes = await brandingApi.getBranding(token, orgId);
            if (brandRes.data) {
                setLogoUrl(brandRes.data.logoUrl ?? null);
            }
            // Extract dominant colors from the uploaded image
            try {
                const colors = await extractColors(file);
                setExtractedColors(colors);
                setColorTarget('brand');
            } catch {
                // Color extraction is best-effort; don't block upload success
            }
            toast.success('Logo uploaded');
        } catch {
            toast.error('Failed to upload logo');
        } finally {
            setUploadingLogo(false);
        }
    };

    const handleDeleteLogo = async () => {
        try {
            setDeletingLogo(true);
            const token = await getTokenRef.current();
            if (!token) return;
            await brandingApi.deleteLogo(token, orgId);
            setLogoUrl(null);
            setExtractedColors([]);
            toast.success('Logo removed');
        } catch {
            toast.error('Failed to remove logo');
        } finally {
            setDeletingLogo(false);
        }
    };

    const handleSaveBranding = async () => {
        try {
            setSavingBranding(true);
            const token = await getTokenRef.current();
            if (!token) return;
            await brandingApi.updateBranding(token, orgId, {
                brandColor,
                accentColor,
            });
            toast.success('Branding colors saved');
        } catch {
            toast.error('Failed to save branding');
        } finally {
            setSavingBranding(false);
        }
    };

    const handleToggleActive = async () => {
        if (!org) return;
        try {
            const token = await getTokenRef.current();
            if (!token) return;
            await adminApi.updateOrganization(token, orgId, {
                active: !org.active,
            });
            setOrg({ ...org, active: !org.active });
            toast.success(
                `Organization ${!org.active ? 'activated' : 'deactivated'}`,
            );
        } catch {
            toast.error('Failed to update organization status');
        }
    };

    const handleSaveLimits = async () => {
        try {
            setSaving(true);
            const token = await getTokenRef.current();
            if (!token) return;
            const data: Record<string, unknown> = {};
            if (userLimit !== '')
                data.userLimit = userLimit ? parseInt(userLimit, 10) : null;
            if (documentLimit !== '')
                data.documentLimit = documentLimit
                    ? parseInt(documentLimit, 10)
                    : null;
            if (chatLimit !== '')
                data.chatLimit = chatLimit ? parseInt(chatLimit, 10) : null;
            await adminApi.updateOrganization(token, orgId, data);
            toast.success('Limits updated');
        } catch {
            toast.error('Failed to update limits');
        } finally {
            setSaving(false);
        }
    };

    if (isLoading || !org) {
        return (
            <div className="flex items-center justify-center h-full">
                <Loader2 className="h-5 w-5 animate-spin text-dashboard-text-muted" />
            </div>
        );
    }

    const users = org.users ?? [];
    const workspaces = org.workspaces ?? [];

    const counts = [
        {
            label: 'Documents',
            value: org._count?.documents ?? 0,
            icon: FileText,
        },
        {
            label: 'Chats',
            value: org._count?.chatConversations ?? 0,
            icon: MessageSquare,
        },
        {
            label: 'Projects',
            value: org._count?.projects ?? 0,
            icon: FolderKanban,
        },
        {
            label: 'Service Jobs',
            value: org._count?.serviceJobs ?? 0,
            icon: Briefcase,
        },
        { label: 'Agent Tasks', value: org._count?.agentTasks ?? 0, icon: Zap },
        { label: 'Users', value: users.length, icon: Users },
    ];

    return (
        <div className="flex-1 overflow-auto">
            <div className="max-w-5xl mx-auto px-6 py-6 space-y-5">
                {/* Header */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-3">
                        <button
                            onClick={() => router.push('/admin/organizations')}
                            className="p-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted transition-colors hover:bg-accent-row-hover cursor-pointer"
                        >
                            <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <div>
                            <h1 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary flex items-center gap-2">
                                {org.name}
                                <Badge
                                    variant="outline"
                                    className={cn(
                                        'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                        org.active
                                            ? 'text-status-complete bg-status-complete-bg'
                                            : 'text-dashboard-text-muted bg-muted/40',
                                    )}
                                >
                                    {org.active ? 'Active' : 'Inactive'}
                                </Badge>
                            </h1>
                            <p className="font-mono text-[9px] text-dashboard-text-faint mt-0.5">
                                {org.slug} | {org.id}
                            </p>
                        </div>
                    </div>
                    <div className="flex items-center gap-3">
                        <button
                            onClick={() => {
                                startImpersonation(orgId, org.name);
                                router.push('/home');
                            }}
                            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md border border-dashboard-border bg-dashboard-surface text-dashboard-text-muted text-[11px] font-medium transition-colors hover:bg-accent-row-hover cursor-pointer"
                        >
                            <Eye className="w-3 h-3" />
                            View as this Org
                        </button>
                        <span className="font-sans text-[11px] text-dashboard-text-muted">
                            Active
                        </span>
                        <Switch
                            checked={org.active}
                            onCheckedChange={handleToggleActive}
                        />
                    </div>
                </div>

                {/* Metadata */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5">
                    {org.industry && (
                        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border p-3">
                            <p className="font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                Industry
                            </p>
                            <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary mt-0.5">
                                {org.industry}
                            </p>
                        </div>
                    )}
                    {org.size && (
                        <div className="bg-dashboard-surface rounded-xl border border-dashboard-border p-3">
                            <p className="font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                Size
                            </p>
                            <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary mt-0.5">
                                {org.size}
                            </p>
                        </div>
                    )}
                    <div className="bg-dashboard-surface rounded-xl border border-dashboard-border p-3">
                        <p className="font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                            Created
                        </p>
                        <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary mt-0.5">
                            {new Date(org.createdAt).toLocaleDateString()}
                        </p>
                    </div>
                    <div className="bg-dashboard-surface rounded-xl border border-dashboard-border p-3">
                        <p className="font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                            Updated
                        </p>
                        <p className="font-sans text-[12px] font-[450] text-dashboard-text-primary mt-0.5">
                            {new Date(org.updatedAt).toLocaleDateString()}
                        </p>
                    </div>
                </div>

                {/* Counts */}
                <div className="grid grid-cols-3 md:grid-cols-6 gap-2.5">
                    {counts.map((item) => (
                        <div
                            key={item.label}
                            className="bg-dashboard-surface rounded-xl border border-dashboard-border p-3 flex items-center gap-2.5 transition-shadow duration-200 hover:shadow-[0_2px_16px_rgba(90,127,154,0.05)]"
                        >
                            <item.icon className="h-4 w-4 text-(--accent) shrink-0" />
                            <div>
                                <p className="text-lg font-semibold tracking-tight text-dashboard-text-primary leading-none">
                                    {item.value}
                                </p>
                                <p className="font-sans text-[9px] text-dashboard-text-muted mt-0.5">
                                    {item.label}
                                </p>
                            </div>
                        </div>
                    ))}
                </div>

                {/* Resource Limits */}
                <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                    <div className="px-4.5 py-3 border-b border-dashboard-border">
                        <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                            Resource Limits
                        </h2>
                    </div>
                    <div className="p-4.5 space-y-4">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div>
                                <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                    User Limit
                                </label>
                                <input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={userLimit}
                                    onChange={(e) =>
                                        setUserLimit(e.target.value)
                                    }
                                    className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                />
                            </div>
                            <div>
                                <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                    Document Limit
                                </label>
                                <input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={documentLimit}
                                    onChange={(e) =>
                                        setDocumentLimit(e.target.value)
                                    }
                                    className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                />
                            </div>
                            <div>
                                <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                    Chat Limit
                                </label>
                                <input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={chatLimit}
                                    onChange={(e) =>
                                        setChatLimit(e.target.value)
                                    }
                                    className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                />
                            </div>
                        </div>
                        <button
                            onClick={handleSaveLimits}
                            disabled={saving}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-(--accent) text-white text-[11px] font-medium hover:bg-accent-light transition-colors cursor-pointer disabled:opacity-50"
                        >
                            <Save className="h-3.5 w-3.5" />
                            {saving ? 'Saving...' : 'Save Limits'}
                        </button>
                    </div>
                </div>

                {/* Branding */}
                <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                    <div className="px-4.5 py-3 border-b border-dashboard-border flex items-center gap-2">
                        <Palette className="h-4 w-4 text-(--accent)" />
                        <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                            Branding
                        </h2>
                    </div>
                    <div className="p-4.5 space-y-5">
                        {/* Logo */}
                        <div>
                            <p className="font-sans text-[10px] font-semibold uppercase tracking-wider text-dashboard-text-muted mb-2.5">
                                Logo
                            </p>
                            <div className="flex items-center gap-4">
                                {logoUrl ? (
                                    <img
                                        src={logoUrl}
                                        alt="Organization logo"
                                        className="h-14 w-14 rounded-lg object-cover border border-dashboard-border"
                                    />
                                ) : (
                                    <div className="h-14 w-14 rounded-lg border border-dashed border-dashboard-border flex items-center justify-center">
                                        <Building2 className="h-5 w-5 text-dashboard-text-muted" />
                                    </div>
                                )}
                                <div className="flex items-center gap-1.5">
                                    <button
                                        disabled={uploadingLogo}
                                        onClick={() => {
                                            const input =
                                                document.createElement('input');
                                            input.type = 'file';
                                            input.accept =
                                                'image/png,image/jpeg,image/svg+xml';
                                            input.onchange = () => {
                                                const file = input.files?.[0];
                                                if (file)
                                                    handleLogoUpload(file);
                                            };
                                            input.click();
                                        }}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer disabled:opacity-50"
                                    >
                                        {uploadingLogo ? (
                                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                        ) : (
                                            <Upload className="h-3.5 w-3.5" />
                                        )}
                                        Upload Logo
                                    </button>
                                    {logoUrl && (
                                        <button
                                            disabled={deletingLogo}
                                            onClick={handleDeleteLogo}
                                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-status-urgent hover:bg-accent-row-hover transition-colors cursor-pointer disabled:opacity-50"
                                        >
                                            {deletingLogo ? (
                                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                            ) : (
                                                <Trash2 className="h-3.5 w-3.5" />
                                            )}
                                            Remove
                                        </button>
                                    )}
                                </div>
                            </div>
                            {/* Extracted colors from uploaded logo */}
                            {extractedColors.length > 0 && (
                                <div className="mt-3">
                                    <p className="font-sans text-[9px] font-medium text-dashboard-text-muted mb-1.5">
                                        Extracted Colors{' '}
                                        <span className="text-dashboard-text-faint">
                                            — Click to set as{' '}
                                            {colorTarget === 'brand'
                                                ? 'Brand'
                                                : 'Accent'}{' '}
                                            Color
                                        </span>
                                    </p>
                                    <div className="flex items-center gap-2">
                                        {extractedColors.map((color) => (
                                            <button
                                                key={color}
                                                type="button"
                                                onClick={() => {
                                                    if (
                                                        colorTarget === 'brand'
                                                    ) {
                                                        setBrandColor(color);
                                                        setColorTarget(
                                                            'accent',
                                                        );
                                                    } else {
                                                        setAccentColor(color);
                                                        setColorTarget('brand');
                                                    }
                                                    toast.success(
                                                        `Set ${colorTarget} color to ${color}`,
                                                    );
                                                }}
                                                className="h-8 w-8 rounded-lg border border-dashboard-border cursor-pointer transition-transform hover:scale-110"
                                                style={{
                                                    backgroundColor: color,
                                                }}
                                                title={`${color} — Set as ${colorTarget} color`}
                                            />
                                        ))}
                                    </div>
                                    <div className="flex items-center gap-2 mt-1.5">
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setColorTarget('brand')
                                            }
                                            className={cn(
                                                'font-sans text-[9px] font-medium px-2 py-0.5 rounded-md border cursor-pointer transition-colors',
                                                colorTarget === 'brand'
                                                    ? 'border-(--accent) text-(--accent) bg-accent-subtle'
                                                    : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-row-hover',
                                            )}
                                        >
                                            Brand
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setColorTarget('accent')
                                            }
                                            className={cn(
                                                'font-sans text-[9px] font-medium px-2 py-0.5 rounded-md border cursor-pointer transition-colors',
                                                colorTarget === 'accent'
                                                    ? 'border-(--accent) text-(--accent) bg-accent-subtle'
                                                    : 'border-dashboard-border text-dashboard-text-muted hover:bg-accent-row-hover',
                                            )}
                                        >
                                            Accent
                                        </button>
                                    </div>
                                </div>
                            )}
                        </div>

                        <Separator className="bg-dashboard-border-light" />

                        {/* Colors */}
                        <div>
                            <p className="font-sans text-[10px] font-semibold uppercase tracking-wider text-dashboard-text-muted mb-2.5">
                                Colors
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Brand Color
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="color"
                                            value={brandColor}
                                            onChange={(e) =>
                                                setBrandColor(e.target.value)
                                            }
                                            className="h-8 w-8 rounded border border-dashboard-border cursor-pointer p-0.5"
                                        />
                                        <input
                                            value={brandColor}
                                            onChange={(e) =>
                                                setBrandColor(e.target.value)
                                            }
                                            placeholder="#000000"
                                            className="w-24 h-8 px-2 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-mono text-dashboard-text-body focus:outline-none focus:border-(--accent) transition-colors"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Accent Color
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="color"
                                            value={accentColor}
                                            onChange={(e) =>
                                                setAccentColor(e.target.value)
                                            }
                                            className="h-8 w-8 rounded border border-dashboard-border cursor-pointer p-0.5"
                                        />
                                        <input
                                            value={accentColor}
                                            onChange={(e) =>
                                                setAccentColor(e.target.value)
                                            }
                                            placeholder="#3b82f6"
                                            className="w-24 h-8 px-2 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-mono text-dashboard-text-body focus:outline-none focus:border-(--accent) transition-colors"
                                        />
                                    </div>
                                </div>
                            </div>
                            <button
                                onClick={handleSaveBranding}
                                disabled={savingBranding}
                                className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-(--accent) text-white text-[11px] font-medium hover:bg-accent-light transition-colors cursor-pointer disabled:opacity-50"
                            >
                                <Save className="h-3.5 w-3.5" />
                                {savingBranding ? 'Saving...' : 'Save Colors'}
                            </button>
                        </div>
                    </div>
                </div>

                {/* Users */}
                <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                    <div className="px-4.5 py-3 border-b border-dashboard-border flex items-center justify-between">
                        <div className="flex items-center gap-2">
                            <Users className="h-4 w-4 text-(--accent)" />
                            <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                                Users ({users.length})
                            </h2>
                        </div>
                        <div className="flex items-center gap-2">
                            <button
                                onClick={() => {
                                    setShowInviteLink(!showInviteLink);
                                    if (showAddUser) setShowAddUser(false);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                            >
                                <Link2 className="h-3.5 w-3.5" />
                                Generate Invite Link
                            </button>
                            <button
                                onClick={() => {
                                    setShowAddUser(!showAddUser);
                                    if (showInviteLink)
                                        setShowInviteLink(false);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Add User
                            </button>
                        </div>
                    </div>

                    {/* Generate Invite Link Form */}
                    {showInviteLink && (
                        <div className="px-4.5 py-4 border-b border-dashboard-border bg-accent-row-hover/30">
                            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Email *
                                    </label>
                                    <input
                                        type="email"
                                        placeholder="user@example.com"
                                        value={inviteLinkEmail}
                                        onChange={(e) =>
                                            setInviteLinkEmail(e.target.value)
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        First Name
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="First name"
                                        value={inviteLinkFirstName}
                                        onChange={(e) =>
                                            setInviteLinkFirstName(
                                                e.target.value,
                                            )
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Last Name
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="Last name"
                                        value={inviteLinkLastName}
                                        onChange={(e) =>
                                            setInviteLinkLastName(
                                                e.target.value,
                                            )
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                            </div>

                            {/* Generated link display */}
                            {generatedLinkId && (
                                <div className="mt-3 flex items-center gap-2">
                                    <input
                                        readOnly
                                        value={`${typeof window !== 'undefined' ? window.location.origin : ''}/invite/accept/${generatedLinkId}`}
                                        className="flex-1 h-8 px-3 rounded-md border border-dashboard-border bg-muted/30 text-[11px] font-mono text-dashboard-text-body focus:outline-none"
                                    />
                                    <button
                                        onClick={handleCopyInviteLink}
                                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                                    >
                                        {linkCopied ? (
                                            <Check className="h-3.5 w-3.5 text-status-complete" />
                                        ) : (
                                            <Copy className="h-3.5 w-3.5" />
                                        )}
                                        {linkCopied ? 'Copied' : 'Copy'}
                                    </button>
                                </div>
                            )}

                            <div className="flex items-center gap-2 mt-3">
                                <button
                                    onClick={handleGenerateInviteLink}
                                    disabled={generatingLink}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-(--accent) text-white text-[11px] font-medium hover:bg-accent-light transition-colors cursor-pointer disabled:opacity-50"
                                >
                                    {generatingLink ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Link2 className="h-3.5 w-3.5" />
                                    )}
                                    {generatingLink
                                        ? 'Generating...'
                                        : 'Generate Link'}
                                </button>
                                <button
                                    onClick={() => {
                                        setShowInviteLink(false);
                                        setInviteLinkEmail('');
                                        setInviteLinkFirstName('');
                                        setInviteLinkLastName('');
                                        setGeneratedLinkId(null);
                                        setLinkCopied(false);
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Add User Inline Form */}
                    {showAddUser && (
                        <div className="px-4.5 py-4 border-b border-dashboard-border bg-accent-row-hover/30">
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Email *
                                    </label>
                                    <input
                                        type="email"
                                        placeholder="user@example.com"
                                        value={addUserEmail}
                                        onChange={(e) =>
                                            setAddUserEmail(e.target.value)
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        First Name
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="First name"
                                        value={addUserFirstName}
                                        onChange={(e) =>
                                            setAddUserFirstName(e.target.value)
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Last Name
                                    </label>
                                    <input
                                        type="text"
                                        placeholder="Last name"
                                        value={addUserLastName}
                                        onChange={(e) =>
                                            setAddUserLastName(e.target.value)
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body placeholder:text-dashboard-text-muted focus:outline-none focus:border-(--accent) transition-colors"
                                    />
                                </div>
                                <div>
                                    <label className="font-sans text-[10px] font-medium text-dashboard-text-muted block mb-1.5">
                                        Role
                                    </label>
                                    <select
                                        value={addUserRole}
                                        onChange={(e) =>
                                            setAddUserRole(
                                                e.target.value as
                                                    | 'ADMIN'
                                                    | 'MEMBER',
                                            )
                                        }
                                        className="w-full h-8 px-3 rounded-md border border-dashboard-border bg-dashboard-surface text-[12px] text-dashboard-text-body focus:outline-none focus:border-(--accent) transition-colors"
                                    >
                                        <option value="MEMBER">MEMBER</option>
                                        <option value="ADMIN">ADMIN</option>
                                    </select>
                                </div>
                            </div>
                            <div className="flex items-center gap-2 mt-3">
                                <button
                                    onClick={handleAddUser}
                                    disabled={addingUser}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-(--accent) text-white text-[11px] font-medium hover:bg-accent-light transition-colors cursor-pointer disabled:opacity-50"
                                >
                                    {addingUser ? (
                                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    ) : (
                                        <Plus className="h-3.5 w-3.5" />
                                    )}
                                    {addingUser ? 'Adding...' : 'Add User'}
                                </button>
                                <button
                                    onClick={() => {
                                        setShowAddUser(false);
                                        setAddUserEmail('');
                                        setAddUserFirstName('');
                                        setAddUserLastName('');
                                        setAddUserRole('MEMBER');
                                    }}
                                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-dashboard-border bg-dashboard-surface text-[11px] font-medium text-dashboard-text-body hover:bg-accent-row-hover transition-colors cursor-pointer"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    )}

                    {users.length > 0 ? (
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-dashboard-border">
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Name
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Email
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Role
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Joined
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {users.map((user) => (
                                    <tr
                                        key={user.id}
                                        className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover transition-colors"
                                    >
                                        <td className="px-4.5 py-2 font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                            {user.firstName} {user.lastName}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[11px] text-dashboard-text-muted">
                                            {user.email}
                                        </td>
                                        <td className="px-4.5 py-2">
                                            <Badge
                                                variant="outline"
                                                className={cn(
                                                    'text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent',
                                                    user.organizationRole ===
                                                        'ADMIN'
                                                        ? 'text-(--accent) bg-accent-subtle'
                                                        : 'text-dashboard-text-muted bg-muted/40',
                                                )}
                                            >
                                                {user.organizationRole}
                                            </Badge>
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                            {new Date(
                                                user.createdAt,
                                            ).toLocaleDateString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    ) : (
                        <div className="px-4.5 py-6 text-center">
                            <p className="font-sans text-[12px] text-dashboard-text-muted">
                                No users in this organization yet.
                            </p>
                        </div>
                    )}
                </div>

                {/* Workspaces */}
                {workspaces.length > 0 && (
                    <div className="bg-dashboard-surface rounded-xl border border-dashboard-border overflow-hidden">
                        <div className="px-4.5 py-3 border-b border-dashboard-border flex items-center gap-2">
                            <Layers className="h-4 w-4 text-(--accent)" />
                            <h2 className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary">
                                Workspaces ({workspaces.length})
                            </h2>
                        </div>
                        <table className="w-full">
                            <thead>
                                <tr className="border-b border-dashboard-border">
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Name
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Type
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Projects
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Members
                                    </th>
                                    <th className="px-4.5 py-2 text-left font-sans text-[8px] font-semibold uppercase tracking-wider text-dashboard-text-muted">
                                        Created
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {workspaces.map((ws) => (
                                    <tr
                                        key={ws.id}
                                        className="border-b border-dashboard-border-light last:border-0 hover:bg-accent-row-hover transition-colors"
                                    >
                                        <td className="px-4.5 py-2 font-sans text-[12px] font-[450] text-dashboard-text-primary">
                                            {ws.name}
                                        </td>
                                        <td className="px-4.5 py-2">
                                            <Badge
                                                variant="outline"
                                                className="text-[9px] font-semibold uppercase tracking-wide px-1.5 py-0 border-transparent text-dashboard-text-muted bg-muted/40"
                                            >
                                                {ws.isPersonal
                                                    ? 'Personal'
                                                    : 'Shared'}
                                            </Badge>
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {ws._count?.projects ?? 0}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[12px] text-dashboard-text-body">
                                            {ws._count?.memberships ?? 0}
                                        </td>
                                        <td className="px-4.5 py-2 font-sans text-[9px] text-dashboard-text-faint">
                                            {new Date(
                                                ws.createdAt,
                                            ).toLocaleDateString()}
                                        </td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
