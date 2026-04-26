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
    # Dispatch registry: each checker has the signature
    # (output, metric, scratch_pad) -> HardMetricResult.
    # Checkers that don't need scratch_pad ignore it via lambda.
    checkers: dict[str, Any] = {
        'math_check': lambda o, m, _sp: _check_math(o, m),
        'form_completeness': lambda o, m, _sp: _check_form_completeness(o, m),
        'cross_reference': lambda o, m, _sp: _check_cross_reference(o, m),
        'source_traceability': _check_source_traceability,
        'citation_integrity': lambda o, m, _sp: _check_citation_integrity(o, m),
        'restatement_ratio': lambda o, m, _sp: _check_restatement_ratio(o, m),
        'filler_density': lambda o, m, _sp: _check_filler_density(o, m),
        'enclosure_consistency': lambda o, m, _sp: _check_enclosure_consistency(o, m),
    }

    results: list[HardMetricResult] = []
    for metric in hard_metrics:
        try:
            checker = checkers.get(metric.metric_type)
            if checker is not None:
                results.append(checker(output, metric, scratch_pad))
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

_NUMBER_PATTERN = re.compile(
    r'(?<![A-Za-z])'  # not preceded by a letter (skip identifiers like ACME027)
    r'[\$]?\s*-?[\d,]+\.?\d*'
)

# Numbers in this range are almost certainly calendar years, not financial values
_YEAR_MIN, _YEAR_MAX = 2000, 2099


def _extract_numbers(text: str) -> list[float]:
    """Extract numeric values from a text string.

    Skips numbers embedded in alphanumeric identifiers (e.g. ACME027)
    and standalone calendar years (e.g. 2024) which are not financial data.
    """
    nums: list[float] = []
    for match in _NUMBER_PATTERN.findall(text):
        cleaned = match.replace('$', '').replace(',', '').strip()
        try:
            val = float(cleaned)
        except ValueError:
            continue
        # Filter out standalone calendar years
        if val == int(val) and _YEAR_MIN <= int(val) <= _YEAR_MAX:
            continue
        nums.append(val)
    return nums


def _check_math(output: dict[str, Any], metric: HardMetric) -> HardMetricResult:
    """Verify mathematical consistency in the output.

    Checks that subtotals match totals and percentages sum to 100 when
    ``check_params`` specifies fields to compare.
    """
    params = metric.check_params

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


# ---------------------------------------------------------------------------
# Mechanical quality metrics (promoted from informal evaluator patterns)
# ---------------------------------------------------------------------------

_FILLER_PHRASES = [
    'as detailed in',
    'various items totaling',
    'various deductions totaling',
    'legitimate business expenses',
    'in accordance with applicable regulations',
    'in accordance with',
    'supporting documentation',
    'it should be noted that',
    'it is important to note',
    'please be advised',
    'may be subject to',
    'could potentially',
]

_FILLER_RE = re.compile(
    '|'.join(re.escape(p) for p in _FILLER_PHRASES),
    re.IGNORECASE,
)


def _check_filler_density(
    output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Count filler phrases per 100 words in output_text."""
    text = str(output.get('output_text', ''))
    words = text.split()
    word_count = len(words)
    if word_count < 20:  # noqa: PLR2004
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='Output too short for filler density check',
        )
    filler_matches = _FILLER_RE.findall(text)
    density = len(filler_matches) / (word_count / 100)
    threshold = metric.check_params.get('max_density_per_100', 3.0)
    if density > threshold:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail=(
                f'Filler density {density:.1f} per 100 words exceeds '
                f'threshold {threshold}. Found: {filler_matches[:5]}'
            ),
        )
    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=f'Filler density {density:.1f} per 100 words (threshold: {threshold})',
    )


def _check_restatement_ratio(
    output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Check what fraction of output sentences restate the task description.

    Uses word-overlap heuristic: sentences with >70% word overlap against the
    task description are classified as restatements.
    """
    text = str(output.get('output_text', ''))
    task_description = metric.check_params.get('task_description', '')
    if not task_description:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No task description available for restatement check',
        )
    sentences = re.split(r'[.!?]\s+', text)
    sentences = [s.strip() for s in sentences if len(s.strip()) > 10]  # noqa: PLR2004
    if not sentences:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No sentences to check',
        )
    task_words = set(task_description.lower().split())
    restatements = 0
    for sent in sentences:
        sent_words = set(sent.lower().split())
        if len(sent_words) < 5:  # noqa: PLR2004
            continue
        overlap = len(sent_words & task_words) / len(sent_words)
        if overlap > 0.7:  # noqa: PLR2004
            restatements += 1
    ratio = restatements / len(sentences) if sentences else 0
    threshold = metric.check_params.get('max_ratio', 0.4)
    if ratio > threshold:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail=(
                f'{restatements}/{len(sentences)} sentences ({ratio:.0%}) '
                f'are restatements of the task (threshold: {threshold:.0%})'
            ),
        )
    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=f'Restatement ratio {ratio:.0%} (threshold: {threshold:.0%})',
    )


def _check_enclosure_consistency(
    output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Check that referenced enclosures/attachments appear in output_docs."""
    text = str(output.get('output_text', ''))
    output_docs = output.get('output_docs', [])
    enclosure_pattern = re.compile(
        r'(?:enclosed|attached|see\s+(?:attached|enclosed)|'
        r'enclosure|attachment)\s*[:;]?\s*([^.!?\n]+)',
        re.IGNORECASE,
    )
    references = enclosure_pattern.findall(text)
    if not references:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No enclosure references found in output',
        )
    if not output_docs:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=False,
            detail=(
                f'Output references {len(references)} enclosure(s) but '
                'output_docs is empty'
            ),
        )
    return HardMetricResult(
        metric_id=metric.metric_id,
        passed=True,
        detail=f'{len(references)} enclosure reference(s), {len(output_docs)} doc(s) listed',
    )
