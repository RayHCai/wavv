#!/usr/bin/env python3
"""
Test vector search via raw REST API + GraphQL, bypassing weaviate-client entirely.
Also tests the legacy vectorizer_config=none approach vs named vectors.

Usage:
    python scripts/test_vector_rest.py
"""

import json
import sys
import time
from pathlib import Path

import requests

project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

from app.core.config import settings  # noqa: E402

# Build base URL and auth headers
raw_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '').split(':')[0]
BASE_URL = f'https://{raw_url}'
HEADERS = {'Content-Type': 'application/json'}
if settings.WEAVIATE_API_KEY:
    HEADERS['Authorization'] = f'Bearer {settings.WEAVIATE_API_KEY}'

TEST_VEC = [0.1] * 1024
COLLECTION = 'DiagRestTest'


def api(method: str, path: str, body: dict | None = None) -> dict:
    url = f'{BASE_URL}/v1{path}'
    resp = getattr(requests, method)(url, headers=HEADERS, json=body, timeout=15)
    if not resp.ok:
        print(f'  HTTP {resp.status_code}: {resp.text[:200]}')
    return resp.json() if resp.ok else {'error': resp.text[:200]}


def cleanup() -> None:
    requests.delete(f'{BASE_URL}/v1/schema/{COLLECTION}', headers=HEADERS, timeout=10)


def test_named_vector_approach() -> bool:
    """Test with named vector 'default' (what Configure.Vectors.self_provided() creates)."""
    print('\n=== Test A: Named vector (self_provided / vectorizer=none per named vec) ===')
    cleanup()

    # Create collection with named vector via REST
    schema = {
        'class': COLLECTION,
        'multiTenancyConfig': {'enabled': False},
        'properties': [
            {'name': 'content', 'dataType': ['text']},
        ],
        'vectorConfig': {
            'default': {
                'vectorizer': {'none': {}},
                'vectorIndexType': 'hnsw',
                'vectorIndexConfig': {
                    'distance': 'cosine',
                },
            }
        },
    }
    result = api('post', '/schema', schema)
    if 'error' in result:
        print(f'  Create failed: {result}')
        return False
    print(f'  Created collection with named vector "default"')

    # Insert object with named vector
    obj = {
        'class': COLLECTION,
        'properties': {'content': 'test named vector'},
        'vectors': {'default': TEST_VEC},
    }
    result = api('post', f'/objects', obj)
    if 'error' in result:
        print(f'  Insert failed: {result}')
        return False
    obj_id = result.get('id', '?')
    print(f'  Inserted object {obj_id}')

    time.sleep(2)

    # Query via GraphQL nearVector with targetVectors
    gql = {
        'query': f'''{{
            Get {{
                {COLLECTION}(
                    nearVector: {{
                        vector: {json.dumps(TEST_VEC[:20])}
                        targetVectors: ["default"]
                    }}
                    limit: 3
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    # Fix: use full vector
    gql = {
        'query': f'''{{
            Get {{
                {COLLECTION}(
                    nearVector: {{
                        vector: {json.dumps(TEST_VEC)}
                        targetVectors: ["default"]
                    }}
                    limit: 3
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    result = api('post', '/graphql', gql)
    data = result.get('data', {}).get('Get', {}).get(COLLECTION, [])
    print(f'  GraphQL nearVector (targetVectors=["default"]): {len(data)} results')
    if data:
        for d in data:
            print(f'    content={d.get("content", "?")[:50]}, dist={d.get("_additional", {}).get("distance")}')
        cleanup()
        return True

    # Also try without targetVectors
    gql2 = {
        'query': f'''{{
            Get {{
                {COLLECTION}(
                    nearVector: {{
                        vector: {json.dumps(TEST_VEC)}
                    }}
                    limit: 3
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    result2 = api('post', '/graphql', gql2)
    data2 = result2.get('data', {}).get('Get', {}).get(COLLECTION, [])
    print(f'  GraphQL nearVector (no targetVectors): {len(data2)} results')
    if data2:
        cleanup()
        return True

    cleanup()
    return False


def test_legacy_vectorizer_none() -> bool:
    """Test with legacy unnamed vector (vectorizer=none at class level)."""
    print('\n=== Test B: Legacy unnamed vector (vectorizer=none at class level) ===')
    cleanup()

    schema = {
        'class': COLLECTION,
        'multiTenancyConfig': {'enabled': False},
        'vectorizer': 'none',
        'vectorIndexType': 'hnsw',
        'vectorIndexConfig': {
            'distance': 'cosine',
        },
        'properties': [
            {'name': 'content', 'dataType': ['text']},
        ],
    }
    result = api('post', '/schema', schema)
    if 'error' in result:
        print(f'  Create failed: {result}')
        return False
    print(f'  Created collection with legacy vectorizer=none')

    # Insert with unnamed vector
    obj = {
        'class': COLLECTION,
        'properties': {'content': 'test unnamed vector'},
        'vector': TEST_VEC,
    }
    result = api('post', f'/objects', obj)
    if 'error' in result:
        print(f'  Insert failed: {result}')
        return False
    obj_id = result.get('id', '?')
    print(f'  Inserted object {obj_id}')

    time.sleep(2)

    # Query via GraphQL nearVector (no targetVectors needed for unnamed)
    gql = {
        'query': f'''{{
            Get {{
                {COLLECTION}(
                    nearVector: {{
                        vector: {json.dumps(TEST_VEC)}
                    }}
                    limit: 3
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    result = api('post', '/graphql', gql)
    data = result.get('data', {}).get('Get', {}).get(COLLECTION, [])
    print(f'  GraphQL nearVector: {len(data)} results')
    if data:
        for d in data:
            print(f'    content={d.get("content", "?")[:50]}, dist={d.get("_additional", {}).get("distance")}')
        cleanup()
        return True

    cleanup()
    return False


def test_existing_collection() -> bool:
    """Test near_vector on the existing TaxDocuments collection via GraphQL."""
    print(f'\n=== Test C: GraphQL nearVector on existing {settings.WEAVIATE_COLLECTION_NAME} ===')

    # Get a sample vector from the existing collection
    gql = {
        'query': f'''{{
            Get {{
                {settings.WEAVIATE_COLLECTION_NAME}(
                    limit: 1
                    tenant: "cmn8af8mq0000pe44c0by796u"
                    where: {{ path: ["chunk_level"], operator: Equal, valueInt: 2 }}
                ) {{
                    content
                    _additional {{ id vector }}
                }}
            }}
        }}'''
    }
    result = api('post', '/graphql', gql)
    errors = result.get('errors', [])
    if errors:
        print(f'  Fetch error: {errors[0].get("message", "?")}')
        return False

    items = result.get('data', {}).get('Get', {}).get(settings.WEAVIATE_COLLECTION_NAME, [])
    if not items:
        print(f'  No objects found')
        return False

    obj = items[0]
    vec = obj.get('_additional', {}).get('vector')
    if not vec:
        print(f'  Object has no vector!')
        return False
    print(f'  Got vector from existing object (dim={len(vec)})')

    # Now do near_vector with that vector
    gql2 = {
        'query': f'''{{
            Get {{
                {settings.WEAVIATE_COLLECTION_NAME}(
                    nearVector: {{
                        vector: {json.dumps(vec)}
                        targetVectors: ["default"]
                    }}
                    limit: 3
                    tenant: "cmn8af8mq0000pe44c0by796u"
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    result2 = api('post', '/graphql', gql2)
    errors2 = result2.get('errors', [])
    if errors2:
        print(f'  nearVector error: {errors2[0].get("message", "?")}')

    data2 = result2.get('data', {}).get('Get', {}).get(settings.WEAVIATE_COLLECTION_NAME, [])
    print(f'  GraphQL nearVector (with targetVectors): {len(data2)} results')

    # Try without targetVectors
    gql3 = {
        'query': f'''{{
            Get {{
                {settings.WEAVIATE_COLLECTION_NAME}(
                    nearVector: {{
                        vector: {json.dumps(vec)}
                    }}
                    limit: 3
                    tenant: "cmn8af8mq0000pe44c0by796u"
                ) {{
                    content
                    _additional {{ distance }}
                }}
            }}
        }}'''
    }
    result3 = api('post', '/graphql', gql3)
    errors3 = result3.get('errors', [])
    if errors3:
        print(f'  nearVector (no target) error: {errors3[0].get("message", "?")}')

    data3 = result3.get('data', {}).get('Get', {}).get(settings.WEAVIATE_COLLECTION_NAME, [])
    print(f'  GraphQL nearVector (no targetVectors): {len(data3)} results')

    return bool(data2 or data3)


def main() -> None:
    print('=== REST API Vector Index Test ===')
    print(f'Base URL: {BASE_URL}')

    # Check connectivity
    meta = api('get', '/meta')
    print(f'Server: {meta.get("version", "?")}')

    results = {}
    results['Named vec (REST)'] = test_named_vector_approach()
    results['Legacy unnamed (REST)'] = test_legacy_vectorizer_none()
    results['Existing collection (GQL)'] = test_existing_collection()

    print('\n' + '=' * 50)
    print('SUMMARY:')
    for label, ok in results.items():
        status = '✓ WORKS' if ok else '✗ BROKEN'
        print(f'  {label}: {status}')


if __name__ == '__main__':
    main()
