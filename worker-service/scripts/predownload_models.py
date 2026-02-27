"""
Pre-download all Docling + EasyOCR models at Docker build time.

Retries with exponential backoff to handle transient GitHub/network failures
that occur when EasyOCR fetches the CRAFT detection model.
"""
import sys
import time

from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.pipeline.standard_pdf_pipeline import StandardPdfPipeline

MAX_ATTEMPTS = 5
RETRY_BASE_SECONDS = 30


def predownload():
    for attempt in range(MAX_ATTEMPTS):
        try:
            StandardPdfPipeline(pipeline_options=PdfPipelineOptions())
            print("All models pre-downloaded successfully.")
            return
        except Exception as e:
            wait = RETRY_BASE_SECONDS * (attempt + 1)
            print(f"Attempt {attempt + 1}/{MAX_ATTEMPTS} failed: {e}")
            if attempt < MAX_ATTEMPTS - 1:
                print(f"Retrying in {wait}s...")
                time.sleep(wait)

    print("All download attempts failed. Aborting build.")
    sys.exit(1)


if __name__ == "__main__":
    predownload()
