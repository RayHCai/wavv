import crypto from 'crypto';
import { config } from '@/config/env';

/**
 * Encryption utility for sensitive data like refresh tokens
 * Uses AES-256-GCM encryption algorithm
 */
export class EncryptionUtil {
    private static readonly ALGORITHM = 'aes-256-gcm';
    private static readonly IV_LENGTH = 16;
    // AUTH_TAG_LENGTH is not currently used but kept for documentation purposes
    // private static readonly AUTH_TAG_LENGTH = 16;
    private static readonly SALT_LENGTH = 64;
    private static readonly KEY_LENGTH = 32;
    private static readonly ITERATIONS = 100000;

    /**
     * Derives a key from the encryption key using PBKDF2
     */
    private static deriveKey(salt: Buffer): Buffer {
        return crypto.pbkdf2Sync(
            config.auth.encryptionKey,
            salt,
            this.ITERATIONS,
            this.KEY_LENGTH,
            'sha512',
        );
    }

    /**
     * Encrypts a string value
     * @param text - The text to encrypt
     * @returns Encrypted string in format: salt:iv:authTag:encryptedData (all base64)
     */
    static encrypt(text: string): string {
        try {
            // Generate random salt and IV
            const salt = crypto.randomBytes(this.SALT_LENGTH);
            const iv = crypto.randomBytes(this.IV_LENGTH);

            // Derive key from password and salt
            const key = this.deriveKey(salt);

            // Create cipher
            const cipher = crypto.createCipheriv(this.ALGORITHM, key, iv);

            // Encrypt the text
            let encrypted = cipher.update(text, 'utf8', 'base64');
            encrypted += cipher.final('base64');

            // Get the auth tag
            const authTag = cipher.getAuthTag();

            // Return format: salt:iv:authTag:encryptedData
            return [
                salt.toString('base64'),
                iv.toString('base64'),
                authTag.toString('base64'),
                encrypted,
            ].join(':');
        }
        catch (error) {
            throw new Error(
                `Encryption failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
            );
        }
    }

    /**
     * Decrypts an encrypted string
     * @param encryptedData - Encrypted string in format: salt:iv:authTag:encryptedData
     * @returns Decrypted string
     */
    static decrypt(encryptedData: string): string {
        try {
            // Split the encrypted data
            const parts = encryptedData.split(':');
            if (parts.length !== 4) {
                throw new Error('Invalid encrypted data format');
            }

            const [saltBase64, ivBase64, authTagBase64, encrypted] = parts;

            // Convert from base64
            const salt = Buffer.from(saltBase64, 'base64');
            const iv = Buffer.from(ivBase64, 'base64');
            const authTag = Buffer.from(authTagBase64, 'base64');

            // Derive key from password and salt
            const key = this.deriveKey(salt);

            // Create decipher
            const decipher = crypto.createDecipheriv(this.ALGORITHM, key, iv);
            decipher.setAuthTag(authTag);

            // Decrypt the text
            let decrypted = decipher.update(encrypted, 'base64', 'utf8');
            decrypted += decipher.final('utf8');

            return decrypted;
        }
        catch (error) {
            throw new Error(
                `Decryption failed: ${error instanceof Error ? error.message : 'Unknown error'}`,
            );
        }
    }
}
