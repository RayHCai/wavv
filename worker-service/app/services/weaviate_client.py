"""Shared Weaviate client factory."""

import threading
import time
from contextlib import contextmanager

import structlog
import weaviate
from weaviate.classes.tenants import Tenant, TenantActivityStatus

from app.core.config import settings

logger = structlog.get_logger()


class ShardWarmingUpError(RuntimeError):
    """Raised when a Weaviate shard is cold and needs warmup time.

    Callers should return HTTP 503 with a ``Retry-After`` header so
    upstream clients can retry once the background warmup completes.
    """

    def __init__(self, tenant_id: str, retry_after: int = 15) -> None:
        self.tenant_id = tenant_id
        self.retry_after = retry_after
        super().__init__(
            f'Weaviate shard for tenant {tenant_id} is warming up. '
            f'Retry after {retry_after}s.'
        )


# Recent-warmup cache: tenant_id → monotonic timestamp of last successful probe.
# Avoids redundant probes when the same tenant is queried within _WARMUP_CACHE_TTL.
_warmed_tenants: dict[str, float] = {}
_WARMUP_CACHE_TTL: float = 300.0  # 5 minutes


@contextmanager
def tenant_collection(
    organization_id: str,
    collection_name: str | None = None,
):
    """Context manager that yields a tenant-scoped Weaviate collection.

    Handles client creation, tenant readiness, and cleanup::

        with tenant_collection(org_id) as coll:
            coll.query.fetch_objects(...)

    Args:
        organization_id: Tenant ID (usually the org ID).
        collection_name: Weaviate collection name.  Defaults to
            ``settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME``.

    Yields:
        A tenant-scoped ``Collection`` object.
    """
    if collection_name is None:
        collection_name = settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME

    client = create_weaviate_client()
    try:
        collection = client.collections.get(collection_name)
        ensure_tenant_ready_fast(collection, organization_id, collection_name)
        yield collection.with_tenant(organization_id)
    finally:
        client.close()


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


def ensure_tenant_active(
    collection: weaviate.collections.Collection,
    tenant_id: str,
) -> None:
    """Ensure a tenant is in ACTIVE state (Weaviate Cloud Flex auto-offloads idle tenants)."""
    try:
        collection.tenants.update(
            tenants=[
                Tenant(name=tenant_id, activity_status=TenantActivityStatus.ACTIVE)
            ]
        )
    except Exception as e:
        # Best-effort — may already be active, or may not exist yet
        logger.debug('tenant_activation_skipped', tenant_id=tenant_id, reason=str(e))


def ensure_tenant_exists(
    collection: weaviate.collections.Collection,
    tenant_id: str,
) -> None:
    """Ensure a tenant exists and is ACTIVE, creating it if necessary.

    Safe to call concurrently — checks existence before creating, and
    activates the tenant regardless of whether it was just created or
    already existed.
    """
    existing = collection.tenants.get_by_names([tenant_id])
    if tenant_id not in existing:
        try:
            collection.tenants.create(tenants=[tenant_id])
            logger.info('tenant_created', tenant_id=tenant_id)
        except Exception as exc:
            if _is_bucket_corruption(exc):
                raise
            # Another worker may have created it between our check and create
            logger.debug('tenant_create_race_ok', tenant_id=tenant_id, error=str(exc))
    ensure_tenant_active(collection, tenant_id)


def _is_bucket_corruption(exc: Exception) -> bool:
    """Detect the permanent 'bucket already registered' LSM corruption.

    This happens when a tenant is re-created before Weaviate Cloud
    finishes cleaning up the previous shard's LSM files.  The shard
    will never self-heal — it must be removed and re-created.

    String matching is the only detection method available — Weaviate's
    gRPC/REST APIs carry no structured error codes for shard-level failures.
    The matched string originates from a Go sentinel error
    (``ErrBucketAlreadyRegistered`` in ``lsmkv/global_bucket_registry.go``)
    so it is unlikely to change without a deliberate breaking change.
    """
    return 'bucket already registered' in str(exc)


def _repair_corrupted_shard(
    collection: weaviate.collections.Collection,
    tenant_id: str,
    repair_wait: float = 30.0,
    max_cycles: int = 4,
) -> bool:
    """Remove and re-create a tenant whose shard has LSM bucket corruption.

    Retries the full remove→wait→recreate cycle up to *max_cycles* times.
    Each cycle increases the grace period to give Weaviate Cloud Flex more
    time to clean up internal LSM files.

    Returns ``True`` if the repaired shard becomes queryable.
    """
    for cycle in range(max_cycles):
        grace = 45 + (cycle * 30)  # 45s, 75s, 105s, 135s — escalating grace
        logger.warning(
            'shard_bucket_corruption_detected',
            tenant_id=tenant_id,
            action='remove_and_recreate',
            cycle=cycle + 1,
            max_cycles=max_cycles,
            grace_seconds=grace,
        )
        try:
            collection.tenants.remove([tenant_id])
        except Exception as exc:
            logger.exception(
                'shard_repair_remove_failed',
                tenant_id=tenant_id,
                cycle=cycle + 1,
                error=str(exc),
            )
            return False

        # Wait for Weaviate Cloud to fully tear down the old shard files
        for _i in range(int(repair_wait)):
            remaining = collection.tenants.get_by_names([tenant_id])
            if tenant_id not in remaining:
                break
            time.sleep(1)
        # Extra grace period for internal LSM cleanup on Cloud Flex
        time.sleep(grace)

        try:
            collection.tenants.create(tenants=[tenant_id])
            logger.info(
                'shard_repair_tenant_recreated',
                tenant_id=tenant_id,
                cycle=cycle + 1,
            )
        except Exception as exc:
            logger.warning(
                'shard_repair_create_failed',
                tenant_id=tenant_id,
                cycle=cycle + 1,
                error=str(exc),
            )
            if _is_bucket_corruption(exc):
                # LSM files not yet cleaned up — next cycle uses a longer grace
                continue
            return False

        ensure_tenant_active(collection, tenant_id)

        # Wait for the fresh shard to warm up (don't recurse into repair —
        # we handle retry at this level instead)
        if _probe_shard(collection, tenant_id, max_attempts=10, auto_repair=False):
            return True

        logger.warning(
            'shard_repair_cycle_failed',
            tenant_id=tenant_id,
            cycle=cycle + 1,
            max_cycles=max_cycles,
        )

    return False


def _probe_shard(
    collection: weaviate.collections.Collection,
    tenant_id: str,
    max_attempts: int = 10,
    auto_repair: bool = False,
) -> bool:
    """Probe a tenant shard with linear back-off until it responds.

    Issues a lightweight query to confirm the shard is ready.

    Args:
        auto_repair: When ``True``, bucket-corruption errors trigger an
            automatic remove→wait→recreate repair cycle.  Set to ``False``
            inside ``_repair_corrupted_shard`` to avoid recursive repair.

    Returns ``True`` if the shard became ready, ``False`` otherwise.
    """
    tenant_coll = collection.with_tenant(tenant_id)
    for attempt in range(max_attempts):
        try:
            tenant_coll.query.fetch_objects(
                limit=1,
            )
        except Exception as exc:
            if auto_repair and _is_bucket_corruption(exc):
                return _repair_corrupted_shard(collection, tenant_id)
            delay = 3.0 * (attempt + 1)
            logger.debug(
                'shard_warmup_probe_failed',
                tenant_id=tenant_id,
                attempt=attempt + 1,
                retry_delay=delay,
                error=str(exc),
            )
            time.sleep(delay)
        else:
            return True
    logger.warning('shard_warmup_exhausted', tenant_id=tenant_id)
    return False


def wait_for_shard_ready(
    collection: weaviate.collections.Collection,
    tenant_id: str,
    max_attempts: int = 10,
) -> bool:
    """Wait for a tenant shard to be fully initialised.

    On Weaviate Cloud Flex, ``ensure_tenant_active`` returns immediately but
    the underlying shard may still be loading from cold storage.  Operating on
    the shard before it is ready can corrupt the LSM bucket state ("bucket
    already registered").  This helper issues a lightweight **filtered** probe
    query with linear back-off until the shard responds or *max_attempts* is
    reached.

    If the shard has permanent LSM bucket corruption (from a tenant being
    re-created before the old shard was fully torn down), it is automatically
    repaired via a multi-cycle remove→wait→recreate loop.

    Returns ``True`` if the shard became ready, ``False`` otherwise.
    """
    return _probe_shard(collection, tenant_id, max_attempts, auto_repair=True)


def ensure_tenant_ready(
    collection: weaviate.collections.Collection,
    tenant_id: str,
    max_warmup_attempts: int = 10,
) -> None:
    """Activate a tenant and block until its shard is queryable.

    Combines ``ensure_tenant_active`` (which returns immediately) with
    ``wait_for_shard_ready`` (which probes until the LSM shard is loaded).
    Raises ``RuntimeError`` if the shard never becomes ready.
    """
    ensure_tenant_active(collection, tenant_id)
    if not wait_for_shard_ready(
        collection, tenant_id, max_attempts=max_warmup_attempts
    ):
        msg = f'Weaviate shard for tenant {tenant_id} not ready after {max_warmup_attempts} warmup attempts'
        raise RuntimeError(msg)


def _background_warmup(collection_name: str, tenant_id: str) -> None:
    """Run the full shard warmup in a background thread.

    On success, updates ``_warmed_tenants`` so subsequent requests skip
    the probe entirely.
    """
    try:
        client = create_weaviate_client()
        try:
            coll = client.collections.get(collection_name)
            ensure_tenant_exists(coll, tenant_id)
            if wait_for_shard_ready(coll, tenant_id, max_attempts=10):
                _warmed_tenants[tenant_id] = time.monotonic()
                logger.info('background_warmup_complete', tenant_id=tenant_id)
            else:
                logger.warning('background_warmup_exhausted', tenant_id=tenant_id)
        finally:
            client.close()
    except Exception:
        logger.warning('background_warmup_failed', tenant_id=tenant_id, exc_info=True)


def ensure_tenant_ready_fast(
    collection: weaviate.collections.Collection,
    tenant_id: str,
    collection_name: str | None = None,
) -> None:
    """Activate a tenant and verify shard readiness with a fast timeout.

    If the shard was successfully probed within the last 5 minutes, skips
    probing entirely.  Otherwise makes at most 2 quick probes (~12s total).
    If the shard is still cold, raises :class:`ShardWarmingUpError` and kicks off
    a background thread that runs the full warmup cycle so the next request
    will find the shard ready.

    Use this for interactive request paths.  For ingest/embed paths where
    blocking is acceptable, use :func:`ensure_tenant_ready` instead.
    """
    now = time.monotonic()
    last_warm = _warmed_tenants.get(tenant_id)
    if last_warm is not None and (now - last_warm) < _WARMUP_CACHE_TTL:
        return

    ensure_tenant_exists(collection, tenant_id)

    if _probe_shard(collection, tenant_id, max_attempts=2, auto_repair=False):
        _warmed_tenants[tenant_id] = now
        return

    # Shard is cold — kick off full warmup in background, fail fast
    coll_name = collection_name or settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME
    threading.Thread(
        target=_background_warmup,
        args=(coll_name, tenant_id),
        daemon=True,
    ).start()
    raise ShardWarmingUpError(tenant_id, retry_after=15)
