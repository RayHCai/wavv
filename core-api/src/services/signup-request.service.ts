import { prisma } from '@/lib/prisma';
import { logger } from '@/utils/logger';

export interface CreateSignUpRequestParams {
    name: string;
    email: string;
    organization: string;
    message?: string;
}

export class SignUpRequestService {
    /**
     * Create a new sign-up request
     */
    static async createRequest(params: CreateSignUpRequestParams) {
        try {
            const request = await prisma.signUpRequest.create({
                data: {
                    name: params.name,
                    email: params.email,
                    organization: params.organization,
                    message: params.message,
                    status: 'PENDING',
                },
            });

            logger.info('Created new sign-up request', {
                requestId: request.id,
                email: params.email,
            });

            return request;
        }
        catch (error) {
            logger.error('Error creating sign-up request', {
                error,
                email: params.email,
            });
            throw error;
        }
    }

    /**
     * Get all sign-up requests
     */
    static async getAllRequests() {
        try {
            const requests = await prisma.signUpRequest.findMany({
                orderBy: {
                    createdAt: 'desc',
                },
            });

            return requests;
        }
        catch (error) {
            logger.error('Error fetching sign-up requests', {
                error,
            });
            throw error;
        }
    }

    /**
     * Get a sign-up request by ID
     */
    static async getRequestById(requestId: string) {
        try {
            const request = await prisma.signUpRequest.findUnique({
                where: { id: requestId },
            });

            return request;
        }
        catch (error) {
            logger.error('Error fetching sign-up request', {
                error,
                requestId,
            });
            throw error;
        }
    }

    /**
     * Update sign-up request status
     */
    static async updateRequestStatus(
        requestId: string,
        status: 'PENDING' | 'APPROVED' | 'REJECTED',
    ) {
        try {
            const request = await prisma.signUpRequest.update({
                where: { id: requestId },
                data: { status },
            });

            logger.info('Updated sign-up request status', {
                requestId,
                status,
            });

            return request;
        }
        catch (error) {
            logger.error('Error updating sign-up request status', {
                error,
                requestId,
                status,
            });
            throw error;
        }
    }
}
