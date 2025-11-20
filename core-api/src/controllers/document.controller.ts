import { Request, Response } from 'express';
import { s3Service } from '@/services/s3.service';
import { ResponseUtil } from '@/utils/response';

export class DocumentController {
    static async uploadDocument(req: Request, res: Response): Promise<void> {
        // Get filenames
        const files = req.body.files as string[];

        if (!files || !Array.isArray(files) || files.length === 0) {
            ResponseUtil.error(res, 'No files provided for upload', 400);
            return;
        }

        // ! Temporary user
        const userId = 'temp-user-id';

        // TODO: Validate filenames

        // Generate pre-signed URLS for each file
        // !: Consder p-limit if this becomes a performance issue
        try {
            const uploadUrls = await Promise.all(
                files.map(async (filename) => {
                    const key = `uploads/${userId}/${filename}`;

                    const url = await s3Service.getSignedUploadUrl({
                        key,
                        contentType: 'application/octet-stream', // Default content type
                    });

                    // TODO: Create records in Prisma for the documents

                    return { key, url };
                }),
            );

            ResponseUtil.success(res, { uploadUrls });
        }
        catch (error) {
            ResponseUtil.error(res, 'Error generating upload URLs', 500);
        }
    }
}
