# Scripts

This directory contains setup and maintenance scripts for the worker service.

## Weaviate Setup

### setup_weaviate.py

Creates a Weaviate multi-tenant vector database collection with hybrid search capabilities.

**Features:**
- Multi-tenancy support for isolated data per tenant
- Hybrid search combining BM25 (keyword) and vector (semantic) search
- Idempotent operation - safe to re-run multiple times
- Configurable via environment variables

**Schema:**
The script creates a collection with the following properties:
- `chunk_id` (TEXT) - Unique identifier for the chunk
- `document_id` (TEXT) - Parent document identifier
- `content` (TEXT) - The actual text content
- `parent_id` (TEXT) - Reference to parent chunk for hierarchical chunks
- `chunk_level` (INT) - Depth level in the chunk hierarchy
- `section_header` (TEXT) - Section heading for context
- `page_number` (INT) - Source page number
- `is_table` (BOOL) - Whether the chunk contains tabular data
- `doc_type` (TEXT) - Document type classification
- `tax_year` (INT) - Tax year for financial documents

**Configuration:**
Set the following environment variables in your `.env` file:

```bash
# Required
WEAVIATE_URL=http://localhost:8080

# Optional - for cloud deployments
WEAVIATE_API_KEY=your-api-key-here

# Optional - customize collection name
WEAVIATE_COLLECTION_NAME=DocumentChunks
```

**Usage:**

1. Install dependencies:
   ```bash
   pip install -r requirements.txt
   ```

2. Ensure Weaviate is running:
   ```bash
   # Using Docker
   docker run -d -p 8080:8080 semitechnologies/weaviate:latest

   # Or using docker-compose (if configured)
   docker-compose up -d weaviate
   ```

3. Run the setup script:
   ```bash
   python scripts/setup_weaviate.py
   ```

**Output:**

On first run:
```
✓ Collection "DocumentChunks" created successfully

=== Collection: DocumentChunks ===
Multi-tenancy enabled: True
Vector index: cosine
Properties:
  - chunk_id (TEXT)
  - document_id (TEXT)
  - content (TEXT)
  - parent_id (TEXT)
  - chunk_level (INT)
  - section_header (TEXT)
  - page_number (INT)
  - is_table (BOOL)
  - doc_type (TEXT)
  - tax_year (INT)

✓ Weaviate setup completed successfully
```

On subsequent runs (idempotent):
```
✓ Collection "DocumentChunks" already exists (idempotent)

=== Collection: DocumentChunks ===
...

✓ Weaviate setup completed successfully
```

**Vector Configuration:**

The collection is configured with:
- **Vectorizer:** None (embeddings provided externally via Voyage AI)
- **Vector Index:** HNSW with cosine distance
- **HNSW Parameters:**
  - ef_construction: 128 (build-time accuracy)
  - max_connections: 64 (connections per layer)

**Hybrid Search Configuration:**

BM25 parameters for keyword search:
- b: 0.75 (length normalization)
- k1: 1.2 (term frequency saturation)
- Null values indexed
- Property length indexed
- Timestamps indexed

**Multi-Tenancy:**

Each tenant gets an isolated partition of the data. To use multi-tenancy:

```python
import weaviate

client = weaviate.connect_to_local()
collection = client.collections.get("DocumentChunks")

# Create a tenant
collection.tenants.create({"name": "tenant-id-123"})

# Add data for a specific tenant
with collection.with_tenant("tenant-id-123") as tenant_collection:
    tenant_collection.data.insert({
        "chunk_id": "chunk-1",
        "document_id": "doc-123",
        "content": "Sample content...",
        # ... other properties
    })

# Query data for a specific tenant
with collection.with_tenant("tenant-id-123") as tenant_collection:
    result = tenant_collection.query.hybrid(
        query="search query",
        limit=10
    )
```

### view_chunks.py

View and inspect document chunks stored in the Weaviate vector database.

**Features:**
- List all tenants in the database
- View chunks for a specific tenant
- Filter chunks by document ID
- Display chunk metadata and content previews
- Show statistics about chunk distribution

**Usage:**

1. List all tenants:
   ```bash
   python scripts/view_chunks.py --list-tenants
   ```

2. View all chunks for a tenant:
   ```bash
   python scripts/view_chunks.py --tenant <sharepoint_site_id>
   ```

3. View chunks for a specific document:
   ```bash
   python scripts/view_chunks.py --tenant <sharepoint_site_id> --document <document_id>
   ```

4. Limit the number of results:
   ```bash
   python scripts/view_chunks.py --tenant <sharepoint_site_id> --limit 10
   ```

**Example Output:**

```
=== Found 25 chunks ===

--- Chunk 1 ---
UUID: 123e4567-e89b-12d3-a456-426614174000
Chunk ID: abc123
Document ID: doc-456
Parent ID: parent-789
Chunk Level: 2
Section Header: Financial Overview
Page Number: 5
Is Table: False
Content Preview: This section provides an overview of the company's financial performance...
Content Length: 512 chars

--- Chunk 2 ---
...

=== Statistics ===
Total chunks: 25
Level 0 (Document): 1
Level 1 (Section): 8
Level 2 (Text): 16
Tables: 3
```

## Development

To add new scripts:

1. Create a new Python file in this directory
2. Add a shebang: `#!/usr/bin/env python3`
3. Include proper documentation and error handling
4. Make it idempotent when possible
5. Update this README with usage instructions
