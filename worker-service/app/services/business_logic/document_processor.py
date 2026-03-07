import json
import subprocess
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

# Maximum rows per text item when converting Excel sheets to markdown.
# Keeps individual text items manageable so downstream chunk_text_by_tokens()
# can split them. Header row is repeated in each batch for self-contained chunks.
EXCEL_ROWS_PER_BATCH = 50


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


def _process_excel_with_openpyxl(file_path: str) -> dict[str, Any]:
    """Process an Excel (.xlsx) file using openpyxl, bypassing Docling.

    Reads each sheet, converts rows to markdown table format, and returns
    a dict in the same structure as Docling's export_to_dict() output.
    Sheet names become section_header items so the downstream chunking
    logic creates proper per-sheet sections.

    For large sheets, rows are batched (with the header repeated) so that
    each text item stays within a reasonable token count for splitting.

    Args:
        file_path: Path to the .xlsx file.

    Returns:
        Dictionary matching the Docling output schema.
    """
    logger.info('processing_excel_with_openpyxl', file_path=file_path)

    wb = openpyxl.load_workbook(file_path, data_only=True, read_only=True)

    texts: list[dict[str, Any]] = []
    main_text_parts: list[str] = []

    try:
        for sheet_index, sheet_name in enumerate(wb.sheetnames):
            ws = wb[sheet_name]
            page_number = sheet_index + 1

            all_rows = list(ws.iter_rows())

            if not all_rows:
                logger.debug('skipping_empty_sheet', sheet=sheet_name)
                continue

            # Determine header row and column count
            header_row = all_rows[0]
            col_count = len(header_row)

            # Skip sheets where every cell is None/empty
            has_data = False
            for row in all_rows:
                for cell in row[:col_count]:
                    if not isinstance(cell, MergedCell) and cell.value is not None:
                        has_data = True
                        break
                if has_data:
                    break

            if not has_data:
                logger.debug('skipping_empty_sheet', sheet=sheet_name)
                continue

            header_strings = _excel_row_to_strings(header_row, col_count)
            data_rows_raw = all_rows[1:]

            # Emit section header for this sheet
            texts.append(
                {
                    'type': 'section_header',
                    'text': f'Sheet: {sheet_name}',
                    'prov': [{'page': page_number}],
                }
            )
            main_text_parts.append(f'## Sheet: {sheet_name}')

            # Convert data rows to string lists
            data_rows_str: list[list[str]] = [
                _excel_row_to_strings(row, col_count) for row in data_rows_raw
            ]

            # Filter out completely empty rows
            data_rows_str = [
                row for row in data_rows_str if any(val.strip() for val in row)
            ]

            if not data_rows_str:
                # Sheet has headers but no data rows
                header_md = '| ' + ' | '.join(header_strings) + ' |'
                texts.append(
                    {
                        'type': 'text',
                        'text': header_md,
                        'prov': [{'page': page_number}],
                    }
                )
                main_text_parts.append(header_md)
                continue

            # Batch rows and emit text items
            for batch_start in range(0, len(data_rows_str), EXCEL_ROWS_PER_BATCH):
                batch_end = min(batch_start + EXCEL_ROWS_PER_BATCH, len(data_rows_str))
                batch_rows = data_rows_str[batch_start:batch_end]

                md_table = _sheet_rows_to_markdown(header_strings, batch_rows)

                if md_table:
                    texts.append(
                        {
                            'type': 'text',
                            'text': md_table,
                            'prov': [{'page': page_number}],
                        }
                    )
                    main_text_parts.append(md_table)

            logger.info(
                'excel_sheet_processed',
                sheet=sheet_name,
                total_data_rows=len(data_rows_str),
                batches_emitted=((len(data_rows_str) - 1) // EXCEL_ROWS_PER_BATCH) + 1,
                columns=col_count,
            )
    finally:
        wb.close()

    doc_name = Path(file_path).stem
    main_text = '\n\n'.join(main_text_parts)

    logger.info(
        'excel_processing_complete',
        file_path=file_path,
        sheets_processed=len([t for t in texts if t['type'] == 'section_header']),
        total_text_items=len(texts),
    )

    return {
        'name': doc_name,
        'metadata': {},
        'main_text': main_text,
        'texts': texts,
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
