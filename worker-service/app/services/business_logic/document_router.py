"""Document routing based on P0 metadata extraction results.

Reconciles the document classifier's category with P0-extracted document_category
to determine the final routing for the chunking pipeline.

The classifier (fast heuristic + Haiku fallback) runs pre-P0 and provides an
initial doc_category. After P0 extracts document_category from the document
content, this router refines the routing decision.
"""

import re

import structlog

from app.core.config import settings

logger = structlog.get_logger()


def classify_document_track(
    metadata,
    classifier_category: str = '',
) -> str:
    """Determine document routing track from P0 metadata and classifier output.

    Returns a doc_category string compatible with chunk_docling_document routing:
    - 'tax_return': Full pipeline (two-pass form splitting, KV extraction, cross-ref)
    - 'workpaper': Regex-only form splitting, no Haiku fallback
    - 'correspondence': Dedicated correspondence chunker or narrative fallback
    - 'spreadsheet_schedule': Excel-specific handling
    - 'unknown': Conservative defaults (skip form splitting)

    Priority:
    1. Spreadsheet detection from classifier (file-type-based, highly reliable)
    2. P0 document_category when available
    3. Classifier category as fallback
    4. Regex heuristic on doc_type as last resort

    Args:
        metadata: DocumentMetadata from P0 extraction (or None)
        classifier_category: Category from document_classifier.py

    Returns:
        Final doc_category for chunk_docling_document routing
    """
    if not settings.ENABLE_DOCUMENT_ROUTING:
        return classifier_category or 'tax_return'

    # Spreadsheet detection is file-type-based and highly reliable — trust it
    if classifier_category == 'spreadsheet_schedule':
        return 'spreadsheet_schedule'

    # Use P0's document_category if available
    p0_category = getattr(metadata, 'document_category', '') if metadata else ''

    if p0_category:
        p0_to_route = {
            'tax_return': 'tax_return',
            'tax_workpaper': 'workpaper',
            'correspondence': 'correspondence',
            'general': 'correspondence',  # general docs skip form splitting
        }
        resolved = p0_to_route.get(p0_category)
        if resolved:
            if resolved != classifier_category and classifier_category:
                logger.info(
                    'document_routing_p0_override',
                    p0_category=p0_category,
                    classifier_category=classifier_category,
                    resolved=resolved,
                )
            return resolved

    # Fallback: trust classifier
    if classifier_category:
        return classifier_category

    # Last resort: check doc_type for form/schedule patterns
    doc_type = getattr(metadata, 'doc_type', '') if metadata else ''
    if doc_type and re.match(r'(?:Form|Schedule)\s+\w+', doc_type, re.IGNORECASE):
        return 'tax_return'

    return 'tax_return'
