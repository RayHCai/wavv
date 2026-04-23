import { Request, Response } from 'express';

import { EmailService } from '@/services/email.service';
import { ResponseUtil } from '@/utils/response';
import { ErrorCode } from '@/types';
import { logger } from '@/utils/logger';

export class SignupRequestController {
    /**
     * Create a new signup request and send email notification
     * POST /api/v1/signup-requests
     * Public route - no authentication required
     */
    static async createSignupRequest(req: Request, res: Response) {
        try {
            const { name, email, organization, message } = req.body;

            // Validate required fields
            if (!name || !email || !organization) {
                return ResponseUtil.error(
                    res,
                    'Name, email, and organization are required',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            // Validate email format
            const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
            if (!emailRegex.test(email)) {
                return ResponseUtil.error(
                    res,
                    'Invalid email format',
                    400,
                    ErrorCode.VALIDATION_ERROR,
                );
            }

            // Send contact email
            await EmailService.sendContactEmail({
                name,
                email,
                organization,
                message: message || undefined,
            });

            logger.info('Contact form submitted successfully', {
                email,
                organization,
            });

            return ResponseUtil.success(res, {
                message: 'Your request has been submitted successfully',
            });
        }
        catch (error) {
            logger.error('Error creating signup request:', error);
            return ResponseUtil.error(
                res,
                'Failed to submit request. Please try again later.',
                500,
                ErrorCode.INTERNAL_ERROR,
            );
        }
    }
}
