"""
Hash utility functions for file content.
"""

import hashlib


def calculate_file_hash(content: bytes, algorithm: str = 'sha256') -> str:
    """
    Calculate hash of file content.

    Args:
        content: File content as bytes
        algorithm: Hash algorithm to use ('md5', 'sha256', 'sha512')

    Returns:
        Hexadecimal hash string

    Raises:
        ValueError: If unsupported algorithm is specified
    """
    supported_algorithms = {'md5', 'sha256', 'sha512'}

    if algorithm not in supported_algorithms:
        msg = f'Unsupported algorithm: {algorithm}. Use one of: {supported_algorithms}'
        raise ValueError(msg)

    hash_obj = hashlib.new(algorithm)
    hash_obj.update(content)
    return hash_obj.hexdigest()
