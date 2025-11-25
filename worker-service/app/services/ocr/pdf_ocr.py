import pdfplumber
import structlog

logger = structlog.get_logger()


def pdf_classify_page(page):
    """
    Classify if a page is text-heavy or image-heavy.
    Returns: 'text' or 'image'
    """
    # Extract text from the page
    text = page.extract_text() or ''

    # Count characters (excluding whitespace)
    text_chars = len(text.strip())

    # Count images on the page
    images = page.images
    num_images = len(images)

    # Calculate page area covered by images
    page_width = page.width
    page_height = page.height
    page_area = page_width * page_height

    image_area = 0
    for img in images:
        img_width = img.get('width', 0)
        img_height = img.get('height', 0)
        image_area += img_width * img_height

    image_coverage = (image_area / page_area) * 100 if page_area > 0 else 0

    high_image_count = 50
    low_text_threshold = 100
    extreme_low_text_threshold = 50

    # Classification logic:
    # - If very little text AND high image coverage → image-heavy
    # - If substantial text → text-heavy
    if (
        text_chars < low_text_threshold
        and (num_images > 0 or image_coverage > high_image_count)
    ) or text_chars < extreme_low_text_threshold:  # Very little text, likely scanned
        classification = 'image'
    else:
        classification = 'text'

    return classification, {
        'text_chars': text_chars,
        'num_images': num_images,
        'image_coverage': image_coverage,
    }


def process_pdf(file_path):
    pages_data = []
    total_pages = 0

    with pdfplumber.open(file_path) as pdf:
        total_pages = len(pdf.pages)

        logger.info(
            'Processing PDF for OCR', file_path=file_path, total_pages=total_pages
        )

        for i, page in enumerate(pdf.pages):
            page_num = i + 1

            logger.info('Processing page', page_num=page_num, total_pages=total_pages)

            classification, metadata = pdf_classify_page(page)

            logger.info(
                'Page classified',
                page=page,
                classification=classification,
                metadata=metadata,
            )

            if classification == 'text':
                text = page.extract_text()
            else:
                error = 'Image OCR not implemented yet'
                raise NotImplementedError(error)

            # Store results
            pages_data.append(
                {
                    'page_num': page_num,
                    'classification': classification,
                    'metadata': metadata,
                    'text': text,
                }
            )

    return pages_data
