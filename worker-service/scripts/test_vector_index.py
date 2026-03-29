#!/usr/bin/env python3
"""
Focused test: which vector index type works on Weaviate Cloud with multi-tenancy?

Tests HNSW, flat, and dynamic indexes with a fresh collection + tenant.
Also tests with and without named vectors.

Usage:
    python scripts/test_vector_index.py
"""

import sys
import time
from pathlib import Path

project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import weaviate  # noqa: E402
from weaviate.classes.config import Configure, DataType, Property, VectorDistances  # noqa: E402
from weaviate.classes.tenants import Tenant  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.services.weaviate_client import create_weaviate_client  # noqa: E402


TEST_VEC = [0.1] * 1024  # Dummy 1024-dim vector


def _cleanup(client: weaviate.WeaviateClient, name: str) -> None:
    if client.collections.exists(name):
        client.collections.delete(name)


def test_config(
    client: weaviate.WeaviateClient,
    label: str,
    collection_name: str,
    create_kwargs: dict,
    use_multi_tenancy: bool,
    insert_vector,  # plain list or dict
) -> bool:
    """Test a specific collection config. Returns True if near_vector works."""
    print(f'\n--- {label} ---')
    _cleanup(client, collection_name)

    try:
        client.collections.create(name=collection_name, **create_kwargs)
        print(f'  Created collection "{collection_name}"')

        collection = client.collections.get(collection_name)

        if use_multi_tenancy:
            collection.tenants.create(tenants=['test_tenant'])
            tc = collection.with_tenant('test_tenant')
        else:
            tc = collection

        # Insert test object
        tc.data.insert(
            properties={'content': 'test vector indexing', 'chunk_level': 2},
            vector=insert_vector,
        )
        print(f'  Inserted object with vector={type(insert_vector).__name__}')

        # Poll near_vector
        for attempt in range(8):
            time.sleep(1)
            try:
                r = tc.query.near_vector(near_vector=TEST_VEC, limit=3)
                if r.objects:
                    print(f'  [{attempt+1}s] near_vector: {len(r.objects)} results ✓')
                    return True
                else:
                    print(f'  [{attempt+1}s] near_vector: 0 results...')
            except Exception as e:
                err = str(e)[:80]
                print(f'  [{attempt+1}s] near_vector ERROR: {err}')

                # Try with target_vector if plain list failed
                if 'target' not in err.lower():
                    try:
                        r = tc.query.near_vector(
                            near_vector=TEST_VEC, limit=3, target_vector='default'
                        )
                        if r.objects:
                            print(f'  [{attempt+1}s] near_vector(target=default): {len(r.objects)} ✓')
                            return True
                    except Exception:
                        pass

        print(f'  ✗ FAILED: near_vector returned 0 after 8s')
        return False

    except Exception as e:
        print(f'  ✗ ERROR: {e}')
        return False
    finally:
        _cleanup(client, collection_name)


def main() -> None:
    print('=== Vector Index Type Test ===')
    print(f'Weaviate URL: {settings.WEAVIATE_URL}')

    client = create_weaviate_client()
    try:
        meta = client.get_meta()
        print(f'Server: {meta.get("version", "?")}')

        base_props = [
            Property(name='content', data_type=DataType.TEXT),
            Property(name='chunk_level', data_type=DataType.INT),
        ]

        results = {}

        # ===== Test 1: HNSW + multi-tenancy (current config) =====
        results['HNSW + MT'] = test_config(
            client, 'Test 1: HNSW + multi-tenancy (CURRENT)',
            'DiagHnswMt',
            {
                'properties': base_props,
                'multi_tenancy_config': Configure.multi_tenancy(enabled=True),
                'vector_config': Configure.Vectors.self_provided(
                    vector_index_config=Configure.VectorIndex.hnsw(
                        distance_metric=VectorDistances.COSINE,
                    ),
                ),
            },
            use_multi_tenancy=True,
            insert_vector=TEST_VEC,
        )

        # ===== Test 2: Flat + multi-tenancy =====
        results['Flat + MT'] = test_config(
            client, 'Test 2: Flat index + multi-tenancy',
            'DiagFlatMt',
            {
                'properties': base_props,
                'multi_tenancy_config': Configure.multi_tenancy(enabled=True),
                'vector_config': Configure.Vectors.self_provided(
                    vector_index_config=Configure.VectorIndex.flat(
                        distance_metric=VectorDistances.COSINE,
                    ),
                ),
            },
            use_multi_tenancy=True,
            insert_vector=TEST_VEC,
        )

        # ===== Test 3: HNSW + NO multi-tenancy =====
        results['HNSW no MT'] = test_config(
            client, 'Test 3: HNSW without multi-tenancy',
            'DiagHnswNoMt',
            {
                'properties': base_props,
                'vector_config': Configure.Vectors.self_provided(
                    vector_index_config=Configure.VectorIndex.hnsw(
                        distance_metric=VectorDistances.COSINE,
                    ),
                ),
            },
            use_multi_tenancy=False,
            insert_vector=TEST_VEC,
        )

        # ===== Test 4: HNSW + MT + dict vector =====
        results['HNSW + MT + dict'] = test_config(
            client, 'Test 4: HNSW + multi-tenancy + dict vector',
            'DiagHnswMtDict',
            {
                'properties': base_props,
                'multi_tenancy_config': Configure.multi_tenancy(enabled=True),
                'vector_config': Configure.Vectors.self_provided(
                    vector_index_config=Configure.VectorIndex.hnsw(
                        distance_metric=VectorDistances.COSINE,
                    ),
                ),
            },
            use_multi_tenancy=True,
            insert_vector={'default': TEST_VEC},
        )

        # ===== Test 5: Flat + MT + dict vector =====
        results['Flat + MT + dict'] = test_config(
            client, 'Test 5: Flat + multi-tenancy + dict vector',
            'DiagFlatMtDict',
            {
                'properties': base_props,
                'multi_tenancy_config': Configure.multi_tenancy(enabled=True),
                'vector_config': Configure.Vectors.self_provided(
                    vector_index_config=Configure.VectorIndex.flat(
                        distance_metric=VectorDistances.COSINE,
                    ),
                ),
            },
            use_multi_tenancy=True,
            insert_vector={'default': TEST_VEC},
        )

        # ===== Summary =====
        print('\n' + '=' * 50)
        print('SUMMARY:')
        for label, ok in results.items():
            status = '✓ WORKS' if ok else '✗ BROKEN'
            print(f'  {label}: {status}')

    finally:
        client.close()


if __name__ == '__main__':
    main()
