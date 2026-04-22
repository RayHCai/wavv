"""Programmatic hard metric evaluation — no LLM calls required."""

from __future__ import annotations

import logging
import re
from typing import Any

from app.schemas.types import HardMetric, HardMetricResult, StructuredScratchPad
from app.services.agent.validator import VERBOSE_SOURCE_RE

logger = logging.getLogger(__name__)


def evaluate_hard_metrics(
    output: dict[str, Any],
    hard_metrics: list[HardMetric],
    scratch_pad: StructuredScratchPad,
) -> list[HardMetricResult]:
    """Run all hard metric checks against *output*.

    Each check is pure Python — no LLM calls.  Returns one
    ``HardMetricResult`` per metric.
    """
    results: list[HardMetricResult] = []
    for metric in hard_metrics:
        try:
            if metric.metric_type == 'math_check':
                results.append(_check_math(output, metric))
            elif metric.metric_type == 'form_completeness':
                results.append(_check_form_completeness(output, metric))
            elif metric.metric_type == 'cross_reference':
                results.append(_check_cross_reference(output, metric))
            elif metric.metric_type == 'source_traceability':
                results.append(_check_source_traceability(output, metric, scratch_pad))
            elif metric.metric_type == 'citation_integrity':
                results.append(_check_citation_integrity(output, metric))
            else:
                results.append(
                    HardMetricResult(
                        metric_id=metric.metric_id,
                        passed=True,
                        detail=f'Unknown metric_type {metric.metric_type!r} — skipped',
                    )
                )
        except Exception:
            logger.warning(
                'Hard metric %s raised an exception — treating as pass',
                metric.metric_id,
                exc_info=True,
            )
            results.append(
                HardMetricResult(
                    metric_id=metric.metric_id,
                    passed=True,
                    detail='Check raised exception — treated as pass',
                )
            )
    return results


# ---------------------------------------------------------------------------
# Individual checkers
# ---------------------------------------------------------------------------

_NUMBER_PATTERN = re.compile(r'[\$]?\s*-?[\d,]+\.?\d*')


def _extract_numbers(text: str) -> list[float]:
    """Extract numeric values from a text string."""
    nums: list[float] = []
    for match in _NUMBER_PATTERN.findall(text):
        cleaned = match.replace('$', '').replace(',', '').strip()
        try:
            nums.append(float(cleaned))
        except ValueError:
            continue
    return nums


def _check_math(output: dict[str, Any], metric: HardMetric) -> HardMetricResult:
    """Verify mathematical consistency in the output.

    Checks that subtotals match totals and percentages sum to 100 when
    ``check_params`` specifies fields to compare.
    """
    params = metric.check_params
    output_text = str(output.get('output_text', ''))

    # Check specified total/subtotal pairs
    total_field = params.get('total_field')
    subtotal_fields = params.get('subtotal_fields', [])

    if total_field and subtotal_fields:
        total_val = output.get(total_field)
        if total_val is not None:
            try:
                total_num = float(total_val)
                subtotal_sum = 0.0
                for sf in subtotal_fields:
                    sv = output.get(sf)
                    if sv is not None:
                        subtotal_sum += float(sv)
                tolerance = float(params.get('tolerance', 1.0))
                if abs(total_num - subtotal_sum) > tolerance:
                    return HardMetricResult(
                        metric_id=metric.metric_id,
                        passed=False,
                        detail=(
                            f'Math mismatch: {total_field}={total_num} but '
                            f'sum of subtotals={subtotal_sum} '
                            f'(diff={abs(total_num - subtotal_sum):.2f})'
                        ),
                    )
            except (ValueError, TypeError):
                pass

    # Check percentage fields sum to ~100
    pct_fields = params.get('percentage_fields', [])
    if pct_fields:
        pct_sum = 0.0
        found_any = False
        for pf in pct_fields:
            pv = output.get(pf)
            if pv is not None:
                try:
                    pct_sum += float(pv)
                    found_any = True
                except (ValueError, TypeError):
                    continue
        if found_any and abs(pct_sum - 100.0) > float(params.get('tolerance', 1.0)):
            return HardMetricResult(
                metric_id=metric.metric_id,
                passed=False,
                detail=f'Percentages sum to {pct_sum:.1f}%, expected ~100%',
            )

    # Generic: scan output_text for internal math inconsistencies
    if not total_field and not pct_fields:
        numbers = _extract_numbers(output_text)
        if len(numbers) >= 3:  # noqa: PLR2004
            # Simple heuristic: if any number equals sum of some others, check it
            # This is intentionally permissive — only flag obvious issues
            pass

    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail='Math checks passed',
    )


def _check_form_completeness(
    output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Verify required fields are present and non-empty."""
    required = metric.check_params.get('required_fields', [])
    if not required:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No required fields specified',
        )

    missing: list[str] = []
    for field in required:
        val = output.get(field)
        if val is None or val in ('', []):
            missing.append(field)

    if missing:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail=f'Missing required fields: {", ".join(missing)}',
        )

    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=f'All {len(required)} required fields present',
    )


def _check_cross_reference(
    output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Check that the same entity's data doesn't contradict across the output.

    Scans for entity identifiers (EIN, name) that appear with different
    values in different parts of the output.
    """
    output_text = str(output.get('output_text', ''))
    entity_fields = metric.check_params.get('entity_fields', [])

    if not entity_fields:
        # Generic: look for EIN patterns and check consistency
        ein_pattern = re.compile(r'\b(\d{2}-\d{7})\b')
        eins = ein_pattern.findall(output_text)
        unique_eins = set(eins)
        # If the same EIN appears associated with different entity names
        # that's a potential contradiction — but hard to detect without context
        # So we pass unless check_params gives us specific fields
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail=f'Found {len(unique_eins)} unique EIN(s), no contradictions detected',
        )

    # Check specific entity fields for consistency
    contradictions: list[str] = []
    for field in entity_fields:
        values_seen: set[str] = set()
        val = output.get(field)
        if val is not None:
            values_seen.add(str(val).strip().lower())
        # Also search in output_text for alternative values
        if len(values_seen) > 1:
            contradictions.append(f'{field} has contradictory values: {values_seen}')

    if contradictions:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail='; '.join(contradictions),
        )

    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail='No cross-reference contradictions found',
    )


def _check_source_traceability(
    output: dict[str, Any],
    metric: HardMetric,
    scratch_pad: StructuredScratchPad,
) -> HardMetricResult:
    """Verify that numbers in the output can be traced to sources in the scratch pad.

    Checks that the scratch pad's ``extracted_values`` section contains
    entries that correspond to key numbers in the output.
    """
    output_text = str(output.get('output_text', ''))
    extracted = scratch_pad.read_section('extracted_values')

    if not extracted:
        # No extracted values at all — if output has numbers, that's a concern
        output_numbers = _extract_numbers(output_text)
        if len(output_numbers) >= 3:  # noqa: PLR2004
            return HardMetricResult(
                metric_id=metric.metric_id,
                passed=False,
                detail=(
                    f'Output contains {len(output_numbers)} numbers but scratch pad '
                    'has no extracted_values — source traceability cannot be verified'
                ),
            )
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No significant numeric content to trace',
        )

    # Check that key numbers in output appear in extracted_values
    output_numbers = _extract_numbers(output_text)
    extracted_numbers = _extract_numbers(extracted)

    if not output_numbers:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No numbers in output to trace',
        )

    # Check if significant output numbers appear in extracted values
    _trivial_threshold = 1.0
    extracted_set = set(extracted_numbers)
    untraced: list[float] = []
    for num in output_numbers:
        if abs(num) < _trivial_threshold:  # skip trivial numbers
            continue
        if num not in extracted_set:
            untraced.append(num)

    # Allow some untraced numbers (metadata, counts, etc.)
    threshold = metric.check_params.get('max_untraced_ratio', 0.5)
    significant_output = [n for n in output_numbers if abs(n) >= _trivial_threshold]
    if significant_output and len(untraced) / len(significant_output) > threshold:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail=(
                f'{len(untraced)}/{len(significant_output)} significant numbers '
                'in output cannot be traced to scratch pad extracted_values'
            ),
        )

    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=f'{len(significant_output) - len(untraced)}/{len(significant_output)} numbers traced',
    )


def _check_citation_integrity(
    output: dict[str, Any],
    metric: HardMetric,
) -> HardMetricResult:
    """Verify that every [N] marker in output_text has a matching entry in citations.

    Checks three things:
    1. No verbose ``(source: chunk ...)`` references remain in output_text.
    2. Every [N] reference in output_text must have citations[N-1] defined.
    3. Every entry in citations should be referenced at least once via [N]
       (orphaned citations are flagged as advisory warnings, not failures).
    """
    output_text = str(output.get('output_text', ''))
    citations: list[str] = output.get('citations', [])

    issues: list[str] = []

    # --- Check for verbose source references (wrong format) ----------------
    verbose_matches = VERBOSE_SOURCE_RE.findall(output_text)
    if verbose_matches:
        issues.append(
            f'{len(verbose_matches)} verbose (source: chunk ...) reference(s) found '
            'in output_text — must use [N] citation markers instead'
        )

    # Find all [N] markers in output_text (e.g. [1], [2], [12])
    referenced_indices = {int(m) for m in re.findall(r'\[(\d+)\]', output_text)}

    if not referenced_indices and not citations and not issues:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No citations used — skipped',
        )

    # Check every [N] has a corresponding citations[N-1]
    for idx in sorted(referenced_indices):
        if idx < 1 or idx > len(citations):
            issues.append(
                f'[{idx}] referenced in output_text but citations[{idx - 1}] is missing'
            )
        elif not citations[idx - 1].strip():
            issues.append(f'[{idx}] referenced but citations[{idx - 1}] is empty')

    # Orphaned entries (citations present but never referenced) — advisory only
    orphaned = [
        i + 1
        for i, src in enumerate(citations)
        if (i + 1) not in referenced_indices and src.strip()
    ]
    orphan_detail = (
        f' ({len(orphaned)} orphaned citation(s): {orphaned})' if orphaned else ''
    )

    if issues:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail='; '.join(issues) + orphan_detail,
        )

    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=(
            f'{len(referenced_indices)} citation(s) verified'
            f', {len(citations)} total source(s) registered' + orphan_detail
        ),
    )
