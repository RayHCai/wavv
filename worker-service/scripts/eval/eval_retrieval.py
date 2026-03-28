#!/usr/bin/env python3
"""Retrieval evaluation script.

Runs queries against a live Weaviate instance, compares results to expected
metadata, and outputs precision@k, recall@k, and MRR metrics.

Usage:
    python -m scripts.eval.eval_retrieval [--eval-file scripts/eval/eval_data.json] [--top-k 10]

Eval data format (JSON array):
    [
      {
        "query": "...",
        "expected_doc_types": ["Form 1120", "Schedule C"],
        "expected_entity": "Perrigo",
        "expected_jurisdiction": "Federal",
        "expected_tax_year": 2023
      }
    ]

Metrics:
- precision@k: fraction of retrieved chunks matching at least one expected field
- recall@k: fraction of expected fields found in at least one retrieved chunk
- MRR: mean reciprocal rank of first relevant result
"""

import argparse
import asyncio
import json
import sys
from pathlib import Path

import structlog

logger = structlog.get_logger()


def _chunk_matches_query(chunk_props: dict, eval_item: dict) -> bool:
    """Check if a retrieved chunk is relevant to the eval query."""
    matches = 0
    checks = 0

    # Check doc_type match (any of expected)
    expected_types = eval_item.get('expected_doc_types', [])
    if expected_types:
        checks += 1
        chunk_doc_type = (chunk_props.get('doc_type') or '').lower()
        if any(et.lower() in chunk_doc_type or chunk_doc_type in et.lower()
               for et in expected_types):
            matches += 1

    # Check entity match
    expected_entity = eval_item.get('expected_entity', '')
    if expected_entity:
        checks += 1
        chunk_entity = (chunk_props.get('entity_name') or '').lower()
        chunk_filer = (chunk_props.get('filer_code') or '').lower()
        entity_lower = expected_entity.lower()
        if entity_lower in chunk_entity or entity_lower in chunk_filer:
            matches += 1

    # Check jurisdiction match
    expected_jurisdiction = eval_item.get('expected_jurisdiction', '')
    if expected_jurisdiction:
        checks += 1
        chunk_jurisdiction = (chunk_props.get('jurisdiction') or '').lower()
        if expected_jurisdiction.lower() in chunk_jurisdiction:
            matches += 1

    # Check tax year match
    expected_year = eval_item.get('expected_tax_year', 0)
    if expected_year:
        checks += 1
        chunk_year = chunk_props.get('tax_year', 0)
        if chunk_year == expected_year:
            matches += 1

    # Relevant if at least half of checked fields match
    return checks > 0 and matches >= max(checks / 2, 1)


def _compute_metrics(
    results_per_query: list[list[dict]],
    eval_data: list[dict],
    top_k: int,
) -> dict:
    """Compute precision@k, recall@k, and MRR across all queries."""
    precisions = []
    recalls = []
    reciprocal_ranks = []

    for eval_item, results in zip(eval_data, results_per_query):
        relevant_count = 0
        first_relevant_rank = 0

        for rank, chunk_props in enumerate(results[:top_k], start=1):
            if _chunk_matches_query(chunk_props, eval_item):
                relevant_count += 1
                if first_relevant_rank == 0:
                    first_relevant_rank = rank

        precision = relevant_count / top_k if top_k > 0 else 0.0
        precisions.append(precision)

        # Recall: did we find at least one relevant result?
        # (Binary recall since we don't have exhaustive relevance judgments)
        recall = 1.0 if relevant_count > 0 else 0.0
        recalls.append(recall)

        rr = 1.0 / first_relevant_rank if first_relevant_rank > 0 else 0.0
        reciprocal_ranks.append(rr)

    n = len(eval_data) or 1
    return {
        'precision_at_k': round(sum(precisions) / n, 4),
        'recall_at_k': round(sum(recalls) / n, 4),
        'mrr': round(sum(reciprocal_ranks) / n, 4),
        'total_queries': len(eval_data),
        'top_k': top_k,
    }


async def _run_query(query: str, top_k: int) -> list[dict]:
    """Run a single hybrid search query against Weaviate."""
    try:
        import weaviate

        from app.core.config import settings

        client = weaviate.Client(
            url=settings.WEAVIATE_URL,
            auth_client_secret=(
                weaviate.AuthApiKey(api_key=settings.WEAVIATE_API_KEY)
                if settings.WEAVIATE_API_KEY
                else None
            ),
        )

        collection = settings.WEAVIATE_COLLECTION_NAME
        result = (
            client.query
            .get(collection, [
                'doc_type', 'entity_name', 'filer_code',
                'jurisdiction', 'tax_year', 'content',
                'chunk_level', 'content_type', 'ocr_quality_score',
            ])
            .with_hybrid(query=query, alpha=0.7)
            .with_limit(top_k)
            .with_additional(['score'])
            .do()
        )

        data = result.get('data', {}).get('Get', {}).get(collection, [])
        return data

    except Exception as e:
        logger.error('eval_query_failed', query=query, error=str(e))
        return []


async def main(eval_file: str, top_k: int) -> None:
    """Run evaluation."""
    eval_path = Path(eval_file)
    if not eval_path.exists():
        print(f'Error: eval file not found: {eval_file}')
        sys.exit(1)

    eval_data = json.loads(eval_path.read_text())
    print(f'Loaded {len(eval_data)} eval queries from {eval_file}')
    print(f'Running with top_k={top_k}\n')

    results_per_query: list[list[dict]] = []

    for i, item in enumerate(eval_data):
        query = item['query']
        print(f'  [{i+1}/{len(eval_data)}] {query}')
        results = await _run_query(query, top_k)
        results_per_query.append(results)
        print(f'    → {len(results)} results retrieved')

    metrics = _compute_metrics(results_per_query, eval_data, top_k)

    print('\n' + '=' * 60)
    print('RETRIEVAL EVALUATION RESULTS')
    print('=' * 60)
    print(f'  Queries:       {metrics["total_queries"]}')
    print(f'  Top-K:         {metrics["top_k"]}')
    print(f'  Precision@{top_k}:  {metrics["precision_at_k"]:.4f}')
    print(f'  Recall@{top_k}:     {metrics["recall_at_k"]:.4f}')
    print(f'  MRR:           {metrics["mrr"]:.4f}')
    print('=' * 60)

    # Write results to file
    output_path = eval_path.parent / 'eval_results.json'
    output_path.write_text(json.dumps(metrics, indent=2))
    print(f'\nResults saved to {output_path}')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Retrieval evaluation')
    parser.add_argument(
        '--eval-file',
        default='scripts/eval/eval_data.json',
        help='Path to eval data JSON file',
    )
    parser.add_argument(
        '--top-k',
        type=int,
        default=10,
        help='Number of results to retrieve per query',
    )
    args = parser.parse_args()
    asyncio.run(main(args.eval_file, args.top_k))
