import {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand,
    DeleteObjectsCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
} from '@aws-sdk/client-s3';

import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

import { s3Client, S3_BUCKET_NAME } from '@/lib/s3';
import { logger } from '@/utils/logger';

export interface UploadFileParams {
    key: string;
    body: Buffer | Uint8Array | string;
    contentType?: string;
    metadata?: Record<string, string>;
}

export interface GetSignedUrlParams {
    key: string;
    expiresIn?: number; // Seconds, default 3600 (1 hour)
}

export class S3Service {
    /**
     * Delete a file from S3
     */
    async deleteFile(key: string): Promise<void> {
        try {
            const command = new DeleteObjectCommand({
                Bucket: S3_BUCKET_NAME,
                Key: key,
            });

            await s3Client.send(command);
            logger.info(`File deleted successfully from S3: ${key}`);
        }
        catch (error) {
            logger.error(`Error deleting file from S3: ${key}`, error);
            throw error;
        }
    }

    /**
     * Delete multiple files from S3 in a single request (up to 1000 keys)
     */
    async deleteFiles(keys: string[]): Promise<void> {
        if (keys.length === 0) return;

        try {
            const command = new DeleteObjectsCommand({
                Bucket: S3_BUCKET_NAME,
                Delete: {
                    Objects: keys.map((key) => ({ Key: key })),
                    Quiet: true,
                },
            });

            await s3Client.send(command);
            logger.info(`Batch deleted ${keys.length} files from S3`);
        }
        catch (error) {
            logger.error(`Error batch deleting files from S3`, error);
            throw error;
        }
    }

    /**
     * Check if a file exists in S3
     */
    async fileExists(key: string): Promise<boolean> {
        try {
            const command = new HeadObjectCommand({
                Bucket: S3_BUCKET_NAME,
                Key: key,
            });

            await s3Client.send(command);
            return true;
        }
        catch (error: any) {
            if (
                error.name === 'NotFound' ||
                error.$metadata?.httpStatusCode === 404
            ) {
                return false;
            }

            logger.error(`Error checking file existence in S3: ${key}`, error);
            throw error;
        }
    }

    /**
     * List files in S3 with optional prefix
     */
    async listFiles(prefix?: string, maxKeys: number = 1000) {
        // TODO: Add pagination support
        // TODO: Consider if we even need this route

        try {
            const command = new ListObjectsV2Command({
                Bucket: S3_BUCKET_NAME,
                Prefix: prefix,
                MaxKeys: maxKeys,
            });

            const response = await s3Client.send(command);
            return response.Contents || [];
        }
        catch (error) {
            logger.error(
                `Error listing files in S3 with prefix: ${prefix}`,
                error,
            );
            throw error;
        }
    }

    /**
     * Generate a pre-signed URL for temporary access to a file
     */
    async getSignedDownloadUrl({
        key,
        expiresIn = 3600,
    }: GetSignedUrlParams): Promise<string> {
        try {
            const command = new GetObjectCommand({
                Bucket: S3_BUCKET_NAME,
                Key: key,
            });

            const url = await getSignedUrl(s3Client, command, { expiresIn });
            logger.info(`Generated signed URL for S3 file: ${key}`);

            return url;
        }
        catch (error) {
            logger.error(
                `Error generating signed URL for S3 file: ${key}`,
                error,
            );
            throw error;
        }
    }

    /**
     * Generate a pre-signed URL for uploading a file
     */
    async getSignedUploadUrl({
        key,
        expiresIn = 3600,
        contentType,
    }: GetSignedUrlParams & { contentType?: string }): Promise<string> {
        try {
            // TODO: Consider adding metadata support. Not sure what for yet.
            const command = new PutObjectCommand({
                Bucket: S3_BUCKET_NAME,
                Key: key,
                ContentType: contentType,
            });

            const url = await getSignedUrl(s3Client, command, { expiresIn });
            logger.info(`Generated signed upload URL for S3 file: ${key}`);

            return url;
        }
        catch (error) {
            logger.error(
                `Error generating signed upload URL for S3 file: ${key}`,
                error,
            );
            throw error;
        }
    }
}

export const s3Service = new S3Service();
