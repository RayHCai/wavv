import { clerkClient } from '@/lib/clerk';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';

export interface SendAccessLinkEmailParams {
    email: string;
    accessLinkId: string;
    type: 'MEMBER' | 'GUEST';
    inviterName?: string;
    projectName?: string;
}

export class EmailService {
    /**
     * Send an access link invitation email using Clerk
     */
    static async sendAccessLinkEmail(params: SendAccessLinkEmailParams) {
        const { email, accessLinkId, type, inviterName, projectName } = params;

        const inviteUrl = `${config.frontendUrl}/invite/accept/${accessLinkId}`;

        try {
            const invitation = await clerkClient.invitations.createInvitation({
                emailAddress: email,
                redirectUrl: inviteUrl,
                publicMetadata: {
                    accessLinkId,
                    type,
                    inviterName,
                    projectName,
                },
            });

            logger.info('Sent access link invitation email', {
                email,
                accessLinkId,
                type,
                invitationId: invitation.id,
            });

            return invitation;
        }
        catch (error) {
            logger.error('Failed to send access link invitation email', {
                error,
                email,
                accessLinkId,
                type,
            });
            throw error;
        }
    }
}
