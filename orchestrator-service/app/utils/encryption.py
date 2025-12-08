"""
Token encryption/decryption utilities using Fernet symmetric encryption.
Used to decrypt refresh tokens received from the Core API.
"""

import structlog
from cryptography.fernet import Fernet, InvalidToken

logger = structlog.get_logger()


class EncryptionError(Exception):
    """Raised when encryption/decryption operations fail."""


def decrypt_token(encrypted_token: str, encryption_key: str) -> str:
    """
    Decrypt an encrypted token using Fernet symmetric encryption.

    Args:
        encrypted_token: Base64-encoded encrypted token
        encryption_key: Base64-encoded Fernet encryption key

    Returns:
        Decrypted token string

    Raises:
        EncryptionError: If decryption fails (invalid key, corrupted data, etc.)
    """
    try:
        # Create Fernet instance with the key
        fernet = Fernet(
            encryption_key.encode()
            if isinstance(encryption_key, str)
            else encryption_key
        )

        # Decrypt the token
        encrypted_bytes = (
            encrypted_token.encode()
            if isinstance(encrypted_token, str)
            else encrypted_token
        )
        decrypted_bytes = fernet.decrypt(encrypted_bytes)

        # Return as string
        return decrypted_bytes.decode()

    except InvalidToken as e:
        logger.exception(
            'token_decryption_failed',
            error='Invalid token or encryption key',
        )
        msg = 'Failed to decrypt token: invalid token or key'
        raise EncryptionError(msg) from e

    except Exception as e:
        logger.exception(
            'token_decryption_error',
            error=str(e),
        )
        msg = f'Failed to decrypt token: {e!s}'
        raise EncryptionError(msg) from e


def encrypt_token(token: str, encryption_key: str) -> str:
    """
    Encrypt a token using Fernet symmetric encryption.

    Args:
        token: Plain text token to encrypt
        encryption_key: Base64-encoded Fernet encryption key

    Returns:
        Base64-encoded encrypted token

    Raises:
        EncryptionError: If encryption fails
    """
    try:
        # Create Fernet instance with the key
        fernet = Fernet(
            encryption_key.encode()
            if isinstance(encryption_key, str)
            else encryption_key
        )

        # Encrypt the token
        token_bytes = token.encode() if isinstance(token, str) else token
        encrypted_bytes = fernet.encrypt(token_bytes)

        # Return as string
        return encrypted_bytes.decode()

    except Exception as e:
        logger.exception(
            'token_encryption_error',
            error=str(e),
        )
        msg = f'Failed to encrypt token: {e!s}'
        raise EncryptionError(msg) from e


def generate_encryption_key() -> str:
    """
    Generate a new Fernet encryption key.

    Returns:
        Base64-encoded encryption key as string
    """
    key = Fernet.generate_key()
    return key.decode()
