'use client';

import { useState, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { useAuth, useClerk, useUser as useClerkUser } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
    CheckCircle2,
    Building2,
    Share2,
    UserPlus,
    ChevronLeft,
    X,
    User,
    ArrowRight,
} from 'lucide-react';
import { sharepointApi, userApi, organizationApi } from '@/lib/api';
import { Textarea } from '@/components/ui/textarea';
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from '@/components/ui/select';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Progress } from '@/components/ui/progress';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Spinner } from '@/components/ui/spinner';

interface SharePointSite {
    id: string;
    name: string;
    displayName: string;
    webUrl: string;
    description?: string;
}

const STEPS = [
    { id: 0, title: 'Your profile', icon: User },
    { id: 1, title: 'Create organization', icon: Building2 },
    { id: 2, title: 'Connect SharePoint', icon: Share2 },
    { id: 3, title: 'Invite members', icon: UserPlus },
];

const STEP_HEADINGS = [
    {
        title: 'Tell us about yourself',
        description:
            "We'll use your name to personalize your workspace and address you in research drafts.",
    },
    {
        title: 'Create your organization',
        description: 'Set up your organization to get started with Wavv.',
    },
    {
        title: 'Connect SharePoint sites',
        description: 'Choose the SharePoint sites you want to audit with AI.',
    },
    {
        title: 'Invite your team',
        description: 'Invite colleagues to join your organization (optional).',
    },
];

const INDUSTRY_OPTIONS = [
    'Accounting',
    'Banking & Finance',
    'Consulting',
    'Government',
    'Healthcare',
    'Insurance',
    'Law',
    'Manufacturing',
    'Non-Profit',
    'Real Estate',
    'Technology',
    'Other',
];

const SIZE_OPTIONS = ['1–10', '11–50', '51–200', '201–500', '500+'];

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function OnboardingPage() {
    const { isLoaded, isSignedIn, getToken } = useAuth();
    const { isLoaded: isClerkUserLoaded, user: clerkUser } = useClerkUser();
    const { signOut } = useClerk();
    const router = useRouter();

    // Multi-step state
    const [currentStep, setCurrentStep] = useState(0);

    // Step 0: Organization + user details
    const [orgName, setOrgName] = useState('');
    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [userEmail, setUserEmail] = useState('');
    const [isOrgCreated, setIsOrgCreated] = useState(false);
    const [createdOrgId, setCreatedOrgId] = useState<string | null>(null);

    // Step 1: Complete organization profile
    const [orgIndustry, setOrgIndustry] = useState('');
    const [orgSize, setOrgSize] = useState('');
    const [orgDescription, setOrgDescription] = useState('');

    // Step 2: SharePoint sites
    const [sites, setSites] = useState<SharePointSite[]>([]);
    const [selectedSiteIds, setSelectedSiteIds] = useState<Set<string>>(
        new Set(),
    );
    const [isLoadingSites, setIsLoadingSites] = useState(false);

    // Step 3: Member invitations
    const [memberEmails, setMemberEmails] = useState<string[]>(['']);

    // General loading states
    const [isLoading, setIsLoading] = useState(true);
    const [isSaving, setIsSaving] = useState(false);

    // Exit dialog state
    const [showExitDialog, setShowExitDialog] = useState(false);
    const [isExiting, setIsExiting] = useState(false);

    // Prevent checkOnboardingStatus from re-running after the initial check
    const hasCheckedStatusRef = useRef(false);
    const hasPrefilledRef = useRef(false);

    // Auth check + one-time onboarding status check + server-side prefill
    useEffect(() => {
        if (!isLoaded) return;

        if (!isSignedIn) {
            router.push('/sign-in');
            return;
        }

        // Only run the status check once
        if (hasCheckedStatusRef.current) return;
        hasCheckedStatusRef.current = true;

        const checkOnboardingStatus = async () => {
            try {
                const profileRes = await fetch('/api/auth/me');
                if (profileRes.ok && !hasPrefilledRef.current) {
                    hasPrefilledRef.current = true;
                    const profile = await profileRes.json();
                    if (profile.email) setUserEmail(profile.email);
                    if (profile.firstName) setFirstName(profile.firstName);
                    if (profile.lastName) setLastName(profile.lastName);
                }

                const token = await getToken();
                if (!token) {
                    setIsLoading(false);
                    return;
                }

                const response = await userApi.getMe(token);
                if (response.data?.organization) {
                    router.push('/home');
                    return;
                }

                setIsLoading(false);
            } catch {
                setIsLoading(false);
            }
        };

        checkOnboardingStatus();
    }, [isLoaded, isSignedIn, router, getToken]);

    const loadSites = async () => {
        try {
            setIsLoadingSites(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            const response = await sharepointApi.getSites(token);
            if (response.data?.sites) {
                setSites(response.data.sites);
            }
        } catch (err) {
            console.error('Error loading SharePoint sites:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to load SharePoint sites',
            );
        } finally {
            setIsLoadingSites(false);
        }
    };

    // Load sites when moving to step 2
    useEffect(() => {
        if (currentStep === 2 && sites.length === 0) {
            loadSites();
        }
    }, [currentStep]);

    const handleCreateOrganization = async () => {
        if (!orgName.trim()) {
            toast.error('Please enter an organization name');
            return;
        }

        const email = userEmail;

        if (!email) {
            toast.error(
                'Could not retrieve your email address. Please refresh and try again.',
            );
            return;
        }

        try {
            setIsSaving(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                return;
            }

            const response = await userApi.completeOnboarding(token, {
                email,
                firstName: firstName.trim(),
                lastName: lastName.trim(),
                organizationName: orgName.trim(),
            });

            if (clerkUser) {
                await clerkUser.update({
                    firstName: firstName.trim(),
                    lastName: lastName.trim(),
                });
            }

            const orgId = response.data?.organization?.id;
            setIsOrgCreated(true);
            if (orgId) {
                setCreatedOrgId(orgId);
                if (orgIndustry || orgSize || orgDescription.trim()) {
                    await organizationApi.updateDetails(token, orgId, {
                        industry: orgIndustry || undefined,
                        size: orgSize || undefined,
                        description: orgDescription.trim() || undefined,
                    });
                }
            }
            toast.success('Organization created successfully');
            setCurrentStep(2);
        } catch (err) {
            console.error('Error creating organization:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to create organization',
            );
        } finally {
            setIsSaving(false);
        }
    };

    const toggleSite = (siteId: string) => {
        const newSelected = new Set(selectedSiteIds);
        if (newSelected.has(siteId)) {
            newSelected.delete(siteId);
        } else {
            newSelected.add(siteId);
        }
        setSelectedSiteIds(newSelected);
    };

    const handleSharePointNext = () => {
        if (selectedSiteIds.size === 0) {
            toast.error('Please select at least one SharePoint site');
            return;
        }
        setCurrentStep(3);
    };

    const handleSharePointSkip = () => {
        setCurrentStep(3);
    };

    const handleAddEmail = () => {
        setMemberEmails([...memberEmails, '']);
    };

    const handleRemoveEmail = (index: number) => {
        if (memberEmails.length > 1) {
            setMemberEmails(memberEmails.filter((_, i) => i !== index));
        }
    };

    const handleEmailChange = (index: number, value: string) => {
        const newEmails = [...memberEmails];
        newEmails[index] = value;
        setMemberEmails(newEmails);
    };

    const handleFinish = async () => {
        if (isSaving) return;

        try {
            setIsSaving(true);
            const token = await getToken();
            if (!token) {
                toast.error('Authentication required');
                setIsSaving(false);
                return;
            }

            if (selectedSiteIds.size > 0) {
                const selectedSites = sites
                    .filter((site) => selectedSiteIds.has(site.id))
                    .map((site) => ({
                        id: site.id,
                        name: site.displayName || site.name,
                        webUrl: site.webUrl,
                    }));
                await sharepointApi.saveSelectedSites(token, selectedSites);
            }

            const validEmails = memberEmails.filter(
                (email) => email.trim() !== '',
            );
            if (validEmails.length > 0 && createdOrgId) {
                const inviteResults = await Promise.allSettled(
                    validEmails.map((email) =>
                        organizationApi.inviteMember(
                            token,
                            createdOrgId,
                            email.trim(),
                        ),
                    ),
                );
                const failed = inviteResults.filter(
                    (r) => r.status === 'rejected',
                ).length;
                if (failed > 0) {
                    toast.warning(
                        `${validEmails.length - failed} invitation(s) sent. ${failed} failed.`,
                    );
                } else {
                    toast.success(
                        `${validEmails.length} invitation(s) sent successfully`,
                    );
                }
            }

            toast.success('Onboarding completed successfully!');
            router.push('/home');
        } catch (err) {
            console.error('Error completing onboarding:', err);
            toast.error(
                err instanceof Error
                    ? err.message
                    : 'Failed to complete onboarding',
            );
            setIsSaving(false);
        }
    };

    const handleExitOnboarding = async () => {
        try {
            setIsExiting(true);
            const token = await getToken();

            if (token) {
                try {
                    await userApi.abandonOnboarding(token);
                } catch {
                    // Ignore errors from abandon — still sign out
                }
            }

            toast.success('Setup cancelled');
            await signOut();
            router.push('/');
        } catch (err) {
            console.error('Error abandoning onboarding:', err);
            toast.error(
                err instanceof Error ? err.message : 'Failed to exit setup',
            );
            setIsExiting(false);
            setShowExitDialog(false);
        }
    };

    const handleProfileContinue = () => {
        if (!firstName.trim()) {
            toast.error('Please enter your first name');
            return;
        }
        if (!lastName.trim()) {
            toast.error('Please enter your last name');
            return;
        }
        setCurrentStep(1);
    };

    const canProceedFromStep = (step: number): boolean => {
        switch (step) {
            case 0:
                return !!firstName.trim() && !!lastName.trim();
            case 1:
                return isOrgCreated;
            case 2:
                return selectedSiteIds.size > 0;
            case 3:
                return true;
            default:
                return false;
        }
    };

    if (!isLoaded || !isClerkUserLoaded || isLoading) {
        return null;
    }

    if (!isSignedIn) {
        return null;
    }

    // Estimate remaining time based on current step
    const estimatedMinutes = Math.max(1, 4 - currentStep);

    const renderStepContent = () => {
        switch (currentStep) {
            case 0:
                return (
                    <div className="space-y-6">
                        <div className="grid grid-cols-2 gap-5">
                            <div className="space-y-2">
                                <Label
                                    htmlFor="first-name"
                                    className="text-[13px] font-medium text-gray-900"
                                >
                                    First name{' '}
                                    <span className="text-destructive">*</span>
                                </Label>
                                <Input
                                    id="first-name"
                                    placeholder="First name"
                                    value={firstName}
                                    onChange={(e) =>
                                        setFirstName(e.target.value)
                                    }
                                    className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-primary focus:ring-[color:var(--primary)] transition-colors rounded-lg"
                                />
                            </div>
                            <div className="space-y-2">
                                <Label
                                    htmlFor="last-name"
                                    className="text-[13px] font-medium text-gray-900"
                                >
                                    Last name{' '}
                                    <span className="text-destructive">*</span>
                                </Label>
                                <Input
                                    id="last-name"
                                    placeholder="Last name"
                                    value={lastName}
                                    onChange={(e) =>
                                        setLastName(e.target.value)
                                    }
                                    className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-primary focus:ring-[color:var(--primary)] transition-colors rounded-lg"
                                />
                            </div>
                        </div>
                    </div>
                );

            case 1:
                return (
                    <div className="space-y-5">
                        <div className="space-y-2">
                            <Label
                                htmlFor="org-name"
                                className="text-[13px] font-medium text-gray-900"
                            >
                                Organization name{' '}
                                <span className="text-destructive">*</span>
                            </Label>
                            <Input
                                id="org-name"
                                placeholder="Enter organization name"
                                value={orgName}
                                onChange={(e) => setOrgName(e.target.value)}
                                disabled={isOrgCreated}
                                className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-primary focus:ring-[color:var(--primary)] transition-colors rounded-lg"
                            />
                        </div>
                        <div className="grid grid-cols-2 gap-5">
                            <div className="space-y-2">
                                <Label
                                    htmlFor="org-industry"
                                    className="text-[13px] font-medium text-gray-900"
                                >
                                    Industry
                                </Label>
                                <Select
                                    value={orgIndustry}
                                    onValueChange={setOrgIndustry}
                                    disabled={isOrgCreated}
                                >
                                    <SelectTrigger
                                        id="org-industry"
                                        className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 rounded-lg"
                                    >
                                        <SelectValue placeholder="Select industry" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {INDUSTRY_OPTIONS.map((opt) => (
                                            <SelectItem key={opt} value={opt}>
                                                {opt}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                            <div className="space-y-2">
                                <Label
                                    htmlFor="org-size"
                                    className="text-[13px] font-medium text-gray-900"
                                >
                                    Company size
                                </Label>
                                <Select
                                    value={orgSize}
                                    onValueChange={setOrgSize}
                                    disabled={isOrgCreated}
                                >
                                    <SelectTrigger
                                        id="org-size"
                                        className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 rounded-lg"
                                    >
                                        <SelectValue placeholder="Select size" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {SIZE_OPTIONS.map((opt) => (
                                            <SelectItem key={opt} value={opt}>
                                                {opt}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                            </div>
                        </div>
                        <div className="space-y-2">
                            <Label
                                htmlFor="org-description"
                                className="text-[13px] font-medium text-gray-900"
                            >
                                Description
                            </Label>
                            <Textarea
                                id="org-description"
                                placeholder="What does your organization do?"
                                value={orgDescription}
                                onChange={(e) =>
                                    setOrgDescription(e.target.value)
                                }
                                disabled={isOrgCreated}
                                rows={3}
                                className="px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-primary focus:ring-[color:var(--primary)] transition-colors rounded-lg resize-none"
                            />
                        </div>
                    </div>
                );

            case 2:
                return (
                    <div>
                        {isLoadingSites ? (
                            <div className="flex flex-col items-center justify-center py-12">
                                <Spinner
                                    size="lg"
                                    className="text-(--accent)"
                                />
                                <p className="font-sans text-[13px] text-gray-500 mt-3">
                                    Loading SharePoint sites...
                                </p>
                            </div>
                        ) : sites.length === 0 ? (
                            <div className="text-center py-10">
                                <div className="w-14 h-14 mx-auto mb-3 rounded-full bg-gray-100 flex items-center justify-center">
                                    <Share2 className="w-7 h-7 text-gray-500" />
                                </div>
                                <p className="font-sans text-[14px] text-gray-800 mb-3">
                                    No SharePoint sites found. Make sure you
                                    have access to SharePoint sites.
                                </p>
                                <div className="flex items-center justify-center gap-3">
                                    <Button
                                        variant="outline"
                                        onClick={loadSites}
                                        className="h-9 px-5 font-sans text-[13px] font-medium border-gray-200 text-gray-900 hover:bg-gray-50 hover:border-primary transition-colors rounded-full cursor-pointer"
                                    >
                                        Retry
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <ScrollArea className="h-70 pr-3">
                                <div className="space-y-2">
                                    {sites.map((site) => {
                                        const isSelected = selectedSiteIds.has(
                                            site.id,
                                        );
                                        return (
                                            <div
                                                key={site.id}
                                                className={`p-3 border rounded-lg cursor-pointer transition-all duration-200 ${
                                                    isSelected
                                                        ? 'border-primary bg-gray-50'
                                                        : 'border-gray-200 hover:border-gray-300 hover:bg-gray-50'
                                                }`}
                                                onClick={() =>
                                                    toggleSite(site.id)
                                                }
                                            >
                                                <div className="flex items-start gap-2.5">
                                                    <div className="mt-0.5">
                                                        {isSelected ? (
                                                            <CheckCircle2 className="h-4 w-4 text-primary" />
                                                        ) : (
                                                            <div className="h-4 w-4 rounded-full border-2 border-gray-300" />
                                                        )}
                                                    </div>
                                                    <div className="flex-1 min-w-0">
                                                        <h3 className="text-[13px] font-medium text-gray-900 truncate">
                                                            {site.displayName ||
                                                                site.name}
                                                        </h3>
                                                        <p className="font-sans text-[11px] text-gray-500 truncate mt-0.5">
                                                            {site.webUrl}
                                                        </p>
                                                        {site.description && (
                                                            <p className="font-sans text-[11px] text-gray-800 mt-1 line-clamp-1">
                                                                {
                                                                    site.description
                                                                }
                                                            </p>
                                                        )}
                                                    </div>
                                                </div>
                                            </div>
                                        );
                                    })}
                                </div>
                            </ScrollArea>
                        )}
                        {sites.length > 0 && (
                            <p className="font-sans text-[11px] text-gray-500 mt-3">
                                {selectedSiteIds.size} site
                                {selectedSiteIds.size !== 1 ? 's' : ''} selected
                            </p>
                        )}
                    </div>
                );

            case 3:
                return (
                    <div className="space-y-4">
                        <div className="space-y-2.5">
                            {memberEmails.map((email, index) => (
                                <div key={index} className="flex gap-2">
                                    <Input
                                        type="email"
                                        placeholder="colleague@example.com"
                                        value={email}
                                        onChange={(e) =>
                                            handleEmailChange(
                                                index,
                                                e.target.value,
                                            )
                                        }
                                        className="h-10 px-3.5 font-sans text-[14px] bg-card border-gray-200 text-gray-900 placeholder:text-gray-400 focus:border-primary focus:ring-[color:var(--primary)] transition-colors rounded-lg"
                                    />
                                    {memberEmails.length > 1 && (
                                        <Button
                                            variant="outline"
                                            size="icon"
                                            onClick={() =>
                                                handleRemoveEmail(index)
                                            }
                                            className="h-10 w-10 border-gray-200 text-gray-500 hover:border-destructive hover:text-destructive hover:bg-gray-50 transition-colors rounded-lg cursor-pointer"
                                        >
                                            <X className="h-4 w-4" />
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </div>
                        <Button
                            variant="outline"
                            onClick={handleAddEmail}
                            className="w-full h-10 font-sans text-[13px] font-medium border-gray-200 text-gray-900 hover:bg-gray-50 hover:border-gray-300 transition-colors rounded-lg cursor-pointer"
                        >
                            <UserPlus className="mr-2 h-4 w-4" />
                            Add another email
                        </Button>
                    </div>
                );

            default:
                return null;
        }
    };

    // Determine primary action for current step
    const handlePrimaryAction = () => {
        switch (currentStep) {
            case 0:
                handleProfileContinue();
                break;
            case 1:
                handleCreateOrganization();
                break;
            case 2:
                handleSharePointNext();
                break;
            case 3:
                handleFinish();
                break;
        }
    };

    const primaryActionLabel = () => {
        if (isSaving && currentStep === 1) return 'Creating...';
        if (isSaving && currentStep === 3) return 'Finishing...';
        if (isOrgCreated && currentStep === 1) return 'Created';
        if (currentStep === 3) return 'Complete setup';
        return 'Continue';
    };

    const isPrimaryDisabled = () => {
        switch (currentStep) {
            case 0:
                return !firstName.trim() || !lastName.trim();
            case 1:
                return isSaving || !orgName.trim() || isOrgCreated;
            case 2:
                return selectedSiteIds.size === 0;
            case 3:
                return isSaving;
            default:
                return false;
        }
    };

    // Whether the current step can be skipped
    const canSkipStep = currentStep === 0 || currentStep === 2;

    const handleSkip = () => {
        if (currentStep === 2) {
            handleSharePointSkip();
        } else {
            setCurrentStep(currentStep + 1);
        }
    };

    return (
        <div className="min-h-screen bg-background flex items-center justify-center py-12 px-4 overflow-auto">
            <div className="w-full max-w-[680px] space-y-10">
                {/* Header */}
                <motion.div
                    className="text-center space-y-3"
                    initial={{ opacity: 0, y: 14 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                        duration: 0.5,
                        delay: 0.15,
                        ease: EASING,
                    }}
                >
                    <p className="eyebrow text-gray-500">Getting started</p>
                    <h1 className="text-[36px] font-normal tracking-[-0.02em] leading-[1.15] text-gray-900">
                        Welcome to{' '}
                        <span className="font-serif italic">Wavv</span>
                    </h1>
                    <p className="text-[15px] text-gray-500 mt-1">
                        Let&apos;s get you set up in just a few steps.
                    </p>
                </motion.div>

                {/* Step Indicator */}
                <motion.div
                    className="flex items-center justify-center"
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                        duration: 0.4,
                        delay: 0.21,
                        ease: EASING,
                    }}
                >
                    {STEPS.map((step, index) => {
                        const StepIcon = step.icon;
                        const isActive = currentStep === index;
                        const isCompleted =
                            canProceedFromStep(index) && currentStep > index;

                        return (
                            <div key={step.id} className="flex items-center">
                                <div className="flex flex-col items-center gap-2">
                                    <div
                                        className={`w-11 h-11 rounded-full flex items-center justify-center transition-all duration-300 ${
                                            isActive
                                                ? 'bg-primary text-white'
                                                : isCompleted
                                                  ? 'bg-primary text-white'
                                                  : 'bg-card text-gray-400 border border-gray-200'
                                        }`}
                                    >
                                        {isCompleted ? (
                                            <CheckCircle2 className="h-5 w-5" />
                                        ) : (
                                            <StepIcon className="h-5 w-5" />
                                        )}
                                    </div>
                                    <div className="text-center">
                                        <span
                                            className={`block text-[12px] font-medium transition-colors ${
                                                isActive || isCompleted
                                                    ? 'text-gray-900'
                                                    : 'text-gray-400'
                                            }`}
                                        >
                                            {step.title}
                                        </span>
                                        <span
                                            className={`block text-[11px] font-mono transition-colors ${
                                                isActive || isCompleted
                                                    ? 'text-gray-500'
                                                    : 'text-gray-300'
                                            }`}
                                        >
                                            {String(index + 1).padStart(2, '0')}
                                        </span>
                                    </div>
                                </div>
                                {index < STEPS.length - 1 && (
                                    <div
                                        className={`w-14 h-px mx-3 mb-8 border-t border-dashed transition-all duration-300 ${
                                            isCompleted
                                                ? 'border-gray-400'
                                                : 'border-gray-200'
                                        }`}
                                    />
                                )}
                            </div>
                        );
                    })}
                </motion.div>

                {/* Progress Bar */}
                <motion.div
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.4, delay: 0.24, ease: EASING }}
                >
                    <Progress
                        value={((currentStep + 1) / STEPS.length) * 100}
                        className="h-[3px] bg-gray-200 rounded-full *:data-[slot=progress-indicator]:bg-primary *:data-[slot=progress-indicator]:transition-all *:data-[slot=progress-indicator]:duration-500"
                    />
                </motion.div>

                {/* Card */}
                <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{
                        duration: 0.5,
                        delay: 0.27,
                        ease: EASING,
                    }}
                >
                    <div className="bg-card border border-gray-200 rounded-xl overflow-hidden">
                        {/* Card Header */}
                        <div className="px-8 pt-7 pb-5">
                            <div className="flex items-start justify-between">
                                <div className="space-y-2">
                                    <p className="eyebrow text-gray-500">
                                        Step {currentStep + 1} of {STEPS.length}
                                    </p>
                                    <h2 className="text-[24px] font-serif font-normal tracking-[-0.01em] leading-[1.2] text-gray-900">
                                        {STEP_HEADINGS[currentStep].title}
                                    </h2>
                                    <p className="text-[14px] leading-[1.6] text-gray-500 max-w-md">
                                        {STEP_HEADINGS[currentStep].description}
                                    </p>
                                </div>
                                <button
                                    onClick={() => setShowExitDialog(true)}
                                    disabled={isExiting || isSaving}
                                    className="flex items-center gap-1.5 text-[13px] text-gray-500 hover:text-gray-900 transition-colors cursor-pointer shrink-0 mt-1"
                                >
                                    <X className="h-3.5 w-3.5" />
                                    Exit setup
                                </button>
                            </div>
                        </div>

                        {/* Divider */}
                        <div className="mx-8 border-t border-gray-200" />

                        {/* Card Content */}
                        <div className="px-8 py-6">{renderStepContent()}</div>

                        {/* Divider */}
                        <div className="mx-8 border-t border-gray-200" />

                        {/* Card Footer */}
                        <div className="px-8 py-5 flex items-center justify-between">
                            <div className="flex items-center gap-4">
                                {currentStep > 0 && (
                                    <Button
                                        variant="ghost"
                                        onClick={() =>
                                            setCurrentStep(currentStep - 1)
                                        }
                                        disabled={isSaving}
                                        className="h-9 px-0 font-sans text-[13px] font-medium text-gray-500 hover:text-gray-900 hover:bg-transparent transition-colors cursor-pointer"
                                    >
                                        <ChevronLeft className="mr-1 h-4 w-4" />
                                        Back
                                    </Button>
                                )}
                                {currentStep === 0 && (
                                    <p className="text-[13px] text-gray-500">
                                        <span className="font-semibold text-gray-900">
                                            Step {currentStep + 1}
                                        </span>{' '}
                                        of {STEPS.length}
                                        <span className="mx-1.5 text-gray-300">
                                            ·
                                        </span>
                                        about {estimatedMinutes} minute
                                        {estimatedMinutes !== 1 ? 's' : ''} left
                                    </p>
                                )}
                                {currentStep > 0 && (
                                    <p className="text-[13px] text-gray-500">
                                        <span className="font-semibold text-gray-900">
                                            Step {currentStep + 1}
                                        </span>{' '}
                                        of {STEPS.length}
                                    </p>
                                )}
                            </div>
                            <div className="flex items-center gap-3">
                                {canSkipStep && (
                                    <button
                                        onClick={handleSkip}
                                        className="text-[13px] font-medium text-gray-500 hover:text-gray-900 transition-colors cursor-pointer"
                                    >
                                        Skip for now
                                    </button>
                                )}
                                <Button
                                    onClick={handlePrimaryAction}
                                    disabled={isPrimaryDisabled()}
                                    className="h-10 px-6 font-sans text-[13px] font-medium bg-primary hover:bg-primary/90 text-white rounded-full transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                                >
                                    {isSaving ? (
                                        <>
                                            <Spinner
                                                size="sm"
                                                className="mr-2 text-current"
                                            />
                                            {primaryActionLabel()}
                                        </>
                                    ) : isOrgCreated && currentStep === 1 ? (
                                        <>
                                            <CheckCircle2 className="mr-2 h-4 w-4" />
                                            {primaryActionLabel()}
                                        </>
                                    ) : (
                                        <>
                                            {primaryActionLabel()}
                                            <ArrowRight className="ml-2 h-4 w-4" />
                                        </>
                                    )}
                                </Button>
                            </div>
                        </div>
                    </div>
                </motion.div>

                {/* Exit Confirmation Dialog */}
                <Dialog open={showExitDialog} onOpenChange={setShowExitDialog}>
                    <DialogContent className="bg-card border-gray-200 rounded-xl shadow-sm">
                        <DialogHeader>
                            <DialogTitle className="font-semibold tracking-[-0.02em] text-gray-900">
                                Exit Setup?
                            </DialogTitle>
                            <DialogDescription className="text-[14px] leading-[1.7] text-gray-500 mt-1.5">
                                Are you sure you want to exit the setup process?
                                Any progress you&apos;ve made will be lost.
                            </DialogDescription>
                        </DialogHeader>
                        <DialogFooter className="gap-2 sm:gap-2 mt-5">
                            <Button
                                variant="outline"
                                onClick={() => setShowExitDialog(false)}
                                disabled={isExiting}
                                className="h-9 px-5 font-sans text-[13px] font-medium border-gray-200 text-gray-900 hover:bg-gray-50 hover:border-primary transition-colors rounded-full cursor-pointer"
                            >
                                Continue setup
                            </Button>
                            <Button
                                variant="destructive"
                                onClick={handleExitOnboarding}
                                disabled={isExiting}
                                className="h-9 px-5 font-sans text-[13px] font-medium bg-[var(--destructive)] hover:bg-[var(--destructive)]/90 text-white rounded-full transition-all disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                            >
                                {isExiting ? (
                                    <>
                                        <Spinner
                                            size="sm"
                                            className="mr-2 text-current"
                                        />
                                        Exiting...
                                    </>
                                ) : (
                                    'Exit'
                                )}
                            </Button>
                        </DialogFooter>
                    </DialogContent>
                </Dialog>
            </div>
        </div>
    );
}
