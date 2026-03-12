export interface MemberInvitationTemplateParams {
    inviteUrl: string;
    inviterName?: string;
    organizationName?: string;
}

function escapeHtml(str: string): string {
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function renderMemberInvitationEmail(
    params: MemberInvitationTemplateParams,
): string {
    const inviteUrl = encodeURI(params.inviteUrl);
    const inviterName = params.inviterName
        ? escapeHtml(params.inviterName)
        : undefined;
    const organizationName = params.organizationName
        ? escapeHtml(params.organizationName)
        : undefined;

    return `
<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>You're invited to join ${organizationName || 'an organization'}</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f5f5f5;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color: #f5f5f5; padding: 40px 20px;">
        <tr>
            <td align="center">
                <table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" style="background-color: #ffffff; border-radius: 12px; box-shadow: 0 2px 8px rgba(0,0,0,0.05); overflow: hidden;">
                    <!-- Header -->
                    <tr>
                        <td style="padding: 40px 40px 20px; text-align: center; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);">
                            <div style="display: inline-block; width: 64px; height: 64px; background-color: rgba(255,255,255,0.2); border-radius: 16px; margin-bottom: 16px; line-height: 64px;">
                                <span style="font-size: 32px; font-style: italic; color: white; font-weight: 600;">w</span>
                            </div>
                            <h1 style="margin: 0; color: #ffffff; font-size: 28px; font-weight: 600;">You're Invited!</h1>
                        </td>
                    </tr>

                    <!-- Content -->
                    <tr>
                        <td style="padding: 40px;">
                            <p style="margin: 0 0 16px; color: #374151; font-size: 16px; line-height: 1.6;">
                                ${inviterName ? `<strong>${inviterName}</strong> has invited you to join` : 'You have been invited to join'}
                                ${organizationName ? `<strong>${organizationName}</strong>` : 'their organization'} on <strong>wavv</strong>.
                            </p>

                            <p style="margin: 0 0 32px; color: #6b7280; font-size: 15px; line-height: 1.6;">
                                Accept this invitation to collaborate with your team and get started with wavv's powerful audit workflow platform.
                            </p>

                            <!-- CTA Button -->
                            <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin: 0 auto;">
                                <tr>
                                    <td style="border-radius: 8px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);">
                                        <a href="${inviteUrl}" target="_blank" style="display: inline-block; padding: 16px 32px; color: #ffffff; text-decoration: none; font-weight: 600; font-size: 16px;">
                                            Accept Invitation
                                        </a>
                                    </td>
                                </tr>
                            </table>

                            <p style="margin: 32px 0 0; color: #9ca3af; font-size: 13px; line-height: 1.5;">
                                This invitation link will expire in 7 days. If you did not expect this invitation, you can safely ignore this email.
                            </p>
                        </td>
                    </tr>

                    <!-- Footer -->
                    <tr>
                        <td style="padding: 32px 40px; background-color: #f9fafb; border-top: 1px solid #e5e7eb;">
                            <p style="margin: 0 0 8px; color: #6b7280; font-size: 13px; text-align: center;">
                                This email was sent by <strong>wavv</strong>
                            </p>
                            <p style="margin: 0; color: #9ca3af; font-size: 12px; text-align: center;">
                                If you're having trouble with the button above, copy and paste the URL below into your browser:
                            </p>
                            <p style="margin: 8px 0 0; color: #667eea; font-size: 12px; text-align: center; word-break: break-all;">
                                ${inviteUrl}
                            </p>
                        </td>
                    </tr>
                </table>
            </td>
        </tr>
    </table>
</body>
</html>
    `.trim();
}
