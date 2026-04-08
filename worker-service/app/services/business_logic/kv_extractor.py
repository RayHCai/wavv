"""Structured key-value extraction from form chunks.

Extracts line-level data from form chunks at ingestion time using
Claude Haiku, storing the result as a JSON field on the chunk.
This enables direct lookups for specific form values at query time.
"""

import json
import re
from dataclasses import asdict, dataclass, field

import structlog

from app.core.config import settings
from app.services.langfuse_client import langfuse_generation

logger = structlog.get_logger()


@dataclass
class FormLineItem:
    """A single line item extracted from a form."""

    form: str = ''
    part: str = ''
    line: str = ''
    description: str = ''
    value: str = ''
    tax_year: int = 0


@dataclass
class StructuredData:
    """Structured key-value data extracted from a chunk."""

    line_items: list[FormLineItem] = field(default_factory=list)

    def to_json(self) -> str:
        """Serialize to JSON string for Weaviate storage."""
        return json.dumps([asdict(item) for item in self.line_items])

    @classmethod
    def from_json(cls, json_str: str) -> 'StructuredData':
        """Deserialize from JSON string."""
        if not json_str:
            return cls()
        try:
            items = json.loads(json_str)
            return cls(line_items=[FormLineItem(**item) for item in items])
        except (json.JSONDecodeError, TypeError):
            return cls()


KV_EXTRACTION_PROMPT = """\
You are a form data extraction assistant. Extract structured line-level data \
from the following tax form content.

Form type: {doc_type}
Tax year: {tax_year}

Form content:
---
{chunk_content}
---

Extract each line item as a JSON array. Each item should have:
- "form": the form number (e.g., "CT-1120CU")
- "part": the part or section (e.g., "Part I", "Part III")
- "line": the line number (e.g., "1", "2a", "7")
- "description": what the line represents (e.g., "Gross receipts or sales")
- "value": the value on that line (e.g., "$1,234,567", "0", "-62780")
- "tax_year": {tax_year}

If a line has no clear value or is a header/instruction, skip it.
Return ONLY a JSON array, no other text. Return [] if no extractable data."""


async def extract_structured_kv(
    chunk_content: str,
    doc_type: str = '',
    tax_year: int = 0,
) -> StructuredData | None:
    """Extract structured key-value pairs from a form chunk using Haiku.

    Only called for chunks detected as structured form content.
    Returns None if extraction is disabled or the chunk doesn't
    contain extractable form data.

    Args:
        chunk_content: The chunk's text content
        doc_type: Document type from metadata
        tax_year: Tax year from metadata

    Returns:
        StructuredData with extracted line items, or None
    """
    import anthropic

    if not settings.ANTHROPIC_API_KEY:
        logger.warning('anthropic_api_key_not_configured_skipping_kv_extraction')
        return None

    if not chunk_content.strip():
        return None

    prompt = KV_EXTRACTION_PROMPT.format(
        doc_type=doc_type or 'Unknown',
        tax_year=tax_year or 'Unknown',
        chunk_content=chunk_content,
    )

    logger.info(
        'extracting_structured_kv',
        doc_type=doc_type,
        content_length=len(chunk_content),
    )

    messages = [{'role': 'user', 'content': prompt}]

    try:
        async with langfuse_generation(
            name='structured_kv_extraction',
            model=settings.KV_EXTRACTION_MODEL,
            input_payload={'messages': messages},
            model_parameters={
                'max_tokens': settings.KV_EXTRACTION_MAX_TOKENS,
            },
            metadata={
                'doc_type': doc_type,
                'tax_year': tax_year,
                'content_length': len(chunk_content),
            },
        ) as gen:
            async with anthropic.AsyncAnthropic(
                api_key=settings.ANTHROPIC_API_KEY
            ) as client:
                response = await client.messages.create(
                    model=settings.KV_EXTRACTION_MODEL,
                    max_tokens=settings.KV_EXTRACTION_MAX_TOKENS,
                    messages=messages,
                )

            response_text = response.content[0].text
            usage = getattr(response, 'usage', None)
            usage_details = None
            if usage is not None:
                usage_details = {
                    'input': getattr(usage, 'input_tokens', 0),
                    'output': getattr(usage, 'output_tokens', 0),
                }
            gen.set_output(response_text, usage_details=usage_details)
            return _parse_kv_response(response_text, doc_type, tax_year)

    except Exception as e:
        logger.warning(
            'kv_extraction_failed',
            error=str(e),
            doc_type=doc_type,
        )
        return None


def _salvage_truncated_json(text: str) -> list[dict] | None:
    """Attempt to recover complete items from a truncated JSON array.

    When the LLM response is cut off mid-array due to max_tokens, this
    finds the last complete object and closes the array so we can parse
    the items that were fully generated.
    """
    # Find the last complete object boundary: "},", "} ,", or "}\n"
    # then close the array after it.
    last_brace = text.rfind('}')
    while last_brace > 0:
        candidate = text[: last_brace + 1].rstrip().rstrip(',').rstrip() + ']'
        # Ensure it starts as an array
        if not candidate.lstrip().startswith('['):
            return None
        try:
            result = json.loads(candidate)
            if isinstance(result, list) and len(result) > 0:
                return result
        except json.JSONDecodeError:
            pass
        # Try the previous closing brace
        last_brace = text.rfind('}', 0, last_brace)
    return None


def _parse_kv_response(
    response_text: str,
    doc_type: str,
    tax_year: int,
) -> StructuredData:
    """Parse Haiku's JSON array response into StructuredData."""
    cleaned = response_text.strip()

    # Strip markdown code fences — extract content between ``` markers
    fence_match = re.search(r'```\w*\n(.*?)```', cleaned, re.DOTALL)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    elif cleaned.startswith('```'):
        # Truncated response with opening fence but no closing fence
        cleaned = re.sub(r'^```\w*\n', '', cleaned).strip()

    try:
        items_raw = json.loads(cleaned)
    except json.JSONDecodeError:
        items_raw = _salvage_truncated_json(cleaned)
        if items_raw is None:
            logger.warning('kv_json_parse_failed', response=response_text[:200])
            return StructuredData()
        logger.info(
            'kv_json_salvaged_from_truncated_response', salvaged_count=len(items_raw)
        )

    if not isinstance(items_raw, list):
        return StructuredData()

    line_items = []
    for item in items_raw:
        if not isinstance(item, dict):
            continue
        line_items.append(
            FormLineItem(
                form=str(item.get('form', doc_type)),
                part=str(item.get('part', '')),
                line=str(item.get('line', '')),
                description=str(item.get('description', '')),
                value=str(item.get('value', '')),
                tax_year=int(item.get('tax_year', tax_year)),
            )
        )

    logger.info('kv_extracted', line_item_count=len(line_items))
    return StructuredData(line_items=line_items)
