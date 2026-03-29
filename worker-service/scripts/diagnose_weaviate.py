#!/usr/bin/env python3
"""
Diagnostic script to investigate why Weaviate hybrid search returns 0 results.

Usage:
    python scripts/diagnose_weaviate.py [tenant_id]
"""

import json
import sys
from pathlib import Path

project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import voyageai  # noqa: E402
import weaviate  # noqa: E402
from weaviate.classes.tenants import Tenant, TenantActivityStatus  # noqa: E402

from app.core.config import settings  # noqa: E402
from app.services.weaviate_client import create_weaviate_client  # noqa: E402


def diagnose(tenant_id: str | None = None) -> None:
    print('=== Weaviate Diagnostic v2 ===')
    print(f'Collection: {settings.WEAVIATE_COLLECTION_NAME}')
    print(f'URL: {settings.WEAVIATE_URL}')
    print(f'ENABLE_SEPARATE_BM25_FIELD: {settings.ENABLE_SEPARATE_BM25_FIELD}')
    print()

    client = create_weaviate_client()

    try:
        # --- Connectivity ---
        meta = client.get_meta()
        print(f'[OK] Weaviate server: {meta.get("version", "?")}')

        collection = client.collections.get(settings.WEAVIATE_COLLECTION_NAME)

        # --- Collection config ---
        print('\n--- Collection config ---')
        try:
            config = collection.config.get()
            print(f'  Multi-tenancy: {config.multi_tenancy_config.enabled}')
            print(f'  Replication factor: {config.replication_config.factor}')

            # Vector config
            for vc_name, vc in config.vector_config.items():
                print(f'  Vector "{vc_name}": index_type={type(vc.vector_index_config).__name__}, '
                      f'distance={getattr(vc.vector_index_config, "distance_metric", "?")}')
                vectorizer = getattr(vc, 'vectorizer', None)
                print(f'    vectorizer={vectorizer}')

            # Check indexSearchable on key properties
            for prop in config.properties:
                if prop.name in ('content', 'content_searchable', 'chunk_level', 'doc_type'):
                    searchable = getattr(prop, 'index_searchable', '?')
                    filterable = getattr(prop, 'index_filterable', '?')
                    tokenization = getattr(prop, 'tokenization', '?')
                    print(f'  Property "{prop.name}": type={prop.data_type}, '
                          f'searchable={searchable}, filterable={filterable}, '
                          f'tokenization={tokenization}')
        except Exception as e:
            print(f'  [ERROR] Could not read config: {e}')
            try:
                config = collection.config.get(simple=True)
                print(f'  (simple mode) Properties: {len(config.properties)}')
            except Exception as e2:
                print(f'  [ERROR] Simple config also failed: {e2}')

        # --- Tenants ---
        tenants = collection.tenants.get()
        print(f'\n[OK] {len(tenants)} tenant(s):')
        for name, info in tenants.items():
            print(f'  - {name}: {info.activity_status}')

        if not tenant_id:
            tenant_id = list(tenants.keys())[0] if tenants else None
        if not tenant_id:
            print('[ERROR] No tenants!')
            return

        # --- Activate & scope ---
        print(f'\n--- Tenant: {tenant_id} ---')
        collection.tenants.update(
            tenants=[Tenant(name=tenant_id, activity_status=TenantActivityStatus.ACTIVE)]
        )
        tc = collection.with_tenant(tenant_id)

        # --- Object counts ---
        print('\n--- Object counts ---')
        agg = tc.aggregate.over_all(total_count=True)
        print(f'  Total: {agg.total_count}')
        for level in [0, 1, 2]:
            f = weaviate.classes.query.Filter.by_property('chunk_level').equal(level)
            r = tc.query.fetch_objects(filters=f, limit=1000)
            print(f'  chunk_level={level}: {len(r.objects)}')

        # --- Fetch a sample object (full detail) ---
        print('\n--- Sample object (first level-2, with vector) ---')
        f = weaviate.classes.query.Filter.by_property('chunk_level').equal(2)
        sample = tc.query.fetch_objects(filters=f, limit=1, include_vector=True)
        if not sample.objects:
            print('[ERROR] No level-2 objects found!')
            return

        obj = sample.objects[0]
        props = obj.properties
        print(f'  UUID: {obj.uuid}')
        print(f'  chunk_id: {props.get("chunk_id", "?")}')
        print(f'  content (first 100): {props.get("content", "")[:100]}')
        print(f'  content_searchable (first 100): {props.get("content_searchable", "")[:100]}')
        print(f'  chunk_level: {props.get("chunk_level")}')
        print(f'  doc_type: {props.get("doc_type")}')

        # Vector details
        raw_vec = obj.vector
        print(f'  vector type: {type(raw_vec).__name__}')
        if isinstance(raw_vec, dict):
            print(f'  vector keys: {list(raw_vec.keys())}')
            for k, v in raw_vec.items():
                print(f'  vector["{k}"]: dim={len(v)}, first3={v[:3]}')
            vec = list(raw_vec.values())[0]
        elif isinstance(raw_vec, list):
            print(f'  vector: dim={len(raw_vec)}, first3={raw_vec[:3]}')
            vec = raw_vec
        else:
            print(f'  vector: {raw_vec}')
            vec = None

        # --- BM25 tests ---
        print('\n--- BM25 tests ---')
        # Use a word we KNOW is in the content
        content_text = props.get('content', '')
        searchable_text = props.get('content_searchable', '')
        # Pick a distinctive word from content
        test_words = [w for w in content_text.split() if len(w) > 4 and w.isalpha()][:3]
        test_word = test_words[0] if test_words else 'tax'
        print(f'  Test word: "{test_word}" (from content of sample chunk)')

        for field_name in ['content', 'content_searchable', None]:
            label = field_name or 'ALL fields'
            try:
                kwargs = {'query': test_word, 'limit': 5}
                if field_name:
                    kwargs['query_properties'] = [field_name]
                r = tc.query.bm25(**kwargs)
                print(f'  BM25 on {label}: {len(r.objects)} results')
            except Exception as e:
                print(f'  BM25 on {label}: ERROR - {e}')

        # --- near_vector tests ---
        print('\n--- near_vector tests ---')
        if vec:
            # Test 1: plain list
            try:
                r = tc.query.near_vector(near_vector=vec, limit=5)
                print(f'  near_vector(list): {len(r.objects)} results')
            except Exception as e:
                print(f'  near_vector(list): ERROR - {e}')

            # Test 2: as dict with "default" key
            try:
                r = tc.query.near_vector(near_vector={'default': vec}, limit=5)
                print(f'  near_vector(dict "default"): {len(r.objects)} results')
            except Exception as e:
                print(f'  near_vector(dict "default"): ERROR - {e}')

            # Test 3: with target_vector parameter
            try:
                r = tc.query.near_vector(
                    near_vector=vec, limit=5, target_vector='default'
                )
                print(f'  near_vector(target_vector="default"): {len(r.objects)} results')
            except Exception as e:
                print(f'  near_vector(target="default"): ERROR - {e}')

        # --- Hybrid tests (with real embedding) ---
        print('\n--- Hybrid tests (with real VoyageAI embedding) ---')
        try:
            vo = voyageai.Client(api_key=settings.VOYAGE_AI_API_KEY)
            emb_result = vo.embed(
                texts=[test_word],
                model=settings.VOYAGE_EMBEDDING_MODEL,
                input_type='query',
            )
            query_vec = emb_result.embeddings[0]
            print(f'  Query embedding: dim={len(query_vec)}')

            # Test A: hybrid with vector as plain list
            try:
                r = tc.query.hybrid(
                    query=test_word,
                    vector=query_vec,
                    alpha=0.5,
                    limit=5,
                    return_metadata=weaviate.classes.query.MetadataQuery(score=True),
                )
                print(f'  hybrid(vector=list, alpha=0.5): {len(r.objects)} results')
                for o in r.objects[:2]:
                    print(f'    score={o.metadata.score:.4f}, chunk_level={o.properties.get("chunk_level")}')
            except Exception as e:
                print(f'  hybrid(vector=list): ERROR - {e}')

            # Test B: hybrid with query_properties on content (not content_searchable)
            try:
                r = tc.query.hybrid(
                    query=test_word,
                    vector=query_vec,
                    alpha=0.5,
                    limit=5,
                    query_properties=['content'],
                    return_metadata=weaviate.classes.query.MetadataQuery(score=True),
                )
                print(f'  hybrid(vector=list, query_props=["content"]): {len(r.objects)} results')
            except Exception as e:
                print(f'  hybrid(query_props=content): ERROR - {e}')

            # Test C: hybrid with chunk_level=2 filter
            try:
                flt = weaviate.classes.query.Filter.by_property('chunk_level').equal(2)
                r = tc.query.hybrid(
                    query=test_word,
                    vector=query_vec,
                    alpha=0.5,
                    limit=5,
                    filters=flt,
                    return_metadata=weaviate.classes.query.MetadataQuery(score=True),
                )
                print(f'  hybrid(vector=list, chunk_level=2): {len(r.objects)} results')
            except Exception as e:
                print(f'  hybrid(chunk_level=2): ERROR - {e}')

            # Test D: hybrid alpha=0.0 (pure BM25) with vector still provided
            try:
                r = tc.query.hybrid(
                    query=test_word,
                    vector=query_vec,
                    alpha=0.0,
                    limit=5,
                )
                print(f'  hybrid(alpha=0.0, pure BM25 with vector): {len(r.objects)} results')
            except Exception as e:
                print(f'  hybrid(alpha=0.0): ERROR - {e}')

            # Test E: hybrid alpha=1.0 (pure vector)
            try:
                r = tc.query.hybrid(
                    query=test_word,
                    vector=query_vec,
                    alpha=1.0,
                    limit=5,
                )
                print(f'  hybrid(alpha=1.0, pure vector): {len(r.objects)} results')
            except Exception as e:
                print(f'  hybrid(alpha=1.0): ERROR - {e}')

            # Test F: hybrid with vector as dict
            try:
                r = tc.query.hybrid(
                    query=test_word,
                    vector={'default': query_vec},
                    alpha=0.5,
                    limit=5,
                )
                print(f'  hybrid(vector=dict "default"): {len(r.objects)} results')
            except Exception as e:
                print(f'  hybrid(vector=dict): ERROR - {e}')

            # Test G: Async indexing detection — insert a test object and poll
            # until near_vector finds it (or timeout). This determines whether
            # HNSW is broken vs just delayed by async indexing.
            print('\n--- Test G: Async indexing detection (insert → poll near_vector) ---')
            import time
            import uuid as _uuid

            _test_props = {
                'chunk_id': '', 'document_id': 'diag_test',
                'content': 'diagnostic test object for async indexing check',
                'content_searchable': 'diagnostic test object for async indexing check',
                'parent_id': '', 'chunk_level': 2, 'section_header': '',
                'page_number': 0, 'is_table': False, 'doc_type': '', 'tax_year': 0,
                'entity_name': '', 'entity_id': '', 'resolved_entity_id': '',
                'jurisdiction': '', 'original_filename': '', 'filer_code': '',
                'binder_code': '', 'document_number': '', 'document_category': '',
                'doc_description': '', 'chunk_description': '', 'retrieval_description': '',
                'structured_data': '', 'supports_form_line': '', 'content_type': '',
                'ocr_quality_score': 0.0, 'is_amended': False, 'filing_period_start': '',
                'filing_period_end': '', 'jurisdictions': [],
                'correspondence_sender': '', 'correspondence_recipient': '',
                'correspondence_date': '', 'correspondence_subject': '', 'notice_type': '',
            }

            for vec_format_label, vec_value in [
                ('plain list', query_vec),
                ('dict {default: vec}', {'default': query_vec}),
            ]:
                test_chunk_id = f'__diag_{_uuid.uuid4().hex[:8]}'
                _test_props['chunk_id'] = test_chunk_id
                try:
                    tc.data.insert(properties=_test_props, vector=vec_value)
                    print(f'\n  Inserted ({vec_format_label}), chunk_id={test_chunk_id}')

                    # Poll near_vector for up to 30 seconds
                    found = False
                    for attempt in range(15):
                        time.sleep(2)
                        r = tc.query.near_vector(
                            near_vector=query_vec, limit=5,
                            target_vector='default',
                        )
                        count = len(r.objects)
                        ids = [o.properties.get('chunk_id', '?')[:30] for o in r.objects]
                        if count > 0:
                            print(f'    [{attempt*2+2}s] near_vector: {count} results → {ids}')
                            found = True
                            break
                        else:
                            print(f'    [{attempt*2+2}s] near_vector: 0 results...')

                    if found:
                        print(f'  ✓ Vector indexed after ~{attempt*2+2}s ({vec_format_label})')
                    else:
                        print(f'  ✗ Vector NOT indexed after 30s ({vec_format_label})')

                except Exception as e:
                    print(f'  [ERROR] {vec_format_label}: {e}')
                finally:
                    # Cleanup
                    try:
                        flt = weaviate.classes.query.Filter.by_property('chunk_id').equal(test_chunk_id)
                        tc.data.delete_many(where=flt)
                    except Exception:
                        pass

            # Test H: Check node status / vector queue length via REST
            print('\n--- Test H: Node status (vector queue length) ---')
            try:
                # Use the internal HTTP connection to hit /v1/nodes
                import requests as _req
                base_url = f'https://{settings.WEAVIATE_URL.replace("http://", "").replace("https://", "").split(":")[0]}'
                headers = {}
                if settings.WEAVIATE_API_KEY:
                    headers['Authorization'] = f'Bearer {settings.WEAVIATE_API_KEY}'
                resp = _req.get(f'{base_url}/v1/nodes', headers=headers, timeout=10)
                if resp.ok:
                    nodes_data = resp.json()
                    for node in nodes_data.get('nodes', []):
                        name = node.get('name', '?')
                        status = node.get('status', '?')
                        print(f'  Node: {name}, status: {status}')
                        for shard in node.get('shards', []):
                            coll = shard.get('class', '?')
                            obj_count = shard.get('objectCount', '?')
                            vq = shard.get('vectorQueueLength', 'N/A')
                            viq = shard.get('vectorIndexingStatus', 'N/A')
                            print(f'    Shard: {coll}, objects={obj_count}, '
                                  f'vectorQueue={vq}, indexStatus={viq}')
                else:
                    print(f'  REST /v1/nodes: HTTP {resp.status_code}')
            except Exception as e:
                print(f'  [ERROR] Node status check failed: {e}')

        except Exception as e:
            print(f'  [ERROR] VoyageAI embedding failed: {e}')

    finally:
        client.close()

    print('\n=== Diagnostic v2 complete ===')


if __name__ == '__main__':
    tid = sys.argv[1] if len(sys.argv) > 1 else None
    diagnose(tid)
