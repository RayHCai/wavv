import json
import re
import subprocess
from collections import OrderedDict
from pathlib import Path
from typing import Any

import httpx
import openpyxl
import pikepdf
import structlog
from openpyxl.cell.cell import MergedCell

from app.core.exceptions import CoreAPIError
from app.services.business_logic.document_utils import (
    _get_converter,
    cleanup_temp_file,
    convert_with_docling,
    download_document,
    sanitize_json_nulls,
)
from app.services.core_api_client import CoreAPIClient

logger = structlog.get_logger()

# qpdf exit code 3 means "succeeded with warnings" — output is valid but had repairable issues
QPDF_EXIT_WARNINGS = 3

# Target tokens per table chunk.  Each batch of rows is emitted as a single
# unsplittable table chunk, so it must fit within the embedding window.
# 450 leaves headroom vs the 512-token chunker target.
EXCEL_TABLE_CHUNK_TARGET_TOKENS = 450

# Rough characters-per-token ratio for token estimation without tiktoken.
_CHARS_PER_TOKEN = 4
_NUMERIC_RATIO_THRESHOLD = 0.5
_MIN_NUMERIC_RUN = 2
_MAX_LABEL_CELLS = 2
_VERTICAL_CHUNK_MIN_COLUMNS = 5
_FORMULA_SAMPLE_LIMIT = 30
_PREAMBLE_ROW_LABEL_LIMIT = 20
_PREAMBLE_INLINE_LIMIT = 10


def validate_result(result: dict[str, Any]) -> None:
    """Validate core API response and raise if unsuccessful."""
    if not result.get('success', False):
        raise CoreAPIError(
            message='Core API processing failed',
            response=result,
            status_code=result.get('status_code'),
        )


def validate_pdf(file_path: str) -> tuple[bool, str]:
    """Validate PDF structure using qpdf --check.

    This checks if the PDF is structurally sound and can be parsed.
    Helps identify corrupted PDFs before processing.

    Args:
        file_path: Path to the PDF file to validate

    Returns:
        Tuple of (is_valid, error_message)
        - is_valid: True if PDF passes validation, False otherwise
        - error_message: Empty string if valid, error details if invalid
    """
    logger.info('validating_pdf_structure', file_path=file_path)

    try:
        result = subprocess.run(
            ['qpdf', '--check', file_path],
            capture_output=True,
            text=True,
            timeout=60,
            check=False,  # 1 minute timeout
        )
    except subprocess.TimeoutExpired:
        error_msg = f'PDF validation timed out after 60 seconds for {file_path}'
        logger.warning('pdf_validation_timeout', file_path=file_path)
        return False, error_msg

    except Exception as e:
        error_msg = f'Unexpected error during PDF validation: {e}'
        logger.warning('unexpected_error_during_pdf_validation', file_path=file_path)
        return False, error_msg

    # qpdf exit 3 = succeeded with warnings (structurally repairable, still valid)
    if result.returncode not in (0, QPDF_EXIT_WARNINGS):
        error_msg = f'PDF validation failed: {result.stderr}'
        logger.warning(
            'pdf_validation_failed',
            file_path=file_path,
            returncode=result.returncode,
            stdout=result.stdout,
            stderr=result.stderr,
        )
        return False, error_msg

    if result.returncode == QPDF_EXIT_WARNINGS:
        logger.warning(
            'pdf_validation_warnings', file_path=file_path, stderr=result.stderr
        )

    logger.info('pdf_validation_passed', file_path=file_path, stdout=result.stdout)
    return True, ''


def get_pdf_page_count(file_path: str) -> int:
    """Get the total number of pages in a PDF using qpdf.

    Args:
        file_path: Path to the PDF file

    Returns:
        Total number of pages

    Raises:
        RuntimeError: If page count cannot be determined
    """
    logger.info('getting_pdf_page_count', file_path=file_path)

    try:
        result = subprocess.run(
            ['qpdf', '--show-npages', file_path],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
    except subprocess.TimeoutExpired as e:
        msg = f'Page count timed out after 30 seconds for {file_path}'
        raise RuntimeError(msg) from e

    # qpdf exit 3 = succeeded with warnings
    if result.returncode not in (0, QPDF_EXIT_WARNINGS):
        msg = f'Failed to get page count: {result.stderr}'
        raise RuntimeError(msg)

    if result.returncode == QPDF_EXIT_WARNINGS:
        logger.warning(
            'qpdf_page_count_warnings', file_path=file_path, stderr=result.stderr
        )

    try:
        page_count = int(result.stdout.strip())
    except ValueError as e:
        msg = f'Invalid page count output: {result.stdout}'
        raise RuntimeError(msg) from e

    logger.info('pdf_page_count', file_path=file_path, page_count=page_count)
    return page_count


def split_pdf_batch(
    file_path: str,
    start_page: int,
    end_page: int,
    output_path: str,
    timeout: int = 120,
) -> str:
    """Extract a page range from a PDF using qpdf.

    Args:
        file_path: Path to source PDF
        start_page: First page (1-indexed)
        end_page: Last page (inclusive)
        output_path: Path for output PDF
        timeout: Timeout in seconds for the qpdf process (default 120)

    Returns:
        Path to the output PDF file

    Raises:
        RuntimeError: If split fails
    """
    logger.info(
        'splitting_pdf_batch',
        file_path=file_path,
        start_page=start_page,
        end_page=end_page,
        output_path=output_path,
        timeout=timeout,
    )

    try:
        result = subprocess.run(
            [
                'qpdf',
                file_path,
                '--pages',
                '.',
                f'{start_page}-{end_page}',
                '--',
                output_path,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as e:
        msg = f'PDF split timed out after {timeout} seconds for pages {start_page}-{end_page}'
        raise RuntimeError(msg) from e

    # qpdf exit 3 = succeeded with warnings
    if result.returncode not in (0, QPDF_EXIT_WARNINGS):
        msg = f'PDF split failed: {result.stderr}'
        raise RuntimeError(msg)

    if result.returncode == QPDF_EXIT_WARNINGS:
        logger.warning(
            'qpdf_split_warnings',
            output_path=output_path,
            pages=f'{start_page}-{end_page}',
            stderr=result.stderr,
        )

    logger.info(
        'pdf_batch_split_complete',
        output_path=output_path,
        pages=f'{start_page}-{end_page}',
    )
    return output_path


def split_pdf_all_batches(
    file_path: str,
    batch_ranges: list[tuple[int, int]],
    timeout: int = 120,  # noqa: ARG001 — kept for API compatibility
) -> list[str]:
    """Split a PDF into all batch files using pikepdf.

    Opens the source PDF once and extracts each page range without
    re-reading the file for every batch, which is significantly faster
    than spawning a qpdf subprocess per batch.

    Args:
        file_path: Path to the source PDF
        batch_ranges: List of (start_page, end_page) tuples (1-indexed,
            inclusive) as returned by ``calculate_batch_ranges``
        timeout: Unused — kept for API compatibility with the former
            qpdf-subprocess implementation

    Returns:
        List of output file paths, one per batch (same order as
        ``batch_ranges``)

    Raises:
        RuntimeError: If any split operation fails
    """
    source = Path(file_path)
    output_paths: list[str] = []

    try:
        with pikepdf.open(file_path) as pdf:
            for idx, (start_page, end_page) in enumerate(batch_ranges):
                output_path = str(source.with_stem(f'{source.stem}_chord_batch_{idx}'))

                logger.info(
                    'splitting_pdf_batch',
                    file_path=file_path,
                    start_page=start_page,
                    end_page=end_page,
                    output_path=output_path,
                )

                batch = pikepdf.Pdf.new()
                batch.pages.extend(pdf.pages[start_page - 1 : end_page])
                batch.save(output_path)

                logger.info(
                    'pdf_batch_split_complete',
                    output_path=output_path,
                    pages=f'{start_page}-{end_page}',
                )
                output_paths.append(output_path)

    except Exception as exc:
        for path in output_paths:
            cleanup_temp_file(path, 'batch_split_cleanup_after_error')
        msg = f'PDF split failed: {exc}'
        raise RuntimeError(msg) from exc

    logger.info(
        'all_pdf_batches_split',
        file_path=file_path,
        num_batches=len(output_paths),
    )

    return output_paths


def calculate_batch_ranges(
    total_pages: int,
    batch_size: int,
) -> list[tuple[int, int]]:
    """Calculate page ranges for batch processing.

    Args:
        total_pages: Total number of pages in PDF
        batch_size: Target pages per batch

    Returns:
        List of (start_page, end_page) tuples (1-indexed, inclusive)
    """
    ranges = []
    start = 1

    while start <= total_pages:
        end = min(start + batch_size - 1, total_pages)
        ranges.append((start, end))
        start = end + 1

    return ranges


def adjust_page_numbers(
    docling_output: dict[str, Any],
    page_offset: int,
) -> dict[str, Any]:
    """Adjust page numbers in Docling output by adding an offset.

    This is needed when merging batches - batch 2 pages 1-200 become 201-400.

    Args:
        docling_output: Docling JSON output
        page_offset: Number to add to each page number

    Returns:
        Modified Docling output with adjusted page numbers
    """
    if page_offset == 0:
        return docling_output

    import copy

    output = copy.deepcopy(docling_output)

    # Adjust pages in arrays that have provenance entries (texts, tables, figures, pictures)
    for array_key in ('texts', 'tables', 'figures', 'pictures', 'key_value_items'):
        for item in output.get(array_key, []):
            prov_list = item.get('prov') or []
            for prov in prov_list:
                if 'page' in prov and prov['page'] is not None:
                    prov['page'] += page_offset
                if 'page_no' in prov and prov['page_no'] is not None:
                    prov['page_no'] += page_offset

    # Adjust 'pages' array indices if present
    for page in output.get('pages', []):
        if 'page_no' in page and page['page_no'] is not None:
            page['page_no'] += page_offset

    logger.debug(
        'page_numbers_adjusted',
        page_offset=page_offset,
        texts_count=len(output.get('texts', [])),
        tables_count=len(output.get('tables', [])),
        figures_count=len(output.get('figures', [])),
        pictures_count=len(output.get('pictures', [])),
    )

    return output


def merge_docling_outputs(
    outputs: list[dict[str, Any]],
    batch_ranges: list[tuple[int, int]],
) -> dict[str, Any]:
    """Merge multiple Docling batch outputs into a single document.

    Combines all texts, tables, and pages with adjusted page numbers.

    Args:
        outputs: List of Docling outputs from each batch
        batch_ranges: List of (start_page, end_page) for each batch

    Returns:
        Merged Docling output with correct page numbers
    """
    if len(outputs) == 1:
        return outputs[0]

    logger.info(
        'merging_docling_outputs',
        num_batches=len(outputs),
        batch_ranges=batch_ranges,
    )

    # Arrays in Docling output that contain content with provenance
    mergeable_arrays = (
        'texts',
        'tables',
        'figures',
        'pictures',
        'key_value_items',
        'pages',
    )

    # Use first batch as base
    merged: dict[str, Any] = {
        'name': outputs[0].get('name', 'Untitled'),
        'metadata': outputs[0].get('metadata', {}),
        'main_text': '',
    }
    for key in mergeable_arrays:
        merged[key] = []

    main_text_parts = []

    for idx, (output, (start_page, _end_page)) in enumerate(
        zip(outputs, batch_ranges, strict=False)
    ):
        # Calculate offset: batch 1 starts at page 1, batch 2 at 201, etc.
        page_offset = start_page - 1

        # Adjust page numbers for this batch
        adjusted = adjust_page_numbers(output, page_offset)

        # Merge all content arrays
        for key in mergeable_arrays:
            merged[key].extend(adjusted.get(key, []))

        # Append main_text with separator
        batch_main_text = adjusted.get('main_text', '')
        if batch_main_text:
            main_text_parts.append(batch_main_text)

        logger.debug(
            'batch_merged',
            batch_index=idx,
            page_offset=page_offset,
            texts_added=len(adjusted.get('texts', [])),
            tables_added=len(adjusted.get('tables', [])),
            figures_added=len(adjusted.get('figures', [])),
        )

    merged['main_text'] = '\n\n'.join(main_text_parts)

    logger.info(
        'docling_outputs_merged',
        total_texts=len(merged['texts']),
        total_tables=len(merged['tables']),
        total_figures=len(merged.get('figures', [])),
        total_pictures=len(merged.get('pictures', [])),
        total_pages=len(merged['pages']),
    )

    return merged


def process_pdf_in_batches(
    file_path: str,
    batch_size: int,
) -> dict[str, Any]:
    """Process a large PDF in batches.

    Splits the PDF, processes each batch with Docling, and merges results.

    Args:
        file_path: Path to the PDF file
        batch_size: Number of pages per batch

    Returns:
        Merged Docling output with all content and correct page numbers

    Raises:
        RuntimeError: If any batch fails to process
    """
    total_pages = get_pdf_page_count(file_path)

    logger.info(
        'starting_batch_pdf_processing',
        file_path=file_path,
        total_pages=total_pages,
        batch_size=batch_size,
    )

    batch_ranges = calculate_batch_ranges(total_pages, batch_size)
    split_timeout = max(120, int(total_pages * 0.15))

    logger.info(
        'batch_ranges_calculated',
        num_batches=len(batch_ranges),
        batch_ranges=batch_ranges,
    )

    batch_files: list[str] = []
    batch_outputs: list[dict[str, Any]] = []

    try:
        for batch_idx, (start_page, end_page) in enumerate(batch_ranges):
            logger.info(
                'processing_batch',
                batch_index=batch_idx + 1,
                total_batches=len(batch_ranges),
                start_page=start_page,
                end_page=end_page,
            )

            file_path_obj = Path(file_path)
            batch_path = str(
                file_path_obj.with_stem(f'{file_path_obj.stem}_batch_{batch_idx + 1}')
            )
            batch_files.append(batch_path)

            split_pdf_batch(
                file_path, start_page, end_page, batch_path, timeout=split_timeout
            )

            batch_output = convert_with_docling(batch_path)

            batch_outputs.append(batch_output)

            logger.info(
                'batch_processed',
                batch_index=batch_idx + 1,
                pages_processed=end_page - start_page + 1,
                texts_extracted=len(batch_output.get('texts', [])),
                tables_extracted=len(batch_output.get('tables', [])),
            )

        merged_output = merge_docling_outputs(batch_outputs, batch_ranges)

        logger.info(
            'batch_pdf_processing_complete',
            total_pages=total_pages,
            total_batches=len(batch_ranges),
            total_texts=len(merged_output.get('texts', [])),
            total_tables=len(merged_output.get('tables', [])),
        )

        return merged_output

    finally:
        for batch_file in batch_files:
            cleanup_temp_file(batch_file, 'batch_file')


def process_single_pdf_batch(
    batch_pdf_path: str,
    batch_index: int,
    start_page: int,
    end_page: int,
) -> dict[str, Any]:
    """Process a pre-split PDF batch file with Docling.

    Takes a batch file that was already split from the source PDF by
    ``split_pdf_all_batches`` and processes it with Docling.  The batch
    file is cleaned up automatically after processing.

    Used by the chord-based batch processing tasks for large PDFs.

    Args:
        batch_pdf_path: Path to the pre-split batch PDF file
        batch_index: Batch index for logging
        start_page: First page of this batch in the original PDF (for logging)
        end_page: Last page of this batch in the original PDF (for logging)

    Returns:
        Sanitized Docling output dictionary

    Raises:
        RuntimeError: If Docling processing fails
    """
    logger.info(
        'processing_single_pdf_batch',
        batch_pdf_path=batch_pdf_path,
        batch_index=batch_index,
        start_page=start_page,
        end_page=end_page,
    )

    batch_output = convert_with_docling(batch_pdf_path)

    logger.info(
        'single_pdf_batch_processed',
        batch_index=batch_index,
        start_page=start_page,
        end_page=end_page,
        pages_processed=end_page - start_page + 1,
        texts_extracted=len(batch_output.get('texts', [])),
        tables_extracted=len(batch_output.get('tables', [])),
    )

    return batch_output


def repair_pdf(file_path: str, timeout: int = 120) -> str:
    """Repair PDF to fix null metadata and structure issues using qpdf.

    Uses qpdf to normalize the PDF structure, which fixes issues like:
    - Null values in PDF objects (forms, annotations, fonts, etc.)
    - Corrupted or malformed PDF structures
    - Missing or invalid object references

    This is more comprehensive than just fixing metadata and addresses
    the root cause of "type must be string, but is null" errors.

    Args:
        file_path: Path to the PDF file to repair
        timeout: Timeout in seconds for the qpdf process (default 120)

    Returns:
        Path to the repaired PDF file

    Raises:
        RuntimeError: If PDF repair fails
    """
    logger.info('repairing_pdf_with_qpdf', file_path=file_path, timeout=timeout)

    file_path_obj = Path(file_path)
    repaired_path = str(file_path_obj.with_stem(f'{file_path_obj.stem}_repaired'))

    try:
        # Use qpdf to normalize the PDF structure
        # Re-writing the PDF fixes null values, broken xrefs, etc.
        result = subprocess.run(
            [
                'qpdf',
                file_path,
                repaired_path,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as e:
        logger.exception('qpdf_repair_timeout', file_path=file_path, timeout=timeout)
        msg = f'qpdf repair timed out after {timeout} seconds for {file_path}'
        raise RuntimeError(msg) from e

    except Exception as e:
        logger.exception('unexpected_error_during_pdf_repair', file_path=file_path)
        msg = f'PDF repair failed: {e}'
        raise RuntimeError(msg) from e

    # qpdf exit 3 = succeeded with warnings (e.g. object count mismatch, broken xrefs)
    if result.returncode not in (0, QPDF_EXIT_WARNINGS):
        logger.error(
            'qpdf_repair_failed',
            file_path=file_path,
            returncode=result.returncode,
            stdout=result.stdout,
            stderr=result.stderr,
        )
        msg = f'qpdf repair failed: {result.stderr}'
        raise RuntimeError(msg)

    if result.returncode == QPDF_EXIT_WARNINGS:
        logger.warning(
            'qpdf_repair_warnings', repaired_path=repaired_path, stderr=result.stderr
        )

    logger.info(
        'qpdf_repair_complete', repaired_path=repaired_path, stdout=result.stdout
    )

    # Verify the output file was created
    if not Path(repaired_path).exists():
        msg = f'Repair succeeded but output file not found: {repaired_path}'
        raise RuntimeError(msg)

    logger.info('pdf_repaired_successfully', repaired_path=repaired_path)
    return repaired_path


def repair_pdf_with_ghostscript(file_path: str) -> str:
    """Re-render a PDF through Ghostscript to fix semantic corruption qpdf cannot repair.

    qpdf fixes structural issues (xref tables, object numbering) but preserves content
    objects verbatim — including null values in font dictionaries that cause
    docling-parse to throw [json.exception.type_error.302].  Ghostscript re-interprets
    the entire document and re-encodes it, substituting broken font references so the
    output is a clean, standards-compliant PDF.

    Should only be called after a qpdf repair has already been attempted and failed
    with the same json.exception.type_error.

    Timeout scales with file size: 60s base + 10s per MB, capped at 600s.

    Args:
        file_path: Path to the (already qpdf-repaired) PDF file

    Returns:
        Path to the Ghostscript-rendered PDF file

    Raises:
        RuntimeError: If Ghostscript rendering fails
    """
    file_size_mb = Path(file_path).stat().st_size / (1024 * 1024)
    timeout = min(60 + int(file_size_mb * 10), 600)
    logger.info(
        'repairing_pdf_with_ghostscript',
        file_path=file_path,
        file_size_mb=round(file_size_mb, 2),
        timeout=timeout,
    )

    file_path_obj = Path(file_path)
    gs_path = str(file_path_obj.with_stem(f'{file_path_obj.stem}_gs'))

    try:
        result = subprocess.run(
            [
                'gs',
                '-dBATCH',
                '-dNOPAUSE',
                '-dQUIET',
                '-sDEVICE=pdfwrite',
                '-dCompatibilityLevel=1.7',
                f'-sOutputFile={gs_path}',
                file_path,
            ],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired as e:
        logger.exception(
            'ghostscript_repair_timeout', file_path=file_path, timeout=timeout
        )
        msg = f'Ghostscript repair timed out after {timeout} seconds for {file_path}'
        raise RuntimeError(msg) from e
    except Exception as e:
        logger.exception(
            'unexpected_error_during_ghostscript_repair', file_path=file_path
        )
        msg = f'Ghostscript repair failed: {e}'
        raise RuntimeError(msg) from e

    if result.returncode != 0:
        logger.error(
            'ghostscript_repair_failed',
            file_path=file_path,
            returncode=result.returncode,
            stdout=result.stdout,
            stderr=result.stderr,
        )
        msg = f'Ghostscript repair failed (exit {result.returncode}): {result.stderr}'
        raise RuntimeError(msg)

    if not Path(gs_path).exists():
        msg = f'Ghostscript succeeded but output file not found: {gs_path}'
        raise RuntimeError(msg)

    logger.info('ghostscript_repair_complete', gs_path=gs_path)
    return gs_path


def convert_xls_to_xlsx(xls_path: str) -> str:
    """Convert legacy .xls file to modern .xlsx format using LibreOffice.

    Uses LibreOffice in headless mode to convert .xls to .xlsx format.
    This is more robust than xlrd for large and complex Excel files.

    Args:
        xls_path: Path to the .xls file

    Returns:
        Path to the converted .xlsx file

    Raises:
        RuntimeError: If LibreOffice conversion fails
    """
    logger.info('converting_xls_to_xlsx', xls_path=xls_path)

    xls_path_obj = Path(xls_path)
    output_dir = xls_path_obj.parent
    xlsx_path = str(xls_path_obj.with_suffix('.xlsx'))

    try:
        # Use LibreOffice in headless mode to convert the file
        # --headless: Run without GUI
        # --convert-to xlsx: Convert to .xlsx format
        # --outdir: Specify output directory
        result = subprocess.run(
            [
                'soffice',
                '--headless',
                '--convert-to',
                'xlsx',
                '--outdir',
                str(output_dir),
                xls_path,
            ],
            capture_output=True,
            text=True,
            timeout=300,  # 5 minute timeout for large files
            check=True,
        )

        logger.info(
            'libreoffice_conversion_complete',
            xlsx_path=xlsx_path,
            stdout=result.stdout,
        )

    except subprocess.TimeoutExpired as e:
        logger.exception(
            'libreoffice_conversion_timeout', xls_path=xls_path, timeout=300
        )
        msg = f'LibreOffice conversion timed out after 300 seconds for {xls_path}'
        raise RuntimeError(msg) from e

    except subprocess.CalledProcessError as e:
        logger.exception(
            'libreoffice_conversion_failed',
            xls_path=xls_path,
            returncode=e.returncode,
            stdout=e.stdout,
            stderr=e.stderr,
        )
        msg = f'LibreOffice conversion failed: {e.stderr}'
        raise RuntimeError(msg) from e

    except Exception:
        logger.exception('unexpected_error_during_conversion', xls_path=xls_path)
        raise

    # Verify the output file was created
    if not Path(xlsx_path).exists():
        msg = f'Conversion succeeded but output file not found: {xlsx_path}'
        raise RuntimeError(msg)

    return xlsx_path


def _excel_row_to_strings(
    row: tuple,
    col_count: int,
) -> list[str]:
    """Convert an openpyxl row tuple to a list of sanitized string values.

    Args:
        row: Tuple of openpyxl Cell objects from a worksheet row.
        col_count: Expected number of columns (from the header row).

    Returns:
        List of string values, one per column, padded or truncated to col_count.
    """
    values: list[str] = []
    for cell in row[:col_count]:
        if isinstance(cell, MergedCell) or cell.value is None:
            values.append('')
        else:
            val = str(cell.value).replace('|', '\\|').replace('\n', ' ')
            values.append(val.strip())

    # Pad if row is shorter than header
    while len(values) < col_count:
        values.append('')

    return values


def _sheet_rows_to_markdown(
    header_strings: list[str],
    data_rows: list[list[str]],
) -> str:
    """Convert header and data rows into a markdown table string.

    Args:
        header_strings: List of column header strings.
        data_rows: List of rows, where each row is a list of string cell values.

    Returns:
        Markdown-formatted table string.
    """
    if not data_rows:
        return ''

    col_count = len(header_strings)
    lines: list[str] = []

    # Header row
    lines.append('| ' + ' | '.join(header_strings) + ' |')
    # Separator row
    lines.append('| ' + ' | '.join(['---'] * col_count) + ' |')
    # Data rows
    for row_vals in data_rows:
        lines.append('| ' + ' | '.join(row_vals) + ' |')

    return '\n'.join(lines)


def _estimate_table_batch_size(
    header_strings: list[str],
    target_tokens: int = EXCEL_TABLE_CHUNK_TARGET_TOKENS,
) -> int:
    """Estimate how many data rows fit in a single table chunk.

    Uses a character-based approximation (~4 chars/token) to keep each
    batch within the target token budget.  The budget accounts for the
    header row and separator that are repeated in every batch.

    Args:
        header_strings: Column header strings (used to gauge row width).
        target_tokens: Target token count per chunk.

    Returns:
        Maximum number of data rows per batch (at least 3).
    """
    header_line = '| ' + ' | '.join(header_strings) + ' |'
    # Header + separator ~ 2x header line length
    overhead_chars = len(header_line) * 2
    row_chars = max(len(header_line), 1)
    available_chars = (target_tokens * _CHARS_PER_TOKEN) - overhead_chars
    return max(3, available_chars // row_chars)


def _split_columns_into_groups(
    header_strings: list[str],
    label_col_count: int,
    data_end: int,
    target_tokens: int = EXCEL_TABLE_CHUNK_TARGET_TOKENS,
) -> list[tuple[int, int]]:
    """Split data columns into groups that fit within the token budget.

    Each group includes all label columns plus a subset of data columns.
    Returns list of (group_start, group_end) tuples representing data
    column ranges (exclusive end).  Label columns are always included
    implicitly by the caller.

    If all data columns fit in a single group, returns one group
    covering the full range.
    """
    label_width = sum(len(h) + 3 for h in header_strings[:label_col_count])

    # Budget: target_tokens * chars_per_token.  A chunk contains header +
    # separator + >=3 data rows (approx 5x row width).  Solve for per-row
    # budget after subtracting label-column overhead.
    budget_chars = target_tokens * _CHARS_PER_TOKEN
    row_budget = max((budget_chars // 5) - label_width - 10, 20)

    groups: list[tuple[int, int]] = []
    group_start = label_col_count
    current_width = 0

    for col in range(label_col_count, data_end):
        col_width = len(header_strings[col]) + 3  # " | " delimiter
        if current_width + col_width > row_budget and current_width > 0:
            groups.append((group_start, col))
            group_start = col
            current_width = 0
        current_width += col_width

    if group_start < data_end:
        groups.append((group_start, data_end))

    if not groups:
        groups = [(label_col_count, data_end)]

    return groups


def _is_zero_or_empty(val: str) -> bool:
    """Check if a cell value is zero or empty."""
    stripped = val.strip()
    if not stripped:
        return True
    try:
        return float(stripped.replace(',', '').replace('$', '')) == 0
    except ValueError:
        return False


def _is_numeric(val: str) -> bool:
    """Check if a string value looks like a number (currency, percentage, etc.)."""
    stripped = val.strip().rstrip('%')
    if not stripped:
        return False
    try:
        float(
            stripped.replace(',', '')
            .replace('$', '')
            .replace('(', '-')
            .replace(')', '')
        )
    except ValueError:
        return False
    else:
        return True


_MIN_HEADER_TEXT_CELLS = 5


def _detect_header_row(
    all_row_strings: list[list[str]],
) -> int | None:
    """Find the dominant header row in a sheet.

    Scans the first 10 rows and returns the index of the one with the
    most non-empty, non-numeric text cells (e.g. state abbreviations,
    entity names).  Returns ``None`` if no row has at least
    ``_MIN_HEADER_TEXT_CELLS`` such cells.
    """
    best_idx: int | None = None
    best_count = 0

    for i, row in enumerate(all_row_strings[:10]):
        text_count = sum(1 for v in row if v.strip() and not _is_numeric(v))
        if text_count > best_count:
            best_count = text_count
            best_idx = i

    return best_idx if best_count >= _MIN_HEADER_TEXT_CELLS else None


def _detect_sheet_level_layout(
    all_row_strings: list[list[str]],
) -> tuple[int, int] | None:
    """Detect column layout once from the sheet's dominant header row.

    Uses the header row (the one with the most text cells in the first
    10 rows) and samples data rows after it to determine the label/data
    boundary.  This layout is then inherited by all segments.

    Returns:
        Tuple of ``(label_col_count, data_end)`` or ``None`` if no
        dominant header was found.
    """
    header_idx = _detect_header_row(all_row_strings)
    if header_idx is None:
        return None

    header_strings = all_row_strings[header_idx]

    # Collect up to 30 non-blank data rows after the header
    data_rows: list[list[str]] = []
    for row in all_row_strings[header_idx + 1 :]:
        if any(v.strip() for v in row):
            data_rows.append(row)
            if len(data_rows) >= 30:  # noqa: PLR2004
                break

    if not data_rows:
        return None

    label_col_count, data_end = _detect_column_layout(header_strings, data_rows)
    # Only return sheet-level layout if it detected a row-based structure
    if label_col_count < data_end:
        return label_col_count, data_end
    return None


_US_STATE_ABBRS = {
    'AL',
    'AK',
    'AZ',
    'AR',
    'CA',
    'CO',
    'CT',
    'DE',
    'FL',
    'GA',
    'HI',
    'ID',
    'IL',
    'IN',
    'IA',
    'KS',
    'KY',
    'LA',
    'ME',
    'MD',
    'MA',
    'MI',
    'MN',
    'MS',
    'MO',
    'MT',
    'NE',
    'NV',
    'NH',
    'NJ',
    'NM',
    'NY',
    'NC',
    'ND',
    'OH',
    'OK',
    'OR',
    'PA',
    'RI',
    'SC',
    'SD',
    'TN',
    'TX',
    'UT',
    'VT',
    'VA',
    'WA',
    'WV',
    'WI',
    'WY',
    'DC',
    'PR',
    'VI',
    'GU',
    'AS',
    'MP',
}

_US_STATE_NAMES = {
    'AL': 'Alabama',
    'AK': 'Alaska',
    'AZ': 'Arizona',
    'AR': 'Arkansas',
    'CA': 'California',
    'CO': 'Colorado',
    'CT': 'Connecticut',
    'DE': 'Delaware',
    'FL': 'Florida',
    'GA': 'Georgia',
    'HI': 'Hawaii',
    'ID': 'Idaho',
    'IL': 'Illinois',
    'IN': 'Indiana',
    'IA': 'Iowa',
    'KS': 'Kansas',
    'KY': 'Kentucky',
    'LA': 'Louisiana',
    'ME': 'Maine',
    'MD': 'Maryland',
    'MA': 'Massachusetts',
    'MI': 'Michigan',
    'MN': 'Minnesota',
    'MS': 'Mississippi',
    'MO': 'Missouri',
    'MT': 'Montana',
    'NE': 'Nebraska',
    'NV': 'Nevada',
    'NH': 'New Hampshire',
    'NJ': 'New Jersey',
    'NM': 'New Mexico',
    'NY': 'New York',
    'NC': 'North Carolina',
    'ND': 'North Dakota',
    'OH': 'Ohio',
    'OK': 'Oklahoma',
    'OR': 'Oregon',
    'PA': 'Pennsylvania',
    'RI': 'Rhode Island',
    'SC': 'South Carolina',
    'SD': 'South Dakota',
    'TN': 'Tennessee',
    'TX': 'Texas',
    'UT': 'Utah',
    'VT': 'Vermont',
    'VA': 'Virginia',
    'WA': 'Washington',
    'WV': 'West Virginia',
    'WI': 'Wisconsin',
    'WY': 'Wyoming',
    'DC': 'District of Columbia',
    'PR': 'Puerto Rico',
}

_MIN_IDENTITY_COLUMNS = 3


def _build_column_identity_map(  # noqa: PLR0912
    all_row_strings: list[list[str]],
    label_col_count: int,
    data_end: int,
) -> dict[int, dict[str, str]]:
    """Build a column identity map from sheet header rows.

    Scans the first 10 rows for state abbreviation rows, full state name
    rows, and filer/binder identifier rows.  Produces a mapping from
    column index to entity identity dict.

    Returns:
        Mapping of ``{col_idx: {'abbr': 'AZ', 'name': 'Arizona', ...}}``.
        Empty dict if fewer than ``_MIN_IDENTITY_COLUMNS`` columns
        could be identified.
    """
    identity: dict[int, dict[str, str]] = {}

    # Find the state abbreviation row
    abbr_row_idx: int | None = None
    for i, row in enumerate(all_row_strings[:10]):
        abbr_count = 0
        total_in_range = 0
        for col in range(label_col_count, min(data_end, len(row))):
            val = row[col].strip().upper()
            if val:
                total_in_range += 1
                if val in _US_STATE_ABBRS:
                    abbr_count += 1
        if (
            total_in_range > 0
            and abbr_count / total_in_range > _NUMERIC_RATIO_THRESHOLD
        ):
            abbr_row_idx = i
            break

    if abbr_row_idx is None:
        return {}

    # Populate identity from the abbreviation row
    abbr_row = all_row_strings[abbr_row_idx]
    for col in range(label_col_count, min(data_end, len(abbr_row))):
        abbr = abbr_row[col].strip().upper()
        if abbr in _US_STATE_ABBRS:
            identity[col] = {
                'abbr': abbr,
                'name': _US_STATE_NAMES.get(abbr, abbr),
            }

    if len(identity) < _MIN_IDENTITY_COLUMNS:
        return {}

    # Scan other header rows for filer/binder identifiers
    for i, row in enumerate(all_row_strings[:10]):
        if i == abbr_row_idx:
            continue
        # Check if this row has identifier-like values (alphanumeric codes)
        first_label = ''
        for lc in range(min(label_col_count, len(row))):
            val = row[lc].strip()
            if val:
                first_label = val.lower()
                break

        for col in range(label_col_count, min(data_end, len(row))):
            val = row[col].strip()
            if col in identity and val and not _is_numeric(val):
                if 'filer' in first_label or 'designated' in first_label:
                    identity[col]['filer'] = val
                elif 'binder' in first_label:
                    identity[col]['binder'] = val

    return identity


def _enrich_headers_with_state_names(
    header_strings: list[str],
    label_col_count: int,
    data_end: int,
    column_identity: dict[int, dict[str, str]] | None,
) -> list[str]:
    """Replace abbreviated state headers with 'FullName (Abbr)' form.

    Only modifies data columns (not label columns).  Uses column_identity
    when available, otherwise falls back to ``_US_STATE_NAMES``.
    """
    enriched = list(header_strings)
    for col in range(label_col_count, min(data_end, len(enriched))):
        raw = enriched[col].strip()
        upper = raw.upper()

        if column_identity and col in column_identity:
            name = column_identity[col].get('name', '')
            abbr = column_identity[col].get('abbr', '')
            if name and abbr:
                enriched[col] = f'{name} ({abbr})'
            elif name:
                enriched[col] = name
        elif upper in _US_STATE_ABBRS:
            name = _US_STATE_NAMES.get(upper, upper)
            enriched[col] = f'{name} ({upper})'

    return enriched


def _detect_column_layout(
    header_strings: list[str],
    data_rows: list[list[str]],
) -> tuple[int, int]:
    """Detect label column count and data column end boundary.

    Finds the first column with >50% numeric values to determine the
    label/data boundary, then extends data_end to the last column with
    any non-empty header or data.  This avoids truncating sparsely
    populated rightmost columns (e.g. states with few entries).

    Returns:
        Tuple of (label_column_count, data_end_column).
    """
    num_cols = len(header_strings)
    if num_cols == 0:
        return 1, 1

    ratios: list[float] = []
    sample = data_rows[:30]

    for col in range(num_cols):
        numeric, total = 0, 0
        for row in sample:
            if col < len(row) and row[col].strip():
                total += 1
                try:
                    float(
                        row[col]
                        .strip()
                        .replace(',', '')
                        .replace('$', '')
                        .replace('%', '')
                    )
                    numeric += 1
                except ValueError:
                    pass
        ratios.append(numeric / total if total > 0 else 0.0)

    # Find the FIRST column that is predominantly numeric — everything
    # before it is label columns.
    first_data_col: int | None = None
    for i, r in enumerate(ratios):
        if r > _NUMERIC_RATIO_THRESHOLD:
            first_data_col = i
            break

    if first_data_col is None:
        # No numeric columns found → column-based (all-text) layout
        return num_cols, num_cols

    # Ensure at least one label column
    first_data_col = max(first_data_col, 1)

    # Extend data_end to the last column with a non-empty header or any
    # data in the sample rows — never truncate sparse rightmost columns.
    last_relevant_col = first_data_col
    for col in range(first_data_col, num_cols):
        has_header = header_strings[col].strip() != ''
        has_any_value = any(col < len(row) and row[col].strip() for row in sample)
        if has_header or has_any_value:
            last_relevant_col = col

    data_end = last_relevant_col + 1  # exclusive upper bound

    # Verify at least _MIN_NUMERIC_RUN numeric columns exist in the range
    numeric_in_range = sum(
        1 for r in ratios[first_data_col:data_end] if r > _NUMERIC_RATIO_THRESHOLD
    )
    if numeric_in_range < _MIN_NUMERIC_RUN:
        return num_cols, num_cols  # Fall back to column-based

    return first_data_col, data_end


def _extract_sheet_structure(
    header_strings: list[str],
    data_rows: list[list[str]],
    label_col_count: int,
    data_end: int,
) -> list[dict[str, Any]]:
    """Extract structured sections from sheet data with zero-row collapsing.

    Detects section header rows (label-only, no data values), repeated
    header rows, and collapses rows where all data columns are zero into
    a compact label list.

    Returns:
        List of section dicts with keys: header, non_zero_rows, zero_labels.
    """
    sections: list[dict[str, Any]] = []
    current_header: str | None = None
    current_non_zero: list[list[str]] = []
    current_zero_labels: list[str] = []

    header_data_slice = [
        h.strip().lower() for h in header_strings[label_col_count:data_end]
    ]

    def flush() -> None:
        nonlocal current_non_zero, current_zero_labels
        if current_non_zero or current_zero_labels:
            sections.append(
                {
                    'header': current_header,
                    'non_zero_rows': current_non_zero,
                    'zero_labels': current_zero_labels,
                }
            )
            current_non_zero = []
            current_zero_labels = []

    def build_label(row: list[str]) -> str:
        parts = []
        for i in range(min(label_col_count, len(row))):
            val = row[i].strip()
            # Skip values that just echo the column header
            if val and val.lower() != header_strings[i].strip().lower():
                parts.append(val)
        return ' - '.join(parts)

    for row in data_rows:
        label = build_label(row)
        data_values = row[label_col_count:data_end]
        # Check ALL columns beyond labels, not just the detected data range,
        # so sparse rows with data outside the range are not misclassified.
        all_values_beyond_labels = row[label_col_count:]
        has_any_data = any(v.strip() for v in all_values_beyond_labels)

        # Row with label but no data values → section header
        if label and not has_any_data:
            flush()
            current_header = label
            continue

        # Repeated header row → section break
        if has_any_data and header_data_slice:
            is_repeated = all(
                dv.strip().lower() == hv
                for dv, hv in zip(data_values, header_data_slice, strict=False)
                if hv
            )
            if is_repeated:
                flush()
                current_header = label
                continue

        # All columns beyond labels are zero/empty → track for summary,
        # but KEEP the row in the table so data is always emitted.
        if (
            has_any_data
            and label
            and all(_is_zero_or_empty(v) for v in all_values_beyond_labels)
        ):
            current_zero_labels.append(label)
            # Fall through to append — table must contain the row.

        # Data row (including zero-value rows)
        current_non_zero.append(row)

    flush()
    return sections


def _render_sheet_to_text_items(
    sheet_name: str,
    header_strings: list[str],
    sections: list[dict[str, Any]],
    page_number: int,
    label_col_count: int,
    data_end: int,
    column_identity: dict[int, dict[str, str]] | None = None,
) -> tuple[list[dict[str, Any]], list[str]]:
    """Render structured sheet sections to Docling-compatible text items.

    Each section gets a section_header.  Non-zero rows are rendered as
    batched markdown tables split by column groups when the table is
    wider than the token budget.  Zero-collapsed labels include column
    context for positional clarity.

    Returns:
        Tuple of (text_items, main_text_parts).
    """
    texts: list[dict[str, Any]] = []
    main_text_parts: list[str] = []
    first_section = True

    # Determine column groups for wide tables
    col_groups = _split_columns_into_groups(header_strings, label_col_count, data_end)
    is_multi_group = len(col_groups) > 1

    # Enrich headers with full state names for horizontal table chunks
    enriched_headers = _enrich_headers_with_state_names(
        header_strings, label_col_count, data_end, column_identity
    )

    # Column header names for zero-summary context
    data_col_names = [
        h.strip() for h in header_strings[label_col_count:data_end] if h.strip()
    ]

    for section in sections:
        # Build section title
        if section['header']:
            title = f'Sheet: {sheet_name} - {section["header"]}'
        elif first_section:
            title = f'Sheet: {sheet_name}'
        else:
            title = f'Sheet: {sheet_name} (continued)'
        first_section = False

        texts.append(
            {
                'type': 'section_header',
                'text': title,
                'prov': [{'page': page_number}],
            }
        )
        main_text_parts.append(f'## {title}')

        # Emit non-zero rows as batched table chunks per column group
        if section['non_zero_rows']:
            rows = section['non_zero_rows']

            for _group_idx, (g_start, g_end) in enumerate(col_groups):
                # Build headers for this group: label cols + data cols in group
                group_headers = (
                    enriched_headers[:label_col_count] + enriched_headers[g_start:g_end]
                )
                # Extract matching columns from each row
                group_rows = [
                    row[:label_col_count] + row[g_start:g_end] for row in rows
                ]

                if is_multi_group:
                    col_range_label = (
                        f'{header_strings[g_start].strip()}'
                        f' to {header_strings[g_end - 1].strip()}'
                    )
                    sub_title = f'{title} [Columns: {col_range_label}]'
                    texts.append(
                        {
                            'type': 'section_header',
                            'text': sub_title,
                            'prov': [{'page': page_number}],
                        }
                    )
                    main_text_parts.append(f'### {sub_title}')

                batch_size = _estimate_table_batch_size(group_headers)
                for batch_start in range(0, len(group_rows), batch_size):
                    batch_end = min(batch_start + batch_size, len(group_rows))
                    batch = group_rows[batch_start:batch_end]
                    md = _sheet_rows_to_markdown(group_headers, batch)
                    if md:
                        texts.append(
                            {
                                'type': 'table',
                                'text': md,
                                'prov': [{'page': page_number}],
                            }
                        )
                        main_text_parts.append(md)

        # Emit zero-collapsed summary with column context
        if section['zero_labels']:
            labels_str = '; '.join(section['zero_labels'])
            if data_col_names:
                col_list = ', '.join(data_col_names)
                summary = (
                    f'The following items have zero/empty values across all '
                    f'columns ({col_list}): {labels_str}.'
                )
            else:
                summary = f'Items with zero values: {labels_str}.'
            texts.append(
                {
                    'type': 'text',
                    'text': summary,
                    'prov': [{'page': page_number}],
                }
            )
            main_text_parts.append(summary)

    return texts, main_text_parts


def _resolve_entity_name(
    col_idx: int,
    header_strings: list[str],
    all_data_rows: list[list[str]],
) -> str:
    """Find the entity identity for a column.

    Walks the header row and then data rows until it finds the first
    non-numeric, non-empty value.  Returns empty string if none found.
    """
    if col_idx < len(header_strings):
        val = header_strings[col_idx].strip()
        if val and not _is_numeric(val):
            return val

    for row in all_data_rows:
        if col_idx < len(row):
            val = row[col_idx].strip()
            if val and not _is_numeric(val):
                return val

    return ''


def _build_vertical_chunk(
    col_idx: int,
    entity_name: str,
    context: str,
    all_data_rows: list[list[str]],
    label_col_count: int,
    page_number: int,
    identity: dict[str, str] | None = None,
) -> dict[str, Any] | None:
    """Build a single vertical chunk for one entity column.

    Returns the chunk dict, or ``None`` if the column has no content.
    """
    lines: list[str] = [f'Entity: {entity_name} — {context}']
    if identity:
        if identity.get('filer'):
            lines.append(f'  Designated Filer: {identity["filer"]}')
        if identity.get('binder'):
            lines.append(f'  Binder: {identity["binder"]}')
    has_content = False
    last_label = ''

    for row in all_data_rows:
        label_parts = [
            row[lc].strip()
            for lc in range(min(label_col_count, len(row)))
            if row[lc].strip()
        ]
        label = ' - '.join(label_parts)
        value = row[col_idx].strip() if col_idx < len(row) else ''

        if label:
            last_label = label

        if label and value:
            lines.append(f'  {label}: {value}')
            has_content = True
        elif not label and value and last_label:
            lines.append(f'  {last_label} (continued): {value}')
            has_content = True
        elif label:
            lines.append(f'  {label}: (empty)')

    if not has_content:
        return None

    return {
        'type': 'text',
        'text': '\n'.join(lines),
        'prov': [{'page': page_number}],
    }


def _generate_vertical_chunks(
    header_strings: list[str],
    all_data_rows: list[list[str]],
    label_col_count: int,
    data_end: int,
    sheet_name: str,
    page_number: int,
    section_header: str | None,
    column_identity: dict[int, dict[str, str]] | None = None,
) -> list[dict[str, Any]]:
    """Generate vertical (per-entity/column) text chunks.

    For each data column (e.g. a state jurisdiction), emits a text item
    listing all row labels and their values for that column.  This
    enables entity-specific retrieval such as "What is Vermont's tax
    liability?".

    When ``column_identity`` is provided, entity names are resolved from
    the sheet-level identity map rather than per-segment heuristics.

    Only generated when there are at least _VERTICAL_CHUNK_MIN_COLUMNS
    data columns.  Emitted as ``type: 'text'`` so the downstream
    embedder can split by token boundaries if needed.
    """
    num_data_cols = data_end - label_col_count
    if num_data_cols < _VERTICAL_CHUNK_MIN_COLUMNS:
        return []

    vertical_items: list[dict[str, Any]] = []
    context = section_header or sheet_name

    # Emit a section header so vertical chunks are grouped in the embedder
    vertical_items.append(
        {
            'type': 'section_header',
            'text': f'Per-entity data — {context}',
            'prov': [{'page': page_number}],
        }
    )

    any_chunks = False
    for col_idx in range(label_col_count, data_end):
        # Resolve entity name: prefer column identity map, fall back to heuristic
        ident_info: dict[str, str] | None = None
        if column_identity and col_idx in column_identity:
            ident_info = column_identity[col_idx]
            entity_name = ident_info.get('name') or ident_info.get('abbr', '')
        else:
            entity_name = _resolve_entity_name(col_idx, header_strings, all_data_rows)
        if not entity_name:
            continue

        chunk = _build_vertical_chunk(
            col_idx,
            entity_name,
            context,
            all_data_rows,
            label_col_count,
            page_number,
            identity=ident_info,
        )
        if chunk:
            any_chunks = True
            vertical_items.append(chunk)

    if not any_chunks:
        return []

    return vertical_items


def _generate_sheet_preamble(
    sheet_name: str,
    header_strings: list[str],
    data_rows: list[list[str]],
    label_col_count: int,
    data_end: int,
    page_number: int,
) -> dict[str, Any]:
    """Generate a metadata preamble text item summarising a sheet.

    Includes sheet name, row count, column headers, and a sample of
    row labels to give the retriever broad context about the sheet's
    content.
    """
    label_headers = [h.strip() for h in header_strings[:label_col_count] if h.strip()]
    data_headers = [
        h.strip() for h in header_strings[label_col_count:data_end] if h.strip()
    ]

    # Collect unique first-column row labels
    row_labels: list[str] = []
    seen: set[str] = set()
    for row in data_rows:
        if row and row[0].strip() and row[0].strip() not in seen:
            row_labels.append(row[0].strip())
            seen.add(row[0].strip())
            if len(row_labels) >= _PREAMBLE_ROW_LABEL_LIMIT:
                break

    parts: list[str] = [f'Sheet: {sheet_name}']
    parts.append(f'Data rows: {len(data_rows)}')

    if label_headers:
        parts.append(f'Label columns: {", ".join(label_headers)}')
    if data_headers:
        if len(data_headers) <= _PREAMBLE_INLINE_LIMIT:
            parts.append(f'Data columns: {", ".join(data_headers)}')
        else:
            shown = ', '.join(data_headers[:5])
            tail = ', '.join(data_headers[-3:])
            parts.append(
                f'Data columns ({len(data_headers)} total): {shown}, ... {tail}'
            )
    if row_labels:
        if len(row_labels) <= _PREAMBLE_INLINE_LIMIT:
            parts.append(f'Row items include: {", ".join(row_labels)}')
        else:
            parts.append(
                f'Row items include: {", ".join(row_labels[:_PREAMBLE_INLINE_LIMIT])}, '
                f'and {len(row_labels) - _PREAMBLE_INLINE_LIMIT} more'
            )

    return {
        'type': 'text',
        'text': '\n'.join(parts),
        'prov': [{'page': page_number}],
    }


def _audit_cell_coverage(
    all_row_strings: list[list[str]],
    all_texts: list[dict[str, Any]],
    sheet_name: str,
    page_number: int,
) -> dict[str, Any]:
    """Verify that every non-empty cell value appears in at least one output chunk.

    Performs a substring check of each cell value against the concatenated
    output text for this sheet.  Logs coverage statistics and warns when
    coverage drops below 90%.

    Returns:
        Dict with keys: total, covered, missing_count, coverage_pct.
    """
    # Collect expected cell values (skip zeros, whitespace, single-char punctuation)
    expected: set[str] = set()
    for row in all_row_strings:
        for cell in row:
            val = cell.strip()
            if not val or len(val) == 1:
                continue
            if _is_zero_or_empty(val):
                continue
            expected.add(val)

    if not expected:
        return {'total': 0, 'covered': 0, 'missing_count': 0, 'coverage_pct': 100.0}

    # Build concatenated emitted text for this sheet's page
    emitted_parts: list[str] = []
    for item in all_texts:
        prov = item.get('prov') or [{}]
        item_page = prov[0].get('page') or prov[0].get('page_no')
        if item_page == page_number:
            emitted_parts.append(item.get('text', ''))
    emitted_text = '\n'.join(emitted_parts)

    covered: set[str] = set()
    missing: set[str] = set()
    for val in expected:
        if val in emitted_text:
            covered.add(val)
        else:
            missing.add(val)

    total = len(expected)
    coverage_pct = round(len(covered) / total * 100, 1) if total else 100.0

    log_payload = {
        'sheet': sheet_name,
        'total_cells': total,
        'covered_cells': len(covered),
        'missing_cells': len(missing),
        'coverage_pct': coverage_pct,
        'missing_sample': sorted(missing)[:20],
    }

    if coverage_pct < 90.0:  # noqa: PLR2004
        logger.warning('excel_cell_coverage_low', **log_payload)
    else:
        logger.info('excel_cell_coverage_audit', **log_payload)

    return {
        'total': total,
        'covered': len(covered),
        'missing_count': len(missing),
        'coverage_pct': coverage_pct,
    }


_TOTAL_PREFIXES = ('total', 'subtotal', 'sub-total', 'net', 'grand total')


def _build_formula_row_deps(ws_formula: Any) -> dict[int, set[int]]:
    """Build a row dependency map from formulas in a worksheet.

    For each row that contains formulas, records which other rows those
    formulas reference (via cell references and SUM ranges).  Row numbers
    are 1-based to match openpyxl's convention.

    Args:
        ws_formula: openpyxl worksheet opened with ``data_only=False``.

    Returns:
        Mapping of row_number → set of referenced row numbers.
    """
    deps: dict[int, set[int]] = {}

    for row_idx, row in enumerate(ws_formula.iter_rows(), start=1):
        refs: set[int] = set()
        for cell in row:
            if (
                not isinstance(cell, MergedCell)
                and isinstance(cell.value, str)
                and cell.value.startswith('=')
            ):
                # Individual cell refs: C5, $C$5
                for m in re.finditer(r'\$?[A-Z]+\$?(\d+)', cell.value):
                    refs.add(int(m.group(1)))
                # Expand range refs: SUM(C5:C10) → rows 5-10
                for m in re.finditer(
                    r'\$?[A-Z]+\$?(\d+):\$?[A-Z]+\$?(\d+)', cell.value
                ):
                    start_row = int(m.group(1))
                    end_row = int(m.group(2))
                    refs.update(range(start_row, end_row + 1))
        # Don't include self-references
        refs.discard(row_idx)
        if refs:
            deps[row_idx] = refs

    return deps


def _build_formula_segments(  # noqa: PLR0912
    all_row_strings: list[list[str]],
    formula_row_deps: dict[int, set[int]],
) -> list[list[list[str]]] | None:
    """Build segments from formula-defined row groups.

    Each SUM/SUBTOTAL formula that references a row range defines a
    parent-child group: the referenced rows plus the formula row itself.
    Overlapping groups are merged.  Rows not covered by any formula
    group are segmented using blank-row splitting as a fallback.

    Returns:
        List of segments (each a list of non-blank row strings), or
        ``None`` if no formula groups could be formed.
    """
    if not formula_row_deps:
        return None

    n = len(all_row_strings)

    # Build groups from formula dependencies (convert 1-based → 0-based)
    raw_groups: list[set[int]] = []
    for formula_row, referenced_rows in formula_row_deps.items():
        group = {r - 1 for r in referenced_rows if 0 <= r - 1 < n}
        group.add(formula_row - 1)
        if group:
            raw_groups.append(group)

    if not raw_groups:
        return None

    # Sort by minimum row index, then merge overlapping/adjacent groups
    raw_groups.sort(key=min)
    merged_groups: list[set[int]] = [raw_groups[0]]
    for group in raw_groups[1:]:
        prev = merged_groups[-1]
        # Merge if groups overlap or are adjacent (gap ≤ 1)
        if min(group) <= max(prev) + 2:
            merged_groups[-1] = prev | group
        else:
            merged_groups.append(group)

    # Collect all rows covered by formula groups
    covered_rows: set[int] = set()
    for group in merged_groups:
        covered_rows |= group

    # Build formula-based segments (sorted row indices, skip blank rows)
    formula_segments: list[list[list[str]]] = []
    for group in merged_groups:
        seg_rows = [
            all_row_strings[i]
            for i in sorted(group)
            if i < n and any(v.strip() for v in all_row_strings[i])
        ]
        if seg_rows:
            formula_segments.append(seg_rows)

    # Fallback: segment uncovered non-blank rows using blank-row splitting
    uncovered_rows: list[list[str]] = []
    fallback_segments: list[list[list[str]]] = []
    for i in range(n):
        if i in covered_rows:
            if uncovered_rows:
                fallback_segments.append(uncovered_rows)
                uncovered_rows = []
            continue
        row = all_row_strings[i]
        is_blank = not any(v.strip() for v in row)
        if is_blank:
            if uncovered_rows:
                fallback_segments.append(uncovered_rows)
                uncovered_rows = []
        else:
            uncovered_rows.append(row)
    if uncovered_rows:
        fallback_segments.append(uncovered_rows)

    # Combine and sort all segments by their first row's position
    all_segments = formula_segments + fallback_segments

    def _first_row_index(seg: list[list[str]]) -> int:
        """Find the 0-based index of the first row of a segment."""
        for i, row in enumerate(all_row_strings):
            if row is seg[0]:
                return i
        return n

    all_segments.sort(key=_first_row_index)
    return all_segments if all_segments else None


def _is_total_row(row: list[str]) -> bool:
    """Check if a row is a total/subtotal/net row based on its first non-empty cell."""
    first_non_empty = next((v.strip() for v in row if v.strip()), '')
    return first_non_empty.lower().startswith(_TOTAL_PREFIXES)


def _should_absorb_after_blank(
    all_row_strings: list[list[str]],
    lookahead_idx: int,
    current_row_indices: list[int],
    formula_row_deps: dict[int, set[int]] | None,
) -> bool:
    """Decide whether a row after a blank boundary should merge into the current segment.

    Absorbs if the row is:
    1. A total-like label (Total, Subtotal, Net, Grand Total), OR
    2. Contains a formula that references rows in the current segment.

    AND the row is isolated (followed by blank or end-of-sheet).
    """
    n = len(all_row_strings)
    lookahead_row = all_row_strings[lookahead_idx]

    # Check total-like label
    is_total = _is_total_row(lookahead_row)

    # Check formula references to current segment
    is_formula_child = False
    if formula_row_deps and not is_total:
        ws_row = lookahead_idx + 1  # Convert 0-based index to 1-based row
        refs = formula_row_deps.get(ws_row, set())
        current_ws_rows = {idx + 1 for idx in current_row_indices}
        if refs & current_ws_rows:
            is_formula_child = True

    if not (is_total or is_formula_child):
        return False

    # Only absorb if isolated (next row is blank or end-of-sheet)
    next_idx = lookahead_idx + 1
    return next_idx >= n or not any(val.strip() for val in all_row_strings[next_idx])


def _split_into_segments(
    all_row_strings: list[list[str]],
    formula_row_deps: dict[int, set[int]] | None = None,
) -> list[list[list[str]]]:
    """Split rows into segments separated by blank rows.

    When formula dependencies are available, attempts formula-driven
    segmentation first (each SUM/SUBTOTAL range defines a segment).
    Falls back to blank-row splitting with formula-aware lookahead.

    Args:
        all_row_strings: All worksheet rows as string lists.
        formula_row_deps: Optional row dependency map from formulas.

    Returns:
        List of segments, where each segment is a list of non-empty rows.
    """
    # Try formula-driven segmentation first
    if formula_row_deps:
        formula_segs = _build_formula_segments(all_row_strings, formula_row_deps)
        if formula_segs is not None:
            return formula_segs

    # Fallback: blank-row splitting with formula-aware lookahead
    segments: list[list[list[str]]] = []
    current: list[list[str]] = []
    current_indices: list[int] = []
    n = len(all_row_strings)
    i = 0

    while i < n:
        row = all_row_strings[i]
        is_blank = not any(val.strip() for val in row)

        if is_blank:
            if current:
                # Lookahead past blank rows for an orphan total
                j = i + 1
                while j < n and not any(val.strip() for val in all_row_strings[j]):
                    j += 1

                if j < n and _should_absorb_after_blank(
                    all_row_strings, j, current_indices, formula_row_deps
                ):
                    current.append(all_row_strings[j])
                    current_indices.append(j)
                    i = j + 1
                    continue

                segments.append(current)
                current = []
                current_indices = []
        else:
            current.append(row)
            current_indices.append(i)

        i += 1

    if current:
        segments.append(current)

    return segments


def _merge_total_segments(
    segments: list[list[list[str]]],
) -> list[list[list[str]]]:
    """Merge 'Total' segments back into their parent detail segments.

    Handles two cases:
    1. A single-row segment whose first non-empty cell starts with
       "Total" preceded by a multi-row detail segment → append to
       previous segment.
    2. A single-row label segment (≤ _MAX_LABEL_CELLS non-empty cells)
       followed by a multi-row segment → prepend as title row of the
       next segment.
    """
    if len(segments) <= 1:
        return segments

    merged: list[list[list[str]]] = []
    i = 0

    while i < len(segments):
        seg = segments[i]

        # Case 1: single-row total/subtotal/net after ANY previous segment
        if len(seg) == 1 and merged and _is_total_row(seg[0]):
            merged[-1].extend(seg)
            i += 1
            continue

        # Case 2: single-row label followed by a multi-row segment
        if len(seg) == 1 and i + 1 < len(segments) and len(segments[i + 1]) > 1:
            non_empty = [v.strip() for v in seg[0] if v.strip()]
            if len(non_empty) <= _MAX_LABEL_CELLS:
                segments[i + 1] = seg + segments[i + 1]
                i += 1
                continue

        merged.append(seg)
        i += 1

    return merged


def _process_segment(  # noqa: PLR0912, PLR0915
    segment: list[list[str]],
    sheet_name: str,
    page_number: int,
    segment_index: int,
    sheet_layout: tuple[int, int] | None = None,
    column_identity: dict[int, dict[str, str]] | None = None,
) -> tuple[list[dict[str, Any]], list[str], dict[str, Any]]:
    """Process a single table segment within a sheet.

    Determines whether the segment is a single-cell label, a row-based
    numeric table, or a column-based records table, and renders
    accordingly.  Also emits a sheet preamble and vertical per-entity
    chunks when the segment is wide enough.

    Args:
        sheet_layout: Optional sheet-level ``(label_col_count, data_end)``
            detected from the dominant header row.  When provided,
            overrides per-segment column layout detection.
        column_identity: Optional column identity map built from header
            rows (e.g. state abbreviations, entity names).

    Returns:
        Tuple of (text_items, main_text_parts, log_info).
    """
    texts: list[dict[str, Any]] = []
    main_text_parts: list[str] = []

    # Single-row segment with only label-like cells → standalone label/title
    # BUT if any cell contains a numeric value, treat it as a data row instead
    if len(segment) == 1:
        non_empty = [v.strip() for v in segment[0] if v.strip()]
        has_numeric = any(_is_numeric(v) for v in non_empty)
        if len(non_empty) <= _MAX_LABEL_CELLS and not has_numeric:
            label = ' - '.join(non_empty)
            title = f'Sheet: {sheet_name} - {label}'
            texts.append(
                {
                    'type': 'section_header',
                    'text': title,
                    'prov': [{'page': page_number}],
                }
            )
            main_text_parts.append(f'## {title}')
            return texts, main_text_parts, {'layout': 'label', 'rows': 1}

    # First row is the header, rest is data
    header_strings = segment[0]
    data_rows = segment[1:]

    if not data_rows:
        # Header-only segment
        title = (
            f'Sheet: {sheet_name}'
            if segment_index == 0
            else f'Sheet: {sheet_name} (segment {segment_index + 1})'
        )
        texts.append(
            {
                'type': 'section_header',
                'text': title,
                'prov': [{'page': page_number}],
            }
        )
        main_text_parts.append(f'## {title}')
        header_md = '| ' + ' | '.join(header_strings) + ' |'
        texts.append(
            {
                'type': 'text',
                'text': header_md,
                'prov': [{'page': page_number}],
            }
        )
        main_text_parts.append(header_md)
        return texts, main_text_parts, {'layout': 'header_only', 'rows': 1}

    # Detect column layout (use sheet-level layout if available)
    if sheet_layout is not None:
        label_col_count, data_end = sheet_layout
    else:
        label_col_count, data_end = _detect_column_layout(header_strings, data_rows)
    is_row_based = label_col_count < data_end

    log_info: dict[str, Any] = {}

    if is_row_based:
        sections = _extract_sheet_structure(
            header_strings, data_rows, label_col_count, data_end
        )
        zero_rows_collapsed = sum(len(s['zero_labels']) for s in sections)

        seg_sheet_name = (
            sheet_name
            if segment_index == 0
            else f'{sheet_name} (segment {segment_index + 1})'
        )

        # Sheet preamble for context
        preamble = _generate_sheet_preamble(
            seg_sheet_name,
            header_strings,
            data_rows,
            label_col_count,
            data_end,
            page_number,
        )
        texts.append(preamble)
        main_text_parts.append(preamble['text'])

        # Horizontal table chunks (with column-group splitting)
        seg_texts, seg_main = _render_sheet_to_text_items(
            seg_sheet_name,
            header_strings,
            sections,
            page_number,
            label_col_count,
            data_end,
            column_identity=column_identity,
        )
        texts.extend(seg_texts)
        main_text_parts.extend(seg_main)

        # Vertical per-entity chunks
        all_non_zero = [row for s in sections for row in s['non_zero_rows']]
        vertical = _generate_vertical_chunks(
            header_strings,
            all_non_zero,
            label_col_count,
            data_end,
            seg_sheet_name,
            page_number,
            None,
            column_identity=column_identity,
        )
        texts.extend(vertical)
        main_text_parts.extend(item['text'] for item in vertical)

        log_info = {
            'layout': 'row_based',
            'rows': len(data_rows),
            'sections': len(sections),
            'zero_rows_collapsed': zero_rows_collapsed,
            'label_columns': label_col_count,
            'data_end_column': data_end,
        }

    else:
        # Column-based: preserve all row/column relationships
        title = (
            f'Sheet: {sheet_name}'
            if segment_index == 0
            else f'Sheet: {sheet_name} (segment {segment_index + 1})'
        )

        # Preamble for column-based segment
        preamble = _generate_sheet_preamble(
            sheet_name,
            header_strings,
            data_rows,
            0,
            len(header_strings),
            page_number,
        )
        texts.append(preamble)
        main_text_parts.append(preamble['text'])

        texts.append(
            {
                'type': 'section_header',
                'text': title,
                'prov': [{'page': page_number}],
            }
        )
        main_text_parts.append(f'## {title}')

        batch_size = _estimate_table_batch_size(header_strings)
        for batch_start in range(0, len(data_rows), batch_size):
            batch_end = min(batch_start + batch_size, len(data_rows))
            batch = data_rows[batch_start:batch_end]
            md = _sheet_rows_to_markdown(header_strings, batch)
            if md:
                texts.append(
                    {
                        'type': 'table',
                        'text': md,
                        'prov': [{'page': page_number}],
                    }
                )
                main_text_parts.append(md)

        log_info = {
            'layout': 'column_based',
            'rows': len(data_rows),
        }

    # Raw fallback: if classification produced no table chunks, emit the
    # raw segment data as a markdown table so data is never silently lost.
    has_table_output = any(t['type'] == 'table' for t in texts)
    if not has_table_output and data_rows:
        seg_title = (
            f'Sheet: {sheet_name}'
            if segment_index == 0
            else f'Sheet: {sheet_name} (segment {segment_index + 1})'
        )
        if not any(t['type'] == 'section_header' for t in texts):
            texts.append(
                {
                    'type': 'section_header',
                    'text': seg_title,
                    'prov': [{'page': page_number}],
                }
            )
            main_text_parts.append(f'## {seg_title}')

        raw_batch_size = _estimate_table_batch_size(header_strings)
        for raw_start in range(0, len(data_rows), raw_batch_size):
            raw_end = min(raw_start + raw_batch_size, len(data_rows))
            raw_batch = data_rows[raw_start:raw_end]
            raw_md = _sheet_rows_to_markdown(header_strings, raw_batch)
            if raw_md:
                texts.append(
                    {
                        'type': 'table',
                        'text': raw_md,
                        'prov': [{'page': page_number}],
                    }
                )
                main_text_parts.append(raw_md)

        log_info['raw_fallback'] = True

    return texts, main_text_parts, log_info


def _simplify_formula(
    formula: str,
    row_labels: dict[int, str],
) -> str:
    """Convert an Excel formula into a human-readable description.

    Replaces cell references with row labels where possible.  Handles
    SUM ranges, simple arithmetic, ROUND, MAX, MIN, and IF patterns.
    Falls back to the raw formula when the pattern is not recognised.

    Args:
        formula: Raw Excel formula string (starts with '=').
        row_labels: Mapping of 1-based row numbers to their label text.
    """
    if not formula or not formula.startswith('='):
        return formula

    body = formula[1:]  # strip leading '='

    # Replace range references like SUM(C5:C10) with label spans
    def _replace_range(m: re.Match) -> str:
        func = m.group(1).upper()
        start_row = int(m.group(3))
        end_row = int(m.group(5))
        start_label = row_labels.get(start_row, f'Row {start_row}')
        end_label = row_labels.get(end_row, f'Row {end_row}')
        return f'{func}({start_label} through {end_label})'

    body = re.sub(
        r'(SUM|SUMIF|AVERAGE|COUNT)\(([A-Z]+)(\d+):([A-Z]+)(\d+)\)',
        _replace_range,
        body,
        flags=re.IGNORECASE,
    )

    # Replace individual cell references like C5, $C$5
    def _replace_cell(m: re.Match) -> str:
        row_num = int(m.group(2))
        return row_labels.get(row_num, f'Row {row_num}')

    body = re.sub(
        r'\$?([A-Z]+)\$?(\d+)',
        _replace_cell,
        body,
    )

    # Clean up ROUND/MAX/MIN wrapping for readability
    return re.sub(r'ROUND\((.+),\s*(\d+)\)', r'ROUND(\1, \2 decimals)', body)


def _formula_structural_pattern(formula: str) -> str:
    """Normalize a formula by replacing column letters with a placeholder.

    ``=SUM(C23:C31)`` and ``=SUM(D23:D31)`` both become
    ``=SUM({col}23:{col}31)``, enabling deduplication across columns.
    """
    return re.sub(r'\$?([A-Z]+)\$?(?=\d)', '{col}', formula)


def _scan_formulas(
    rows: list[tuple],
    row_labels: dict[int, str],
    label_col_count: int,
    data_end: int,
) -> list[tuple[str, str, int]]:
    """Scan worksheet rows for non-trivial formulas.

    Collects all formulas per row, groups them by structural pattern
    (column-letter-agnostic), and emits one entry per unique pattern.

    Returns:
        List of ``(row_label, simplified_formula, column_count)`` tuples
        where ``column_count`` is how many columns share the pattern.
    """
    col_count = len(rows[0]) if rows else 0
    formula_entries: list[tuple[str, str, int]] = []
    seen_patterns: set[str] = set()

    for row_idx, row in enumerate(rows[1:], start=2):  # skip header row
        label = row_labels.get(row_idx, f'Row {row_idx}')

        # Collect all formulas in this row, grouped by structural pattern
        row_formulas: dict[str, list[str]] = {}  # pattern → [raw_formula, ...]
        for col_idx in range(label_col_count, min(data_end, col_count)):
            cell = row[col_idx] if col_idx < len(row) else None
            if (
                cell
                and not isinstance(cell, MergedCell)
                and isinstance(cell.value, str)
                and cell.value.startswith('=')
            ):
                raw = cell.value
                # Skip trivial copy-formulas: =C5, =$C$5, =Sheet1!C5
                if re.match(r'^=\$?[A-Za-z]*!?\$?[A-Z]+\$?\d+$', raw):
                    continue
                pattern = _formula_structural_pattern(raw)
                row_formulas.setdefault(pattern, []).append(raw)

        # Emit one entry per unique structural pattern per row
        for _pattern, raw_list in row_formulas.items():
            simplified = _simplify_formula(raw_list[0], row_labels)
            dedup_key = f'{label}={simplified}'
            if dedup_key not in seen_patterns:
                seen_patterns.add(dedup_key)
                formula_entries.append((label, simplified, len(raw_list)))

        if len(formula_entries) >= _FORMULA_SAMPLE_LIMIT:
            break

    return formula_entries


def _render_formula_lines(
    formula_entries: list[tuple[str, str, int]],
    sheet_name: str,
) -> list[str]:
    """Group and render formula entries into human-readable lines.

    Rows sharing the same formula structure are collapsed into a single
    line.  When a formula is applied across multiple columns, a column
    count annotation is appended to reduce repetition.
    """
    grouped: OrderedDict[str, list[tuple[str, int]]] = OrderedDict()
    for label, simplified, col_count in formula_entries:
        grouped.setdefault(simplified, []).append((label, col_count))

    lines: list[str] = [f'Formula relationships in "{sheet_name}":']
    for simplified, label_counts in grouped.items():
        labels = [lc[0] for lc in label_counts]
        rep_col_count = label_counts[0][1]
        suffix = (
            f' (applied across {rep_col_count} columns)' if rep_col_count > 1 else ''
        )

        if len(labels) == 1:
            lines.append(f'  {labels[0]} = {simplified}{suffix}')
        else:
            joined = ', '.join(labels[:5])
            if len(labels) > 5:  # noqa: PLR2004
                joined += f' (+{len(labels) - 5} more)'
            lines.append(f'  {joined} = {simplified}{suffix}')

    return lines


def _extract_formula_preamble_from_ws(
    ws_formula: Any,
    sheet_name: str,
    label_col_count: int,
    data_end: int,
    page_number: int,
) -> dict[str, Any] | None:
    """Extract formula relationships from a worksheet and render as a preamble.

    Reads formulas from the first data column that contains them, maps
    cell references to row labels, and emits a text item summarising
    the computational relationships.

    Returns:
        A ``type: 'text'`` dict item, or ``None`` if no formulas found.
    """
    rows = list(ws_formula.iter_rows())
    if len(rows) < 2:  # noqa: PLR2004
        return None

    # Build row-label lookup (1-based row number → label string)
    row_labels: dict[int, str] = {}
    for row_idx, row in enumerate(rows, start=1):
        parts: list[str] = []
        for lc in range(min(label_col_count, len(row))):
            cell = row[lc]
            if not isinstance(cell, MergedCell) and cell.value is not None:
                val = str(cell.value).strip()
                if val:
                    parts.append(val)
        if parts:
            row_labels[row_idx] = ' - '.join(parts)

    formula_entries = _scan_formulas(rows, row_labels, label_col_count, data_end)
    if not formula_entries:
        return None

    lines = _render_formula_lines(formula_entries, sheet_name)
    return {
        'type': 'text',
        'text': '\n'.join(lines),
        'prov': [{'page': page_number}],
    }


def _sheet_has_data(all_rows: list[tuple], col_count: int) -> bool:
    """Check whether a worksheet has any non-empty, non-merged cell."""
    for row in all_rows:
        for cell in row[:col_count]:
            if not isinstance(cell, MergedCell) and cell.value is not None:
                return True
    return False


def _insert_formula_preamble(
    wb_formulas: Any,
    sheet_name: str,
    segment_logs: list[dict[str, Any]],
    page_number: int,
    all_texts: list[dict[str, Any]],
    all_main_text_parts: list[str],
) -> None:
    """Extract formula preamble for a sheet and insert it into all_texts."""
    if not wb_formulas or sheet_name not in wb_formulas.sheetnames:
        return

    first_row_based = next(
        (log for log in segment_logs if log.get('layout') == 'row_based'),
        None,
    )
    if not first_row_based:
        return

    formula_preamble = _extract_formula_preamble_from_ws(
        wb_formulas[sheet_name],
        sheet_name,
        first_row_based['label_columns'],
        first_row_based['data_end_column'],
        page_number,
    )
    if not formula_preamble:
        return

    # Insert after the first text item for this page
    def _prov_page(t: dict) -> int | None:
        p = (t.get('prov') or [{}])[0]
        return p.get('page') or p.get('page_no')

    insert_idx = next(
        (i for i, t in enumerate(all_texts) if _prov_page(t) == page_number),
        len(all_texts),
    )
    all_texts.insert(insert_idx + 1, formula_preamble)
    all_main_text_parts.append(formula_preamble['text'])


def _process_excel_with_openpyxl(file_path: str) -> dict[str, Any]:  # noqa: PLR0915
    """Process an Excel (.xlsx) file using openpyxl, bypassing Docling.

    Reads each sheet, splits into segments at blank-row boundaries,
    merges orphan "Total" rows back into their parent segments, then
    processes each segment independently.  Also performs a second-pass
    read of the workbook to extract formula relationships.

    Args:
        file_path: Path to the .xlsx file.

    Returns:
        Dictionary matching the Docling output schema.
    """
    logger.info('processing_excel_with_openpyxl', file_path=file_path)

    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)

    # Second workbook handle for formula extraction (data_only=False)
    wb_formulas = None
    try:
        wb_formulas = openpyxl.load_workbook(file_path, data_only=False, read_only=True)
    except Exception:
        logger.warning('formula_workbook_open_failed', file_path=file_path)

    all_sheet_names = list(wb.sheetnames)
    all_texts: list[dict[str, Any]] = []
    all_main_text_parts: list[str] = []
    all_column_identities: dict[str, dict[str, dict[str, str]]] = {}
    sheets_processed = 0

    try:
        for sheet_index, sheet_name in enumerate(wb.sheetnames):
            ws = wb[sheet_name]
            page_number = sheet_index + 1

            all_rows = list(ws.iter_rows())
            if not all_rows or not _sheet_has_data(all_rows, len(all_rows[0])):
                logger.debug('skipping_empty_sheet', sheet=sheet_name)
                continue

            col_count = len(all_rows[0])

            # Convert all rows to string lists
            all_row_strings: list[list[str]] = [
                _excel_row_to_strings(row, col_count) for row in all_rows
            ]

            # Build formula row deps for this sheet (used during segmentation)
            formula_row_deps = None
            if wb_formulas and sheet_name in wb_formulas.sheetnames:
                try:
                    formula_row_deps = _build_formula_row_deps(wb_formulas[sheet_name])
                except Exception:
                    logger.debug('formula_deps_failed', sheet=sheet_name)

            # Detect sheet-level column layout from dominant header row
            sheet_layout = _detect_sheet_level_layout(all_row_strings)

            # Build column identity map from header rows
            column_identity: dict[int, dict[str, str]] = {}
            if sheet_layout:
                column_identity = _build_column_identity_map(
                    all_row_strings, sheet_layout[0], sheet_layout[1]
                )
                if column_identity:
                    all_column_identities[sheet_name] = {
                        str(col): ident for col, ident in column_identity.items()
                    }

            # Split into segments with formula-aware lookahead,
            # then merge any remaining orphan "Total" rows
            segments = _split_into_segments(all_row_strings, formula_row_deps)
            segments = _merge_total_segments(segments)

            if not segments:
                logger.debug('skipping_empty_sheet', sheet=sheet_name)
                continue

            segment_logs: list[dict[str, Any]] = []
            for seg_idx, segment in enumerate(segments):
                seg_texts, seg_main, seg_log = _process_segment(
                    segment,
                    sheet_name,
                    page_number,
                    seg_idx,
                    sheet_layout=sheet_layout,
                    column_identity=column_identity,
                )
                all_texts.extend(seg_texts)
                all_main_text_parts.extend(seg_main)
                segment_logs.append(seg_log)

            _insert_formula_preamble(
                wb_formulas,
                sheet_name,
                segment_logs,
                page_number,
                all_texts,
                all_main_text_parts,
            )

            # Coverage audit — verify all non-empty cells appear in output
            coverage = _audit_cell_coverage(
                all_row_strings, all_texts, sheet_name, page_number
            )

            sheets_processed += 1

            logger.info(
                'excel_sheet_processed',
                sheet=sheet_name,
                segments=len(segments),
                segment_details=segment_logs,
                coverage=coverage,
            )
    finally:
        wb.close()
        if wb_formulas:
            wb_formulas.close()

    doc_name = Path(file_path).stem
    main_text = '\n\n'.join(all_main_text_parts)

    logger.info(
        'excel_processing_complete',
        file_path=file_path,
        sheets_processed=sheets_processed,
        total_text_items=len(all_texts),
    )

    metadata: dict[str, Any] = {'sheet_names': all_sheet_names}
    if all_column_identities:
        metadata['column_identities'] = all_column_identities

    return {
        'name': doc_name,
        'metadata': metadata,
        'main_text': main_text,
        'texts': all_texts,
        'tables': [],
        'figures': [],
        'pictures': [],
        'key_value_items': [],
        'pages': [],
    }


def validate_and_repair_pdf(processing_path: str) -> str:
    """Validate and repair PDF if needed.

    Args:
        processing_path: Path to the PDF file to validate

    Returns:
        Path to the validated/repaired PDF (may be same as input or repaired version)

    Raises:
        RuntimeError: If PDF cannot be validated or repaired
    """
    is_valid, validation_error = validate_pdf(processing_path)

    if not is_valid:
        logger.warning(
            'pdf_validation_failed_attempting_repair',
            file_path=processing_path,
            validation_error=validation_error,
        )

        # Attempt to repair the PDF
        repaired_pdf_path = repair_pdf(processing_path)

        # Validate repaired PDF
        is_valid_after_repair, repair_validation_error = validate_pdf(repaired_pdf_path)

        if not is_valid_after_repair:
            logger.error(
                'pdf_still_invalid_after_repair',
                file_path=repaired_pdf_path,
                validation_error=repair_validation_error,
            )
            msg = f'PDF validation failed after repair: {repair_validation_error}'
            raise RuntimeError(msg)

        # Use repaired PDF for processing
        logger.info('pdf_repaired_and_validated', file_path=repaired_pdf_path)
        return repaired_pdf_path

    return processing_path


def _handle_pdf_batch_processing(
    processing_path: str,
) -> tuple[str, str | None, dict[str, Any] | None]:
    """Handle PDF validation, repair, and batch processing if needed.

    Args:
        processing_path: Path to the PDF file

    Returns:
        Tuple of (processing_path, repaired_pdf_path, batch_output)
        - processing_path: Updated path (may be repaired version)
        - repaired_pdf_path: Path to repaired PDF if repair was done, None otherwise
        - batch_output: Docling output if batch processing was used, None otherwise
    """
    from app.core.config import settings

    validated_path = validate_and_repair_pdf(processing_path)
    repaired_pdf_path = validated_path if validated_path != processing_path else None
    if repaired_pdf_path:
        processing_path = validated_path

    page_count = get_pdf_page_count(processing_path)

    if page_count > settings.PDF_LARGE_THRESHOLD:
        logger.info(
            'large_pdf_detected_using_batch_processing',
            file_path=processing_path,
            page_count=page_count,
            threshold=settings.PDF_LARGE_THRESHOLD,
            batch_size=settings.PDF_BATCH_SIZE,
        )

        docling_output = process_pdf_in_batches(
            processing_path,
            settings.PDF_BATCH_SIZE,
        )

        logger.info(
            'batch_processing_complete',
            num_pages=len(docling_output.get('pages', [])),
        )

        return processing_path, repaired_pdf_path, docling_output

    return processing_path, repaired_pdf_path, None


def _cleanup_temp_files(
    converted_file_path: str | None,
    repaired_pdf_path: str | None,
) -> None:
    """Clean up temporary files created during processing.

    Args:
        converted_file_path: Path to converted file (e.g., .xls to .xlsx)
        repaired_pdf_path: Path to repaired PDF file
    """
    cleanup_temp_file(converted_file_path, 'converted_file')
    cleanup_temp_file(repaired_pdf_path, 'repaired_pdf')


def _convert_document_with_docling(
    processing_path: str,
    file_path_obj: Path,
    repaired_pdf_path: str | None,
) -> dict[str, Any]:
    """Convert document using Docling with error recovery for PDFs.

    Args:
        processing_path: Path to the document to convert
        file_path_obj: Path object for the original file (for extension checking)
        repaired_pdf_path: Path to already-repaired PDF, if any

    Returns:
        Sanitized Docling output dictionary
    """
    converter = _get_converter()
    new_repaired_path = None
    gs_repaired_path = None

    try:
        try:
            result = converter.convert(processing_path)
        except RuntimeError as e:
            # Handle Docling JSON parsing errors (null values in PDF structure)
            if (
                'json.exception.type_error' in str(e)
                and file_path_obj.suffix.lower() == '.pdf'
                and not repaired_pdf_path  # Only repair if we haven't already
            ):
                logger.warning(
                    'docling_json_error_attempting_pdf_repair',
                    file_path=processing_path,
                    error=str(e),
                )

                # Stage 1: qpdf structural repair
                new_repaired_path = repair_pdf(processing_path)
                try:
                    result = converter.convert(new_repaired_path)
                    logger.info('pdf_processed_successfully_after_repair')
                except RuntimeError as e2:
                    # Stage 2: qpdf didn't fix the semantic null — try Ghostscript re-render
                    if 'json.exception.type_error' in str(e2):
                        logger.warning(
                            'docling_json_error_after_qpdf_attempting_ghostscript',
                            file_path=new_repaired_path,
                            error=str(e2),
                        )
                        gs_repaired_path = repair_pdf_with_ghostscript(
                            new_repaired_path
                        )
                        result = converter.convert(gs_repaired_path)
                        logger.info(
                            'pdf_processed_successfully_after_ghostscript_repair'
                        )
                    else:
                        raise
            else:
                raise

        # Convert Docling result to JSON-serializable format
        docling_output = result.document.export_to_dict()

        # Sanitize null values to prevent JSON serialization errors
        docling_output = sanitize_json_nulls(docling_output)

        logger.info(
            'docling_processing_complete',
            num_pages=len(docling_output.get('pages', [])),
        )

        return docling_output
    finally:
        # Clean up repaired PDFs created during error recovery
        cleanup_temp_file(new_repaired_path, 'error_recovery_repaired_pdf')
        cleanup_temp_file(gs_repaired_path, 'error_recovery_gs_repaired_pdf')


def process_with_docling(file_path: str) -> dict[str, Any]:
    """Process document to extract text, tables, and layout.

    Excel files (.xls/.xlsx) are processed with openpyxl instead of Docling,
    because Docling v2 produces empty table text fields for spreadsheets.

    Args:
        file_path: Path to document file

    Returns:
        Dictionary containing transformation results
    """
    logger.info('processing_with_docling', file_path=file_path)

    # Check if file is legacy .xls format and convert to .xlsx
    file_path_obj = Path(file_path)
    converted_file_path = None
    repaired_pdf_path = None

    if file_path_obj.suffix.lower() == '.xls':
        logger.info('detected_xls_file_converting', file_path=file_path)
        converted_file_path = convert_xls_to_xlsx(file_path)
        processing_path = converted_file_path
    else:
        processing_path = file_path

    try:
        # Route Excel files to openpyxl (Docling produces empty table content)
        if Path(processing_path).suffix.lower() == '.xlsx':
            logger.info('routing_excel_to_openpyxl', file_path=processing_path)
            return _process_excel_with_openpyxl(processing_path)

        # Validate PDF structure and check for batch processing
        if file_path_obj.suffix.lower() == '.pdf':
            (
                processing_path,
                repaired_pdf_path,
                batch_output,
            ) = _handle_pdf_batch_processing(processing_path)
            if batch_output:
                return batch_output

        return _convert_document_with_docling(
            processing_path,
            file_path_obj,
            repaired_pdf_path,
        )
    finally:
        _cleanup_temp_files(converted_file_path, repaired_pdf_path)


async def upload_json_to_s3(s3_url: str, content: dict[str, Any]) -> None:
    """Upload JSON content to S3 using pre-signed URL.

    Args:
        s3_url: Pre-signed S3 URL
        content: JSON content to upload
    """
    logger.info('uploading_docling_result_to_s3', s3_url=s3_url)

    async with httpx.AsyncClient() as upload_client:
        upload_response = await upload_client.put(
            s3_url,
            content=json.dumps(content, indent=2).encode('utf-8'),
            headers={
                'Content-Type': 'application/json',
            },
            timeout=300.0,
        )
        upload_response.raise_for_status()

    logger.info(
        'docling_result_uploaded_successfully',
        status_code=upload_response.status_code,
    )


async def _create_upload_child_job(
    parent_job_id: str,
    _document_key: str,
    filename: str,
    organization_id: str,
    document_id: str,
) -> str | None:
    """Create a child job for upload operation.

    Uses the Core API's built-in idempotency (advisory locks + active job check).
    If a PENDING/IN_PROGRESS upload job already exists for this document, the API
    returns the existing job instead of creating a duplicate.

    If a COMPLETED upload job was already created (e.g., from a previous attempt),
    we skip creation entirely to prevent duplicate completed jobs.

    Args:
        parent_job_id: Parent ServiceJob ID
        document_key: Document S3 key
        filename: Document filename for description
        organization_id: Organization ID
        document_id: Document ID

    Returns:
        Upload child job ID or None if creation fails or skipped
    """
    job_name = f'Upload Processed Document: {filename}'

    try:
        core_api_client = CoreAPIClient()

        # Check if a completed upload job already exists for this document
        # (The Core API's createServiceJob only deduplicates PENDING/IN_PROGRESS)
        try:
            jobs_response = await core_api_client.get(
                endpoint=f'/api/v1/jobs/by-document/{document_id}'
            )
            if jobs_response.get('success') and jobs_response.get('data'):
                existing_jobs = jobs_response['data']
                for job in existing_jobs:
                    # Check child tasks for completed upload jobs
                    for child in job.get('childJobs', []):
                        if (
                            child.get('jobName') == job_name
                            and child.get('status') == 'COMPLETED'
                        ):
                            logger.info(
                                'upload_job_already_completed_skipping',
                                document_id=document_id,
                                existing_job_id=child.get('id'),
                            )
                            return None
        except Exception as e:
            # Non-critical: continue with job creation if check fails
            logger.warning(
                'upload_job_duplicate_check_failed',
                document_id=document_id,
                error=str(e),
            )

        response = await core_api_client.post(
            endpoint='/api/v1/jobs',
            data={
                'jobName': job_name,
                'description': f'Uploading processed document {filename} to S3',
                'triggeredBy': 'worker-service',
                'organizationId': organization_id,
                'documentId': document_id,
                'parentId': parent_job_id,
                'documentStatusPhase': 'UPLOADING',
            },
        )

        if not response.get('success'):
            logger.error('failed_to_create_upload_job', parent_job_id=parent_job_id)
            return None

        response_data = response.get('data', {})
        upload_job_id = response_data.get('id')
        was_existing = response_data.get('wasExisting', False)

        if was_existing:
            logger.info(
                'upload_child_job_already_exists',
                upload_job_id=upload_job_id,
                parent_job_id=parent_job_id,
            )
        else:
            logger.info(
                'upload_child_job_created',
                upload_job_id=upload_job_id,
                parent_job_id=parent_job_id,
            )
    except Exception as e:
        logger.exception('error_creating_upload_child_job', error=str(e))
        return None
    else:
        return upload_job_id


async def _update_job_status(
    job_id: str,
    status: str,
    failure_reason: str | None = None,
    failure_message: str | None = None,
    failure_details: dict[str, Any] | None = None,
) -> None:
    """Update job status in Core API.

    Args:
        job_id: ServiceJob ID
        status: New status (PENDING, IN_PROGRESS, COMPLETED, FAILED)
        failure_reason: Categorized failure reason (when status is FAILED)
        failure_message: Human-readable failure message (when status is FAILED)
        failure_details: Additional failure context (when status is FAILED)
    """
    try:
        core_api_client = CoreAPIClient()
        data: dict[str, Any] = {'status': status}
        if status == 'FAILED' and (
            failure_reason or failure_message or failure_details
        ):
            if failure_reason:
                data['failureReason'] = failure_reason
            if failure_message:
                data['failureMessage'] = failure_message
            if failure_details:
                data['failureDetails'] = failure_details
        await core_api_client.patch(
            endpoint=f'/api/v1/jobs/{job_id}/status',
            data=data,
        )
        logger.info('job_status_updated', job_id=job_id, status=status)
    except Exception as e:
        logger.exception(
            'failed_to_update_job_status', job_id=job_id, status=status, error=str(e)
        )


async def complete_and_upload_document(
    document_key: str,
    docling_result: dict[str, Any],
    parent_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """Notify Core API of completion and upload Docling result to S3.

    This is the shared upload logic used by both the inline document processing
    path (small documents) and the chord callback path (large PDFs).

    Args:
        document_key: Unique document identifier (S3 key)
        docling_result: Processed document data from Docling
        parent_job_id: Optional parent ServiceJob ID for tracking
        document_id: Optional document ID for job creation
        organization_id: Optional organization ID for job creation
        filename: Optional filename for job description

    Returns:
        Processing result dictionary with success status and S3 URL
    """
    logger.info('completing_and_uploading_document', document_key=document_key)

    # Notify core API that processing is complete and get signed S3 URL
    core_api_client = CoreAPIClient()
    response = await core_api_client.post(
        endpoint='/api/v1/documents/complete',
        data={'key': document_key},
    )

    if not response.get('success', False):
        raise CoreAPIError(
            message='Document processing notification failed',
            response=response,
        )

    response_data = response.get('data', {})

    # Check if document was already completed by another worker
    if response_data.get('alreadyCompleted', False):
        logger.info(
            'document_already_completed_skipping_upload',
            document_key=document_key,
            ocr_s3_key=response_data.get('ocrS3Key'),
        )
        return {
            'success': True,
            'already_completed': True,
            'ocr_s3_key': response_data.get('ocrS3Key'),
        }

    # Get signed S3 URL from response
    s3_url = response_data.get('s3Url')
    if not s3_url:
        msg = 'No s3Url provided in core API response'
        raise ValueError(msg)

    # Create upload child job if parent job ID provided
    upload_job_id = None
    if parent_job_id and document_id and organization_id:
        upload_job_id = await _create_upload_child_job(
            parent_job_id=parent_job_id,
            _document_key=document_key,
            filename=filename or document_key,
            organization_id=organization_id,
            document_id=document_id,
        )

        # Update upload job to IN_PROGRESS
        if upload_job_id:
            await _update_job_status(upload_job_id, 'IN_PROGRESS')

    # Upload Docling result to S3 using signed URL
    try:
        await upload_json_to_s3(s3_url, docling_result)

        # Update upload job to COMPLETED
        if upload_job_id:
            await _update_job_status(upload_job_id, 'COMPLETED')

    except Exception as e:
        # Update upload job to FAILED
        if upload_job_id:
            await _update_job_status(
                upload_job_id,
                'FAILED',
                failure_reason='S3_UPLOAD_ERROR',
                failure_message='Failed to upload processed document to S3',
                failure_details={'error': str(e), 'document_key': document_key},
            )
        raise

    return {'success': True, 's3_url': s3_url}


async def process_document(
    document_key: str,
    document_url: str,
    processing_options: dict[str, Any] | None = None,
    parent_job_id: str | None = None,
    document_id: str | None = None,
    organization_id: str | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """Process document: download, transform with Docling, upload to S3, and notify completion.

    Args:
        document_key: Unique document identifier (S3 key)
        document_url: URL to the document
        processing_options: Optional processing configuration
        parent_job_id: Optional parent ServiceJob ID for tracking
        document_id: Optional document ID for job creation
        organization_id: Optional organization ID for job creation
        filename: Optional filename for job description

    Returns:
        Processing result dictionary with success status and S3 URL
    """
    processing_options = processing_options or {}

    logger.info(
        'processing_document',
        document_key=document_key,
        document_url=document_url,
    )

    # Download file from S3
    temp_file_path = await download_document(document_url, document_key)

    try:
        logger.info(
            'document_downloaded',
            document_key=document_key,
        )

        # Process document with Docling
        docling_result = process_with_docling(temp_file_path)

        # Complete and upload
        return await complete_and_upload_document(
            document_key=document_key,
            docling_result=docling_result,
            parent_job_id=parent_job_id,
            document_id=document_id,
            organization_id=organization_id,
            filename=filename,
        )
    finally:
        # Clean up temporary file
        cleanup_temp_file(temp_file_path, 'temp_document')
