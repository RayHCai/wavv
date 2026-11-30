import type { OrganizationMember } from '@/lib/api';

/** Return initials for an organization member (1-2 uppercase letters). */
export function getInitials(member: OrganizationMember): string {
    if (member.firstName) {
        return `${member.firstName[0]}${member.lastName?.[0] ?? ''}`.toUpperCase();
    }
    return member.email[0].toUpperCase();
}

/** Return a display name — "First Last" when available, otherwise email. */
export function getDisplayName(member: OrganizationMember): string {
    if (member.firstName) {
        return `${member.firstName} ${member.lastName ?? ''}`.trim();
    }
    return member.email;
}
