import { Resend } from 'resend';
import { config } from '@/config/env';
import { logger } from '@/utils/logger';
import {
    renderMemberInvitationEmail,
    type MemberInvitationTemplateParams,
} from '@/templates/emails/member-invitation';
import {
    renderGuestInvitationEmail,
    type GuestInvitationTemplateParams,
} from '@/templates/emails/guest-invitation';
import {
    renderContactRequestEmail,
    type ContactRequestTemplateParams,
} from '@/templates/emails/contact-request';

export interface SendAccessLinkEmailParams {
    email: string;
    accessLinkId: string;
    type: 'MEMBER' | 'GUEST';
    inviterName?: string;
    projectName?: string;
    organizationName?: string;
}

export interface SendContactEmailParams {
    name: string;
    email: string;
    organization: string;
    message?: string;
}

export class EmailService {
    private static resend = new Resend(config.email.resendApiKey);

    /**
     * Send an access link invitation email using Resend
     */
    static async sendAccessLinkEmail(params: SendAccessLinkEmailParams) {
        const {
            email,
            accessLinkId,
            type,
            inviterName,
            projectName,
            organizationName,
        } = params;

        const inviteUrl = `${config.frontendUrl}/invite/accept/${accessLinkId}`;

        try {
            let subject: string;
            let html: string;

            if (type === 'MEMBER') {
                subject = organizationName
                    ? `You're invited to join ${organizationName} on wavv`
                    : 'You\'re invited to join wavv';

                const templateParams: MemberInvitationTemplateParams = {
                    inviteUrl,
                    inviterName,
                    organizationName,
                };

                html = renderMemberInvitationEmail(templateParams);
            }
            else {
                // GUEST
                subject = `You're invited to collaborate on ${projectName || 'a project'}`;

                const templateParams: GuestInvitationTemplateParams = {
                    inviteUrl,
                    inviterName,
                    projectName: projectName || 'a project',
                };

                html = renderGuestInvitationEmail(templateParams);
            }

            const result = await this.resend.emails.send({
                from: 'onboarding@resend.dev',
                to: email,
                subject,
                html,
            });

            logger.info('Sent access link invitation email', {
                email,
                accessLinkId,
                type,
                emailId: result.data?.id,
            });

            return result;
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

    /**
     * Send a contact form submission email using Resend
     */
    static async sendContactEmail(params: SendContactEmailParams) {
        const { name, email, organization, message } = params;

        try {
            const subject = `New Contact Request from ${organization}`;

            const templateParams: ContactRequestTemplateParams = {
                name,
                email,
                organization,
                message,
            };

            const html = renderContactRequestEmail(templateParams);

            const result = await this.resend.emails.send({
                from: 'onboarding@resend.dev',
                to: 'hjkareus@gmail.com',
                subject,
                html,
                replyTo: email,
            });

            logger.info('Sent contact form email', {
                email,
                organization,
                emailId: result.data?.id,
            });

            return result;
        }
        catch (error) {
            logger.error('Failed to send contact form email', {
                error,
                email,
                organization,
            });
            throw error;
        }
    }
}
