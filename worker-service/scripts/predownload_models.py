"""Pre-download all Docling ML models at Docker build time.

Prevents race conditions when multiple workers start simultaneously.
"""
from docling.datamodel.pipeline_options import PdfPipelineOptions
from docling.pipeline.standard_pdf_pipeline import StandardPdfPipeline

StandardPdfPipeline(pipeline_options=PdfPipelineOptions())
print("All models pre-downloaded successfully.")
