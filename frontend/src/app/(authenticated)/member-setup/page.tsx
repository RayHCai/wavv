'use client';

import { useEffect, useState } from 'react';
import { useAuth, useUser } from '@clerk/nextjs';
import { useRouter } from 'next/navigation';
import { motion } from 'framer-motion';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from '@/components/ui/card';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Field } from '@/components/ui/field';
import { Separator } from '@/components/ui/separator';
import { Spinner } from '@/components/ui/spinner';
import { User } from 'lucide-react';
import { userApi } from '@/lib/api';
import { toast } from 'sonner';

const EASING = [0.22, 0.8, 0.26, 1] as const;

export default function MemberSetupPage() {
    const { isLoaded, isSignedIn, getToken, userId } = useAuth();
    const { user, isLoaded: isUserLoaded } = useUser();
    const router = useRouter();

    const [firstName, setFirstName] = useState('');
    const [lastName, setLastName] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isLoading, setIsLoading] = useState(true);

    useEffect(() => {
        if (!isLoaded || !isUserLoaded) return;

        if (!isSignedIn) {
            router.replace('/sign-in');
            return;
        }

        if (user) {
            setFirstName(user.firstName || '');
            setLastName(user.lastName || '');

            if (user.firstName && user.lastName) {
                router.replace('/home');
                return;
            }
        }

        setIsLoading(false);
    }, [isLoaded, isUserLoaded, isSignedIn, user, router]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();

        if (!firstName.trim() || !lastName.trim()) {
            toast.error('Please enter both first and last name');
            return;
        }

        setIsSubmitting(true);

        try {
            await user?.update({
                firstName: firstName.trim(),
                lastName: lastName.trim(),
            });

            const token = await getToken();
            if (token) {
                await userApi.updateProfile(token, {
                    firstName: firstName.trim(),
                    lastName: lastName.trim(),
                });
            }

            toast.success('Profile updated successfully!');

            sessionStorage.setItem('wavv_onboarding_completed', 'true');
            sessionStorage.setItem('wavv_cached_user_id', userId || '');

            router.push('/home');
        } catch (error) {
            console.error('Error updating profile:', error);
            toast.error('Failed to update profile. Please try again.');
        } finally {
            setIsSubmitting(false);
        }
    };

    if (isLoading || !isLoaded || !isUserLoaded) {
        return null;
    }

    const initials =
        `${firstName[0] || ''}${lastName[0] || ''}`.toUpperCase() || undefined;

    return (
        <div className="min-h-screen bg-background flex flex-col items-center justify-center p-4">
            <div className="w-full max-w-sm space-y-4">
                {/* Brand */}
                <motion.div
                    className="text-center"
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.15, ease: EASING }}
                >
                    <div className="w-9 h-9 rounded bg-primary flex items-center justify-center mx-auto mb-3">
                        <span className="text-white italic text-base">w</span>
                    </div>
                    <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-gray-500">
                        wavv
                    </p>
                </motion.div>

                <motion.div
                    initial={{ opacity: 0, y: 16 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={{ duration: 0.5, delay: 0.21, ease: EASING }}
                >
                    <Card className="border-gray-200 shadow-sm">
                        <CardHeader className="text-center pb-3">
                            <div className="flex justify-center mb-3">
                                <Avatar className="h-14 w-14">
                                    <AvatarFallback className="bg-gray-50 text-primary text-lg font-semibold">
                                        {initials || (
                                            <User className="h-7 w-7" />
                                        )}
                                    </AvatarFallback>
                                </Avatar>
                            </div>
                            <CardTitle className="font-semibold tracking-[-0.02em] text-gray-900 text-lg">
                                Complete Your Profile
                            </CardTitle>
                            <CardDescription className="text-[15px] leading-[1.7] text-gray-500">
                                Please provide your name to continue to your
                                dashboard
                            </CardDescription>
                        </CardHeader>

                        <Separator />

                        <CardContent className="pt-4">
                            <form onSubmit={handleSubmit} className="space-y-4">
                                <div className="grid grid-cols-2 gap-3">
                                    <Field
                                        label="First Name"
                                        htmlFor="firstName"
                                        required
                                    >
                                        <Input
                                            id="firstName"
                                            type="text"
                                            placeholder="First name"
                                            value={firstName}
                                            onChange={(e) =>
                                                setFirstName(e.target.value)
                                            }
                                            required
                                            autoFocus
                                            className="h-9"
                                        />
                                    </Field>
                                    <Field
                                        label="Last Name"
                                        htmlFor="lastName"
                                        required
                                    >
                                        <Input
                                            id="lastName"
                                            type="text"
                                            placeholder="Last name"
                                            value={lastName}
                                            onChange={(e) =>
                                                setLastName(e.target.value)
                                            }
                                            required
                                            className="h-9"
                                        />
                                    </Field>
                                </div>

                                <Button
                                    type="submit"
                                    className="w-full h-10"
                                    disabled={
                                        isSubmitting ||
                                        !firstName.trim() ||
                                        !lastName.trim()
                                    }
                                >
                                    {isSubmitting ? (
                                        <span className="flex items-center gap-1.5">
                                            <Spinner
                                                size="sm"
                                                className="text-current"
                                            />
                                            Saving...
                                        </span>
                                    ) : (
                                        'Continue to Dashboard'
                                    )}
                                </Button>
                            </form>
                        </CardContent>
                    </Card>
                </motion.div>
            </div>
        </div>
    );
}
