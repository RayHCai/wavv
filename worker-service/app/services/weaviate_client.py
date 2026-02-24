"""Shared Weaviate client factory."""

import weaviate

from app.core.config import settings


def create_weaviate_client() -> weaviate.WeaviateClient:
    """Create and connect to Weaviate client based on settings.

    Returns:
        Connected Weaviate client

    Raises:
        ValueError: If WEAVIATE_URL is not configured
    """
    if not settings.WEAVIATE_URL:
        msg = 'WEAVIATE_URL not configured in settings.'
        raise ValueError(msg)

    is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL

    if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
        cloud_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        cloud_host = cloud_url.split(':')[0]
        return weaviate.connect_to_weaviate_cloud(
            cluster_url=f'https://{cloud_host}',
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )

    url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
    host = url.split(':')[0]
    port = int(url.split(':')[-1]) if ':' in url else 8080
    grpc_port = 50051

    if settings.WEAVIATE_API_KEY:
        return weaviate.connect_to_custom(
            http_host=host,
            http_port=port,
            http_secure='https://' in settings.WEAVIATE_URL,
            grpc_host=host,
            grpc_port=grpc_port,
            grpc_secure='https://' in settings.WEAVIATE_URL,
            auth_credentials=weaviate.auth.AuthApiKey(settings.WEAVIATE_API_KEY),
            skip_init_checks=True,
        )

    try:
        return weaviate.connect_to_local(
            host=host,
            port=port,
            grpc_port=grpc_port,
        )
    except Exception:
        return weaviate.connect_to_local(
            host=host,
            port=port,
            grpc_port=grpc_port,
            skip_init_checks=True,
        )
