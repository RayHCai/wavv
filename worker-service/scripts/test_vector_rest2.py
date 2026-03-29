#!/usr/bin/env python3
"""
Minimal REST test: confirm vector storage + check WCS cluster config.

Usage:
    python scripts/test_vector_rest2.py
"""

import json
import sys
import time
from pathlib import Path

import requests

project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

from app.core.config import settings  # noqa: E402

raw_url = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '').split(':')[0]
BASE_URL = f'https://{raw_url}'
HEADERS = {'Content-Type': 'application/json'}
if settings.WEAVIATE_API_KEY:
    HEADERS['Authorization'] = f'Bearer {settings.WEAVIATE_API_KEY}'

TEST_VEC = [0.1] * 1024
COLL = 'DiagMinimal'


def api(method, path, body=None):
    url = f'{BASE_URL}/v1{path}'
    resp = getattr(requests, method)(url, headers=HEADERS, json=body, timeout=15)
    return resp


def main():
    print('=== Minimal Vector Storage + Cluster Check ===')
    print(f'URL: {BASE_URL}')

    # 1. Cluster meta
    r = api('get', '/meta')
    meta = r.json()
    print(f'\nServer version: {meta.get("version")}')
    print(f'Modules: {list(meta.get("modules", {}).keys())[:10]}')

    # 2. Node status (check for async indexing / vector queue)
    print('\n--- Node Status ---')
    r = api('get', '/nodes')
    if r.ok:
        for node in r.json().get('nodes', []):
            print(f'  Node: {node.get("name")}, status: {node.get("status")}')
            print(f'  Version: {node.get("version")}')
            stats = node.get('stats', {})
            print(f'  Stats: objectCount={stats.get("objectCount")}, shardCount={stats.get("shardCount")}')
            for shard in (node.get('shards') or [])[:5]:
                print(f'    Shard: class={shard.get("class")}, '
                      f'objects={shard.get("objectCount")}, '
                      f'vectorIndexingStatus={shard.get("vectorIndexingStatus")}, '
                      f'vectorQueueLength={shard.get("vectorQueueLength")}')
            if len(node.get('shards') or []) > 5:
                print(f'    ... and {len(node["shards"]) - 5} more shards')
    else:
        print(f'  /v1/nodes: HTTP {r.status_code} - {r.text[:100]}')

    # 3. Create minimal test collection (unnamed vector)
    print('\n--- Test: Create, Insert, Verify, Search ---')
    # Cleanup
    api('delete', f'/schema/{COLL}')

    schema = {
        'class': COLL,
        'vectorizer': 'none',
        'vectorIndexType': 'hnsw',
        'properties': [{'name': 'text', 'dataType': ['text']}],
    }
    r = api('post', '/schema', schema)
    if not r.ok:
        print(f'  Create FAILED: {r.text[:200]}')
        return
    print(f'  Created {COLL}')

    # Insert
    obj = {
        'class': COLL,
        'properties': {'text': 'hello'},
        'vector': TEST_VEC,
    }
    r = api('post', '/objects', obj)
    if not r.ok:
        print(f'  Insert FAILED: {r.text[:200]}')
        return
    obj_id = r.json().get('id')
    print(f'  Inserted {obj_id}')

    # Fetch back — check vector is stored
    r = api('get', f'/objects/{COLL}/{obj_id}?include=vector')
    if r.ok:
        data = r.json()
        vec = data.get('vector', [])
        print(f'  Fetch back: vector dim={len(vec)}, first3={vec[:3]}')
        if not vec:
            print(f'  *** VECTOR NOT STORED! This confirms server-side issue.')
    else:
        print(f'  Fetch FAILED: {r.text[:200]}')

    # Wait and search
    for wait in [2, 5, 10, 20, 30]:
        time.sleep(wait - (2 if wait > 2 else 0))  # cumulative
        gql = {
            'query': f'''{{
                Get {{
                    {COLL}(
                        nearVector: {{ vector: {json.dumps(TEST_VEC)} }}
                        limit: 1
                    ) {{ text _additional {{ distance }} }}
                }}
            }}'''
        }
        r = api('post', '/graphql', gql)
        if r.ok:
            items = r.json().get('data', {}).get('Get', {}).get(COLL, [])
            errors = r.json().get('errors', [])
            if errors:
                print(f'  [{wait}s] GQL error: {errors[0].get("message", "?")[:80]}')
            else:
                print(f'  [{wait}s] nearVector: {len(items)} results')
                if items:
                    print(f'  ✓ VECTOR SEARCH WORKS after {wait}s!')
                    break
        else:
            print(f'  [{wait}s] HTTP {r.status_code}')
    else:
        print(f'  ✗ Vector search still returns 0 after 30s')

    # Also check: existing TaxDocuments with named vector GraphQL syntax
    print(f'\n--- Existing {settings.WEAVIATE_COLLECTION_NAME}: named vector fetch ---')
    gql = {
        'query': f'''{{
            Get {{
                {settings.WEAVIATE_COLLECTION_NAME}(
                    limit: 1
                    tenant: "cmn8af8mq0000pe44c0by796u"
                    where: {{ path: ["chunk_level"], operator: Equal, valueInt: 2 }}
                ) {{
                    chunkId
                    _additional {{
                        id
                        vectors {{ default }}
                    }}
                }}
            }}
        }}'''
    }
    r = api('post', '/graphql', gql)
    if r.ok:
        result = r.json()
        errors = result.get('errors', [])
        if errors:
            print(f'  Error: {errors[0].get("message", "?")[:100]}')
        items = result.get('data', {}).get('Get', {}).get(settings.WEAVIATE_COLLECTION_NAME, [])
        if items:
            obj = items[0]
            add = obj.get('_additional', {})
            vecs = add.get('vectors', {})
            default_vec = vecs.get('default', [])
            print(f'  chunk_id: {obj.get("chunkId")}')
            print(f'  vectors.default: dim={len(default_vec)}, first3={default_vec[:3]}')
        else:
            print(f'  No items returned')
    else:
        print(f'  HTTP {r.status_code}: {r.text[:100]}')

    # Cleanup
    api('delete', f'/schema/{COLL}')
    print('\n  Cleaned up test collection')


if __name__ == '__main__':
    main()
