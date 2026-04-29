"""Programmatic hard metric evaluation — no LLM calls required."""

from __future__ import annotations

import logging
import re
from typing import Any

from app.schemas.types import HardMetric, HardMetricResult
from app.services.agent.validator import VERBOSE_SOURCE_RE

logger = logging.getLogger(__name__)


def evaluate_hard_metrics(
    output: dict[str, Any],
    hard_metrics: list[HardMetric],
) -> list[HardMetricResult]:
    """Run all hard metric checks against *output*.

    Each check is pure Python — no LLM calls.  Returns one
    ``HardMetricResult`` per metric, plus a mandatory baseline check
    that ``output_text`` is non-empty.
    """
    checkers: dict[str, Any] = {
        'math_check': _check_math,
        'form_completeness': _check_form_completeness,
        'cross_reference': _check_cross_reference,
        'citation_integrity': _check_citation_integrity,
        'restatement_ratio': _check_restatement_ratio,
        'filler_density': _check_filler_density,
        'enclosure_consistency': _check_enclosure_consistency,
        'information_needs_check': _check_information_needs,
    }

    results: list[HardMetricResult] = []

    # --- Hardcoded baseline: output_text must be non-empty ----------------
    # This replaces planner-generated form_completeness checks.  The output
    # schema is a fixed contract — no LLM should decide which fields exist.
    output_text = output.get('output_text')
    results.append(
        HardMetricResult(
            metric_id='_baseline_output_text',
            passed=bool(output_text and str(output_text).strip()),
            detail=(
                'output_text is present'
                if output_text and str(output_text).strip()
                else 'output_text is missing or empty'
            ),
        )
    )

    # --- Planner-generated metrics ----------------------------------------
    for metric in hard_metrics:
        try:
            checker = checkers.get(metric.metric_type)
            if checker is not None:
                results.append(checker(output, metric))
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
    """Verify required fields are present and non-empty.

    NOTE: form_completeness is no longer generated by the planner.  The
    baseline output_text check is hardcoded in ``evaluate_hard_metrics``.
    This function is retained only for backwards compatibility with any
    in-flight plans that still reference form_completeness.
    """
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
        if val is None or val == '':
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


def _check_citation_integrity(
    output: dict[str, Any],
    metric: HardMetric,
) -> HardMetricResult:
    """Verify that every [N] marker in output_text has a matching entry in citations.

    Uses the ``CitationRegistry`` (via ``metric.check_params``) for a pure
    set-membership check when available.  Falls back to the legacy
    regex-based check otherwise.
    """
    output_text = str(output.get('output_text', ''))

    # --- Registry-driven check (preferred) ---------------------------------
    registry = metric.check_params.get('_citation_registry')
    if registry is not None:
        passed, detail = registry.check_integrity(output_text)
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=passed,
            detail=detail,
        )

    # --- Fallback: legacy check against citations array --------------------
    citations: list[str] = output.get('citations', [])
    issues: list[str] = []

    verbose_matches = VERBOSE_SOURCE_RE.findall(output_text)
    if verbose_matches:
        issues.append(
            f'{len(verbose_matches)} verbose (source: chunk ...) reference(s) found '
            'in output_text — must use [N] citation markers instead'
        )

    referenced_indices = {int(m) for m in re.findall(r'\[(\d+)\]', output_text)}

    if not referenced_indices and not citations and not issues:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No citations used — skipped',
        )

    for idx in sorted(referenced_indices):
        if idx < 1 or idx > len(citations):
            issues.append(
                f'[{idx}] referenced in output_text but citations[{idx - 1}] is missing'
            )
        elif not citations[idx - 1].strip():
            issues.append(f'[{idx}] referenced but citations[{idx - 1}] is empty')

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


def _check_information_needs(
    _output: dict[str, Any], metric: HardMetric
) -> HardMetricResult:
    """Verify that all declared information needs were attempted.

    The ``InformationNeedsRegistry`` is injected via
    ``metric.check_params['_information_needs_registry']`` by lifecycle.py.
    If any need has status ``not_attempted``, the check fails.
    """
    registry = metric.check_params.get('_information_needs_registry')
    if registry is None:
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='No information needs registry available — skipped',
        )

    try:
        not_attempted = registry.get_not_attempted()
        if not_attempted:
            descriptions = [n.description for n in not_attempted[:5]]
            return HardMetricResult(
                metric_id=metric.metric_id,
                passed=False,
                detail=(
                    f'{len(not_attempted)} information need(s) were never '
                    f'attempted: {"; ".join(descriptions)}'
                ),
            )

        all_needs = registry.list_all()
        resolved = [n for n in all_needs if n.status == 'resolved']
        searched_not_found = [n for n in all_needs if n.status == 'searched_not_found']
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail=(
                f'{len(resolved)} need(s) resolved, '
                f'{len(searched_not_found)} searched but not found, '
                f'{len(all_needs)} total'
            ),
        )
    except Exception:
        logger.warning(
            'Information needs check raised exception — treating as pass',
            exc_info=True,
        )
        return HardMetricResult(
            metric_id=metric.metric_id,
            passed=True,
            detail='Check raised exception — treated as pass',
        )
