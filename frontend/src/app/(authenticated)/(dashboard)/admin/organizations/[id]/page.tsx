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
} from 'lucide-react';
import { adminApi, brandingApi, type AdminOrganizationDetail } from '@/lib/api';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from '@/components/ui/table';

export default function AdminOrgDetailPage() {
    const params = useParams();
    const router = useRouter();
    const { getToken } = useAuth();
    const getTokenRef = useRef(getToken);
    getTokenRef.current = getToken;
    const orgId = params.id as string;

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

    useEffect(() => {
        const load = async () => {
            try {
                const token = await getTokenRef.current();
                if (!token) return;
                const res = await adminApi.getOrganization(token, orgId);
                if (res.data) setOrg(res.data);
                else toast.error('Organization not found');
            } catch {
                toast.error('Failed to load organization');
            } finally {
                setIsLoading(false);
            }
        };
        load();
    }, [orgId]);

    // Load branding data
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
                // Branding may not exist yet — silently ignore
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
            // Refetch branding to get the new logo URL
            const brandRes = await brandingApi.getBranding(token, orgId);
            if (brandRes.data) {
                setLogoUrl(brandRes.data.logoUrl ?? null);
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
                <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
            </div>
        );
    }

    return (
        <div className="flex-1 overflow-auto">
            <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
                {/* Header */}
                <div className="flex items-center justify-between">
                    <div className="flex items-center gap-4">
                        <Button
                            variant="ghost"
                            size="icon"
                            onClick={() => router.push('/admin')}
                        >
                            <ArrowLeft className="h-4 w-4" />
                        </Button>
                        <div className="flex items-center gap-3">
                            <div className="h-10 w-10 rounded-lg bg-muted flex items-center justify-center">
                                <Building2 className="h-5 w-5 text-muted-foreground" />
                            </div>
                            <div>
                                <h1 className="text-lg font-semibold flex items-center gap-2">
                                    {org.name}
                                    <Badge
                                        variant={
                                            org.active ? 'default' : 'outline'
                                        }
                                    >
                                        {org.active ? 'Active' : 'Inactive'}
                                    </Badge>
                                </h1>
                                <p className="text-xs text-muted-foreground font-mono">
                                    {org.slug} | {org.id}
                                </p>
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">
                            Active
                        </span>
                        <Switch
                            checked={org.active}
                            onCheckedChange={handleToggleActive}
                        />
                    </div>
                </div>

                {/* Metadata */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    {org.industry && (
                        <Card>
                            <CardContent className="p-3">
                                <p className="text-[10px] text-muted-foreground uppercase font-semibold">
                                    Industry
                                </p>
                                <p className="text-sm font-medium">
                                    {org.industry}
                                </p>
                            </CardContent>
                        </Card>
                    )}
                    {org.size && (
                        <Card>
                            <CardContent className="p-3">
                                <p className="text-[10px] text-muted-foreground uppercase font-semibold">
                                    Size
                                </p>
                                <p className="text-sm font-medium">
                                    {org.size}
                                </p>
                            </CardContent>
                        </Card>
                    )}
                    <Card>
                        <CardContent className="p-3">
                            <p className="text-[10px] text-muted-foreground uppercase font-semibold">
                                Created
                            </p>
                            <p className="text-sm font-medium">
                                {new Date(org.createdAt).toLocaleDateString()}
                            </p>
                        </CardContent>
                    </Card>
                    <Card>
                        <CardContent className="p-3">
                            <p className="text-[10px] text-muted-foreground uppercase font-semibold">
                                Updated
                            </p>
                            <p className="text-sm font-medium">
                                {new Date(org.updatedAt).toLocaleDateString()}
                            </p>
                        </CardContent>
                    </Card>
                </div>

                {/* Counts */}
                <div className="grid grid-cols-3 md:grid-cols-6 gap-3">
                    {[
                        {
                            label: 'Documents',
                            value: org._count?.documents,
                            icon: FileText,
                        },
                        {
                            label: 'Chats',
                            value: org._count?.chatConversations,
                            icon: MessageSquare,
                        },
                        {
                            label: 'Projects',
                            value: org._count?.projects,
                            icon: FolderKanban,
                        },
                        {
                            label: 'Service Jobs',
                            value: org._count?.serviceJobs,
                            icon: Briefcase,
                        },
                        {
                            label: 'Agent Tasks',
                            value: org._count?.agentTasks,
                            icon: Zap,
                        },
                        {
                            label: 'Users',
                            value: (org.users ?? []).length,
                            icon: Users,
                        },
                    ].map((item) => (
                        <Card key={item.label}>
                            <CardContent className="p-3 flex items-center gap-2">
                                <item.icon className="h-4 w-4 text-muted-foreground" />
                                <div>
                                    <p className="text-lg font-bold">
                                        {item.value}
                                    </p>
                                    <p className="text-[10px] text-muted-foreground">
                                        {item.label}
                                    </p>
                                </div>
                            </CardContent>
                        </Card>
                    ))}
                </div>

                {/* Resource Limits */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-sm">
                            Resource Limits
                        </CardTitle>
                    </CardHeader>
                    <CardContent>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                            <div>
                                <label className="text-xs text-muted-foreground block mb-1.5">
                                    User Limit
                                </label>
                                <Input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={userLimit}
                                    onChange={(e) =>
                                        setUserLimit(e.target.value)
                                    }
                                />
                            </div>
                            <div>
                                <label className="text-xs text-muted-foreground block mb-1.5">
                                    Document Limit
                                </label>
                                <Input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={documentLimit}
                                    onChange={(e) =>
                                        setDocumentLimit(e.target.value)
                                    }
                                />
                            </div>
                            <div>
                                <label className="text-xs text-muted-foreground block mb-1.5">
                                    Chat Limit
                                </label>
                                <Input
                                    type="number"
                                    placeholder="Unlimited"
                                    value={chatLimit}
                                    onChange={(e) =>
                                        setChatLimit(e.target.value)
                                    }
                                />
                            </div>
                        </div>
                        <div className="mt-4">
                            <Button
                                size="sm"
                                onClick={handleSaveLimits}
                                disabled={saving}
                            >
                                <Save className="h-3.5 w-3.5 mr-1.5" />
                                {saving ? 'Saving...' : 'Save Limits'}
                            </Button>
                        </div>
                    </CardContent>
                </Card>

                {/* Branding */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-sm flex items-center gap-2">
                            <Palette className="h-4 w-4" />
                            Branding
                        </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-6">
                        {/* Logo */}
                        <div>
                            <p className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary mb-3">
                                Logo
                            </p>
                            <div className="flex items-center gap-4">
                                {logoUrl ? (
                                    <img
                                        src={logoUrl}
                                        alt="Organization logo"
                                        className="h-16 w-16 rounded-lg object-cover border border-dashboard-border"
                                    />
                                ) : (
                                    <div className="h-16 w-16 rounded-lg border border-dashed border-dashboard-border flex items-center justify-center">
                                        <Building2 className="h-6 w-6 text-dashboard-text-muted" />
                                    </div>
                                )}
                                <div className="flex items-center gap-2">
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={uploadingLogo}
                                        className="text-[12px] border-dashboard-border"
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
                                    >
                                        {uploadingLogo ? (
                                            <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                        ) : (
                                            <Upload className="h-3.5 w-3.5 mr-1.5" />
                                        )}
                                        Upload Logo
                                    </Button>
                                    {logoUrl && (
                                        <Button
                                            variant="outline"
                                            size="sm"
                                            disabled={deletingLogo}
                                            className="text-[12px] border-dashboard-border text-status-urgent hover:text-status-urgent"
                                            onClick={handleDeleteLogo}
                                        >
                                            {deletingLogo ? (
                                                <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                                            ) : (
                                                <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                                            )}
                                            Remove Logo
                                        </Button>
                                    )}
                                </div>
                            </div>
                        </div>

                        <Separator />

                        {/* Colors */}
                        <div>
                            <p className="text-[14px] font-semibold tracking-tight text-dashboard-text-primary mb-3">
                                Colors
                            </p>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <div>
                                    <label className="text-xs text-muted-foreground block mb-1.5">
                                        Brand Color
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="color"
                                            value={brandColor}
                                            onChange={(e) =>
                                                setBrandColor(e.target.value)
                                            }
                                            className="h-9 w-9 rounded border border-dashboard-border cursor-pointer p-0.5"
                                        />
                                        <Input
                                            value={brandColor}
                                            onChange={(e) =>
                                                setBrandColor(e.target.value)
                                            }
                                            placeholder="#000000"
                                            className="text-[12px] font-mono border-dashboard-border text-dashboard-text-body max-w-30"
                                        />
                                    </div>
                                </div>
                                <div>
                                    <label className="text-xs text-muted-foreground block mb-1.5">
                                        Accent Color
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="color"
                                            value={accentColor}
                                            onChange={(e) =>
                                                setAccentColor(e.target.value)
                                            }
                                            className="h-9 w-9 rounded border border-dashboard-border cursor-pointer p-0.5"
                                        />
                                        <Input
                                            value={accentColor}
                                            onChange={(e) =>
                                                setAccentColor(e.target.value)
                                            }
                                            placeholder="#3b82f6"
                                            className="text-[12px] font-mono border-dashboard-border text-dashboard-text-body max-w-30"
                                        />
                                    </div>
                                </div>
                            </div>
                            <div className="mt-4">
                                <Button
                                    size="sm"
                                    onClick={handleSaveBranding}
                                    disabled={savingBranding}
                                >
                                    <Save className="h-3.5 w-3.5 mr-1.5" />
                                    {savingBranding
                                        ? 'Saving...'
                                        : 'Save Colors'}
                                </Button>
                            </div>
                        </div>
                    </CardContent>
                </Card>

                <Separator />

                {/* Users */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-sm flex items-center gap-2">
                            <Users className="h-4 w-4" />
                            Users ({(org.users ?? []).length})
                        </CardTitle>
                    </CardHeader>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Name</TableHead>
                                <TableHead>Email</TableHead>
                                <TableHead>Role</TableHead>
                                <TableHead>Guest Expiry</TableHead>
                                <TableHead>Joined</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {(org.users ?? []).map((user) => (
                                <TableRow key={user.id}>
                                    <TableCell className="font-medium">
                                        {user.firstName} {user.lastName}
                                    </TableCell>
                                    <TableCell className="text-muted-foreground">
                                        {user.email}
                                    </TableCell>
                                    <TableCell>
                                        <Badge
                                            variant={
                                                user.organizationRole ===
                                                'ADMIN'
                                                    ? 'default'
                                                    : user.organizationRole ===
                                                        'GUEST'
                                                      ? 'outline'
                                                      : 'secondary'
                                            }
                                            className="text-[10px]"
                                        >
                                            {user.organizationRole}
                                        </Badge>
                                    </TableCell>
                                    <TableCell className="text-xs text-muted-foreground">
                                        {user.guestExpiresAt
                                            ? new Date(
                                                  user.guestExpiresAt,
                                              ).toLocaleDateString()
                                            : '-'}
                                    </TableCell>
                                    <TableCell className="text-xs text-muted-foreground">
                                        {new Date(
                                            user.createdAt,
                                        ).toLocaleDateString()}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Card>

                {/* Workspaces */}
                <Card>
                    <CardHeader className="pb-3">
                        <CardTitle className="text-sm flex items-center gap-2">
                            <Layers className="h-4 w-4" />
                            Workspaces ({(org.workspaces ?? []).length})
                        </CardTitle>
                    </CardHeader>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead>Name</TableHead>
                                <TableHead>Type</TableHead>
                                <TableHead>Projects</TableHead>
                                <TableHead>Members</TableHead>
                                <TableHead>Created</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {(org.workspaces ?? []).map((ws) => (
                                <TableRow key={ws.id}>
                                    <TableCell className="font-medium">
                                        {ws.name}
                                    </TableCell>
                                    <TableCell>
                                        <Badge
                                            variant="secondary"
                                            className="text-[10px]"
                                        >
                                            {ws.isPersonal
                                                ? 'Personal'
                                                : 'Shared'}
                                        </Badge>
                                    </TableCell>
                                    <TableCell>{ws._count.projects}</TableCell>
                                    <TableCell>
                                        {ws._count.memberships}
                                    </TableCell>
                                    <TableCell className="text-xs text-muted-foreground">
                                        {new Date(
                                            ws.createdAt,
                                        ).toLocaleDateString()}
                                    </TableCell>
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </Card>
            </div>
        </div>
    );
}
