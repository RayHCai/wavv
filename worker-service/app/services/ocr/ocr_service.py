import mimetypes

import structlog

from app.services.ocr.excel_ocr import process_excel
from app.services.ocr.pdf_ocr import process_pdf

logger = structlog.get_logger()


def process_document(file_path):
    # Determine file type and process accordingly
    mime_type, _ = mimetypes.guess_type(file_path)

    excel_mime_types = [
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.ms-excel',
    ]

    if mime_type == 'application/pdf':
        return process_pdf(file_path)

    if mime_type in excel_mime_types:
        return process_excel(file_path)

    error = f'Unsupported file type for OCR processing: {file_path}'

    raise ValueError(error)
