#!/usr/bin/env python3
"""
GUI application to view and explore Weaviate database contents.

This application provides a graphical interface to:
- View all tenants in the database
- Browse document chunks by tenant
- View chunk properties and content
- See database statistics

Usage:
    python scripts/weaviate_gui.py
"""

import json
import sys
import tkinter as tk
from datetime import datetime
from pathlib import Path
from tkinter import filedialog, messagebox, scrolledtext, ttk

# Add project root to path
project_root = Path(__file__).parent.parent
sys.path.insert(0, str(project_root))

import structlog  # noqa: E402
import weaviate  # noqa: E402

from app.core.config import settings  # noqa: E402
from weaviate.classes.tenants import Tenant, TenantActivityStatus  # noqa: E402

logger = structlog.get_logger()


class ChunkEditDialog:
    """Dialog for editing chunk properties."""

    def __init__(self, parent: tk.Tk, chunk: any, properties: dict) -> None:
        """Initialize the edit dialog.

        Args:
            parent: Parent window
            chunk: The chunk object being edited
            properties: Current chunk properties
        """
        self.result = None
        self.dialog = tk.Toplevel(parent)
        self.dialog.title('Edit Chunk Properties')
        self.dialog.geometry('600x700')
        self.dialog.transient(parent)
        self.dialog.grab_set()

        # Make dialog modal
        self.dialog.focus_set()

        # Create scrollable frame
        canvas = tk.Canvas(self.dialog)
        scrollbar = ttk.Scrollbar(self.dialog, orient='vertical', command=canvas.yview)
        scrollable_frame = ttk.Frame(canvas)

        scrollable_frame.bind(
            '<Configure>', lambda e: canvas.configure(scrollregion=canvas.bbox('all'))
        )

        canvas.create_window((0, 0), window=scrollable_frame, anchor='nw')
        canvas.configure(yscrollcommand=scrollbar.set)

        # Create form fields
        self.fields = {}
        row = 0

        # UUID (read-only)
        ttk.Label(scrollable_frame, text='UUID (read-only):', font=('Arial', 9, 'bold')).grid(
            row=row, column=0, sticky=tk.W, padx=10, pady=(10, 2)
        )
        row += 1
        uuid_text = tk.Text(scrollable_frame, height=2, width=50, wrap=tk.WORD)
        uuid_text.insert('1.0', str(chunk.uuid))
        uuid_text.config(state='disabled', bg='#f0f0f0')
        uuid_text.grid(row=row, column=0, columnspan=2, sticky=(tk.W, tk.E), padx=10, pady=(0, 10))
        row += 1

        # Editable fields — kept in sync with weaviate_schema.py PROP_* constants
        editable_fields = [
            # Core identity
            ('chunk_id', 'Chunk ID:', 'text'),
            ('document_id', 'Document ID:', 'text'),
            ('parent_id', 'Parent ID:', 'text'),
            ('chunk_level', 'Chunk Level (0-2):', 'int'),
            # Structure / quality
            ('section_header', 'Section Header:', 'text'),
            ('page_number', 'Page Number:', 'int'),
            ('is_table', 'Is Table (true/false):', 'bool'),
            ('content_type', 'Content Type:', 'text'),
            ('ocr_quality_score', 'OCR Quality Score:', 'float'),
            # Document-level metadata
            ('doc_type', 'Document Type:', 'text'),
            ('tax_year', 'Tax Year:', 'int'),
            ('document_category', 'Document Category:', 'text'),
            ('is_amended', 'Is Amended (true/false):', 'bool'),
            ('filing_period_start', 'Filing Period Start:', 'text'),
            ('filing_period_end', 'Filing Period End:', 'text'),
            ('original_filename', 'Original Filename:', 'text'),
            ('document_number', 'Document Number:', 'text'),
            # Entity fields
            ('entity_name', 'Entity Name:', 'text'),
            ('entity_id', 'Entity ID:', 'text'),
            ('resolved_entity_id', 'Resolved Entity ID:', 'text'),
            ('filer_code', 'Filer Code:', 'text'),
            ('binder_code', 'Binder Code:', 'text'),
            # Jurisdiction
            ('jurisdiction', 'Jurisdiction:', 'text'),
            ('jurisdictions', 'Jurisdictions (comma-separated):', 'text_array'),
            # Descriptions
            ('doc_description', 'Doc Description:', 'multiline'),
            ('retrieval_description', 'Retrieval Description:', 'multiline'),
            ('chunk_description', 'Chunk Description:', 'multiline'),
            # Correspondence metadata
            ('correspondence_sender', 'Correspondence Sender:', 'text'),
            ('correspondence_recipient', 'Correspondence Recipient:', 'text'),
            ('correspondence_date', 'Correspondence Date:', 'text'),
            ('correspondence_subject', 'Correspondence Subject:', 'text'),
            ('notice_type', 'Notice Type:', 'text'),
            # Structured KV extraction
            ('structured_data', 'Structured Data:', 'multiline'),
            ('supports_form_line', 'Supports Form Line:', 'text'),
            # Content (last)
            ('content', 'Content:', 'multiline'),
            ('content_bm25', 'Content Searchable:', 'multiline'),
        ]

        for field_name, label_text, field_type in editable_fields:
            ttk.Label(scrollable_frame, text=label_text, font=('Arial', 9, 'bold')).grid(
                row=row, column=0, sticky=tk.W, padx=10, pady=(5, 2)
            )
            row += 1

            if field_type == 'multiline':
                # Create text area for content
                text_widget = scrolledtext.ScrolledText(
                    scrollable_frame, height=10, width=50, wrap=tk.WORD
                )
                text_widget.insert('1.0', str(properties.get(field_name, '')))
                text_widget.grid(
                    row=row, column=0, columnspan=2, sticky=(tk.W, tk.E), padx=10, pady=(0, 5)
                )
                self.fields[field_name] = ('multiline', text_widget)
            else:
                # Create entry field
                entry = ttk.Entry(scrollable_frame, width=50)
                current_value = properties.get(field_name, '')
                if field_type == 'bool':
                    current_value = str(current_value).lower() if current_value else 'false'
                elif field_type == 'text_array':
                    current_value = ', '.join(current_value) if isinstance(current_value, list) else str(current_value)
                entry.insert(0, str(current_value))
                entry.grid(row=row, column=0, columnspan=2, sticky=(tk.W, tk.E), padx=10, pady=(0, 5))
                self.fields[field_name] = (field_type, entry)

            row += 1

        # Pack canvas and scrollbar
        canvas.pack(side=tk.LEFT, fill=tk.BOTH, expand=True)
        scrollbar.pack(side=tk.RIGHT, fill=tk.Y)

        # Buttons frame
        button_frame = ttk.Frame(self.dialog)
        button_frame.pack(side=tk.BOTTOM, fill=tk.X, pady=10)

        ttk.Button(button_frame, text='Save', command=self.save).pack(
            side=tk.RIGHT, padx=(5, 10)
        )
        ttk.Button(button_frame, text='Cancel', command=self.cancel).pack(
            side=tk.RIGHT, padx=5
        )

    def save(self) -> None:
        """Save the edited properties."""
        try:
            updated_props = {}

            for field_name, (field_type, widget) in self.fields.items():
                if field_type == 'multiline':
                    value = widget.get('1.0', tk.END).strip()
                else:
                    value = widget.get().strip()

                # Type conversion
                if field_type == 'int':
                    updated_props[field_name] = int(value) if value else 0
                elif field_type == 'float':
                    updated_props[field_name] = float(value) if value else 0.0
                elif field_type == 'bool':
                    updated_props[field_name] = value.lower() in ('true', '1', 'yes')
                elif field_type == 'text_array':
                    updated_props[field_name] = [s.strip() for s in value.split(',') if s.strip()] if value else []
                else:
                    updated_props[field_name] = value

            self.result = updated_props
            self.dialog.destroy()

        except ValueError as e:
            messagebox.showerror('Validation Error', f'Invalid input: {e}')

    def cancel(self) -> None:
        """Cancel the edit operation."""
        self.dialog.destroy()


class WeaviateGUI:
    """GUI application for viewing Weaviate database contents."""

    def __init__(self, root: tk.Tk) -> None:
        """Initialize the GUI application.

        Args:
            root: The root tkinter window
        """
        self.root = root
        self.root.title('Weaviate Database Viewer')
        self.root.geometry('1200x800')

        self.client = None
        self.current_tenant = None
        self.collections = [
            settings.WEAVIATE_CLIENT_DOCS_COLLECTION_NAME,
            settings.WEAVIATE_TAX_RESEARCH_COLLECTION_NAME,
            settings.WEAVIATE_TAX_LAW_COLLECTION_NAME,
            settings.WEAVIATE_PM_COLLECTION_NAME,
        ]
        self.current_collection = self.collections[0]

        # Configure styles
        style = ttk.Style()
        style.theme_use('clam')

        # Create GUI components
        self.create_widgets()

        # Connect to Weaviate on startup
        self.connect_to_weaviate()

    def create_widgets(self) -> None:
        """Create all GUI widgets."""
        # Main container with padding
        main_frame = ttk.Frame(self.root, padding='10')
        main_frame.grid(row=0, column=0, sticky=(tk.W, tk.E, tk.N, tk.S))

        # Configure grid weights
        self.root.columnconfigure(0, weight=1)
        self.root.rowconfigure(0, weight=1)
        main_frame.columnconfigure(1, weight=1)
        main_frame.rowconfigure(3, weight=1)

        # Title
        title_label = ttk.Label(
            main_frame,
            text='Weaviate Database Viewer',
            font=('Arial', 16, 'bold'),
        )
        title_label.grid(row=0, column=0, columnspan=3, pady=(0, 10))

        # Connection status and collection selector row
        top_bar = ttk.Frame(main_frame)
        top_bar.grid(row=1, column=0, columnspan=3, sticky=(tk.W, tk.E), pady=(0, 10))

        self.status_label = ttk.Label(
            top_bar,
            text=f'Connecting to {settings.WEAVIATE_URL}...',
            foreground='orange',
        )
        self.status_label.pack(side=tk.LEFT)

        # Collection selector
        self.collection_var = tk.StringVar(value=self.current_collection)
        collection_combo = ttk.Combobox(
            top_bar,
            textvariable=self.collection_var,
            values=self.collections,
            state='readonly',
            width=25,
        )
        collection_combo.pack(side=tk.RIGHT)
        collection_combo.bind('<<ComboboxSelected>>', self._on_collection_change)

        ttk.Label(top_bar, text='Collection:').pack(side=tk.RIGHT, padx=(0, 5))

        # Left panel - Tenants
        left_frame = ttk.LabelFrame(main_frame, text='Tenants', padding='5')
        left_frame.grid(row=2, column=0, sticky=(tk.W, tk.E, tk.N, tk.S), padx=(0, 5))

        # Tenant listbox
        self.tenant_listbox = tk.Listbox(left_frame, width=30)
        self.tenant_listbox.pack(fill=tk.BOTH, expand=True)
        self.tenant_listbox.bind('<<ListboxSelect>>', self.on_tenant_select)

        # Tenant action buttons frame
        tenant_btn_frame = ttk.Frame(left_frame)
        tenant_btn_frame.pack(fill=tk.X, pady=(5, 0))

        # Refresh button
        refresh_btn = ttk.Button(
            tenant_btn_frame, text='Refresh', command=self.load_tenants
        )
        refresh_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 2))

        # Delete tenant button
        delete_tenant_btn = ttk.Button(
            tenant_btn_frame, text='Delete', command=self.delete_tenant
        )
        delete_tenant_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(2, 0))

        # Middle panel - Chunks
        middle_frame = ttk.LabelFrame(main_frame, text='Chunks', padding='5')
        middle_frame.grid(
            row=2, column=1, sticky=(tk.W, tk.E, tk.N, tk.S), padx=(0, 5)
        )
        middle_frame.columnconfigure(0, weight=1)
        middle_frame.rowconfigure(0, weight=1)

        # Chunks treeview with scrollbar
        tree_scroll = ttk.Scrollbar(middle_frame)
        tree_scroll.pack(side=tk.RIGHT, fill=tk.Y)

        self.chunks_tree = ttk.Treeview(
            middle_frame,
            columns=('Chunk ID', 'Document ID', 'Level', 'Type'),
            show='tree headings',
            yscrollcommand=tree_scroll.set,
        )
        tree_scroll.config(command=self.chunks_tree.yview)

        # Configure columns
        self.chunks_tree.heading('#0', text='Section')
        self.chunks_tree.heading('Chunk ID', text='Chunk ID')
        self.chunks_tree.heading('Document ID', text='Document ID')
        self.chunks_tree.heading('Level', text='Level')
        self.chunks_tree.heading('Type', text='Type')

        self.chunks_tree.column('#0', width=200)
        self.chunks_tree.column('Chunk ID', width=150)
        self.chunks_tree.column('Document ID', width=150)
        self.chunks_tree.column('Level', width=50)
        self.chunks_tree.column('Type', width=80)

        self.chunks_tree.pack(fill=tk.BOTH, expand=True)
        self.chunks_tree.bind('<<TreeviewSelect>>', self.on_chunk_select)
        self.chunks_tree.bind('<Button-3>', self.show_context_menu)  # Right-click

        # Chunk action buttons frame
        chunk_btn_frame = ttk.Frame(middle_frame)
        chunk_btn_frame.pack(fill=tk.X, pady=(5, 0))

        # Load chunks button
        load_chunks_btn = ttk.Button(
            chunk_btn_frame, text='Load', command=self.load_chunks
        )
        load_chunks_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(0, 2))

        # Delete item button
        delete_item_btn = ttk.Button(
            chunk_btn_frame, text='Delete', command=self.delete_selected_item
        )
        delete_item_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(2, 2))

        # Edit chunk button
        edit_chunk_btn = ttk.Button(
            chunk_btn_frame, text='Edit', command=self.edit_selected_chunk
        )
        edit_chunk_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(2, 2))

        # Download document button
        download_btn = ttk.Button(
            chunk_btn_frame, text='Download', command=self.download_document
        )
        download_btn.pack(side=tk.LEFT, fill=tk.X, expand=True, padx=(2, 0))

        # Create context menu
        self.context_menu = tk.Menu(self.root, tearoff=0)
        self.context_menu.add_command(label='Delete', command=self.delete_selected_item)
        self.context_menu.add_command(label='Edit', command=self.edit_selected_chunk)
        self.context_menu.add_separator()
        self.context_menu.add_command(label='Download Document', command=self.download_document)
        self.context_menu.add_command(label='Delete Document', command=self.delete_document)

        # Right panel - Details
        right_frame = ttk.LabelFrame(main_frame, text='Chunk Details', padding='5')
        right_frame.grid(row=2, column=2, sticky=(tk.W, tk.E, tk.N, tk.S))

        # Details text area
        self.details_text = scrolledtext.ScrolledText(
            right_frame, width=40, wrap=tk.WORD
        )
        self.details_text.pack(fill=tk.BOTH, expand=True)

        # Bottom panel - Statistics
        stats_frame = ttk.LabelFrame(main_frame, text='Statistics', padding='5')
        stats_frame.grid(
            row=3, column=0, columnspan=3, sticky=(tk.W, tk.E, tk.N, tk.S), pady=(5, 0)
        )

        self.stats_text = scrolledtext.ScrolledText(stats_frame, height=8, wrap=tk.WORD)
        self.stats_text.pack(fill=tk.BOTH, expand=True)

        # Configure grid weights for expansion
        main_frame.rowconfigure(2, weight=1)

    @staticmethod
    def _parse_weaviate_url() -> tuple[str, int, bool]:
        """Parse WEAVIATE_URL into (host, port, is_secure)."""
        stripped = settings.WEAVIATE_URL.replace('http://', '').replace('https://', '')
        host = stripped.split(':')[0]
        port = int(stripped.split(':')[-1]) if ':' in stripped else 8080
        is_secure = 'https://' in settings.WEAVIATE_URL
        return host, port, is_secure

    def connect_to_weaviate(self) -> None:
        """Connect to the Weaviate database."""
        try:
            is_weaviate_cloud = 'weaviate.cloud' in settings.WEAVIATE_URL
            host, port, is_secure = self._parse_weaviate_url()

            if settings.WEAVIATE_API_KEY and is_weaviate_cloud:
                self.client = weaviate.connect_to_weaviate_cloud(
                    cluster_url=f'https://{host}',
                    auth_credentials=weaviate.auth.AuthApiKey(
                        settings.WEAVIATE_API_KEY
                    ),
                    skip_init_checks=True,
                )
            elif settings.WEAVIATE_API_KEY:
                self.client = weaviate.connect_to_custom(
                    http_host=host,
                    http_port=port,
                    http_secure=is_secure,
                    grpc_host=host,
                    grpc_port=50051,
                    grpc_secure=is_secure,
                    auth_credentials=weaviate.auth.AuthApiKey(
                        settings.WEAVIATE_API_KEY
                    ),
                    skip_init_checks=True,
                )
            else:
                try:
                    self.client = weaviate.connect_to_local(
                        host=host, port=port, grpc_port=50051,
                    )
                except Exception:
                    self.client = weaviate.connect_to_local(
                        host=host, port=port, grpc_port=50051,
                        skip_init_checks=True,
                    )

            self.status_label.config(
                text=f'Connected to {settings.WEAVIATE_URL}', foreground='green'
            )

            # Load tenants
            self.load_tenants()

        except Exception as e:
            self.status_label.config(text=f'Connection failed: {e}', foreground='red')
            logger.exception('weaviate_connection_failed', error=str(e))
            messagebox.showerror('Connection Error', f'Failed to connect to Weaviate:\n{e}')

    def _on_collection_change(self, event: tk.Event) -> None:
        """Handle collection dropdown change."""
        self.current_collection = self.collection_var.get()
        self.current_tenant = None
        self.chunks_tree.delete(*self.chunks_tree.get_children())
        self.details_text.delete(1.0, tk.END)
        self.load_tenants()

    def load_tenants(self) -> None:
        """Load and display all tenants."""
        if not self.client:
            return

        try:
            collection = self.client.collections.get(self.current_collection)
            tenants = collection.tenants.get()

            # Clear listbox
            self.tenant_listbox.delete(0, tk.END)

            # Populate listbox
            tenant_list = list(tenants) if tenants else []
            for tenant in sorted(tenant_list):
                self.tenant_listbox.insert(tk.END, tenant)

            # Update stats
            self.stats_text.delete(1.0, tk.END)
            self.stats_text.insert(
                tk.END,
                f'Total Tenants: {len(tenant_list)}\n'
                f'Collection: {self.current_collection}\n\n'
                f'Select a tenant to view chunks.',
            )

            logger.info('tenants_loaded', count=len(tenant_list))

        except Exception as e:
            logger.exception('load_tenants_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to load tenants:\n{e}')

    def on_tenant_select(self, event: tk.Event) -> None:
        """Handle tenant selection event.

        Args:
            event: The selection event
        """
        selection = self.tenant_listbox.curselection()
        if not selection:
            return

        self.current_tenant = self.tenant_listbox.get(selection[0])
        logger.info('tenant_selected', tenant=self.current_tenant)

        # Clear previous chunks
        self.chunks_tree.delete(*self.chunks_tree.get_children())
        self.details_text.delete(1.0, tk.END)

        # Update status
        self.stats_text.delete(1.0, tk.END)
        self.stats_text.insert(
            tk.END, f'Selected Tenant: {self.current_tenant}\n\nClick "Load Chunks" to view data.'
        )

    def load_chunks(self) -> None:
        """Load and display chunks for the selected tenant."""
        if not self.client or not self.current_tenant:
            messagebox.showwarning('Warning', 'Please select a tenant first.')
            return

        try:
            collection = self.client.collections.get(self.current_collection)
            # Activate tenant (Weaviate Cloud Flex auto-offloads idle tenants)
            try:
                collection.tenants.update(tenants=[
                    Tenant(name=self.current_tenant, activity_status=TenantActivityStatus.ACTIVE)
                ])
            except Exception:
                pass
            tenant_collection = collection.with_tenant(self.current_tenant)

            # Fetch all chunks (limit to 1000 for performance)
            response = tenant_collection.query.fetch_objects(
                limit=1000,
                include_vector=False,
            )

            chunks = response.objects

            # Clear treeview
            self.chunks_tree.delete(*self.chunks_tree.get_children())

            # Group chunks by document and section
            documents = {}
            for chunk in chunks:
                props = chunk.properties
                doc_id = props.get('document_id', 'Unknown')
                chunk_level = props.get('chunk_level', 0)

                if doc_id not in documents:
                    documents[doc_id] = {'chunks': [], 'sections': {}}

                documents[doc_id]['chunks'].append(chunk)

                # Group by section if level 2
                if chunk_level == 2:
                    section = props.get('section_header', 'No Section')
                    if section not in documents[doc_id]['sections']:
                        documents[doc_id]['sections'][section] = []
                    documents[doc_id]['sections'][section].append(chunk)

            # Populate treeview
            for doc_id, doc_data in sorted(documents.items()):
                # Add document node
                doc_node = self.chunks_tree.insert(
                    '',
                    tk.END,
                    text=f'Document: {doc_id[:30]}...' if len(doc_id) > 30 else f'Document: {doc_id}',
                    values=('', doc_id, '', ''),
                    tags=('document',),
                )

                # Add chunks
                for chunk in sorted(
                    doc_data['chunks'], key=lambda c: c.properties.get('chunk_level', 0)
                ):
                    props = chunk.properties
                    chunk_level = props.get('chunk_level', 0)
                    chunk_type = 'Table' if props.get('is_table') else 'Text'
                    section = props.get('section_header', 'No Section')

                    level_text = {0: 'Metadata', 1: 'Section', 2: 'Text'}.get(
                        chunk_level, 'Unknown'
                    )

                    # Create chunk node
                    chunk_text = section if chunk_level == 1 else f'{level_text}: {chunk_type}'
                    self.chunks_tree.insert(
                        doc_node,
                        tk.END,
                        text=chunk_text,
                        values=(
                            props.get('chunk_id', '')[:12] + '...',
                            doc_id[:12] + '...',
                            chunk_level,
                            chunk_type,
                        ),
                        tags=('chunk', str(chunk.uuid)),
                    )

            # Calculate statistics
            level_counts = {0: 0, 1: 0, 2: 0}
            table_count = 0
            total_content_length = 0

            for chunk in chunks:
                props = chunk.properties
                level = props.get('chunk_level', 0)
                level_counts[level] = level_counts.get(level, 0) + 1

                if props.get('is_table'):
                    table_count += 1

                content = props.get('content', '')
                total_content_length += len(content)

            # Display statistics
            self.stats_text.delete(1.0, tk.END)
            stats = f"""Tenant: {self.current_tenant}
Total Documents: {len(documents)}
Total Chunks: {len(chunks)}

Chunk Distribution:
  Level 0 (Metadata): {level_counts[0]}
  Level 1 (Sections): {level_counts[1]}
  Level 2 (Text): {level_counts[2]}

Tables: {table_count}
Total Content Length: {total_content_length:,} characters
Average Chunk Size: {total_content_length // len(chunks) if chunks else 0} characters
"""
            self.stats_text.insert(tk.END, stats)

            logger.info(
                'chunks_loaded',
                tenant=self.current_tenant,
                total_chunks=len(chunks),
                documents=len(documents),
            )

            # Store chunks for later reference
            self.current_chunks = {str(chunk.uuid): chunk for chunk in chunks}

        except Exception as e:
            logger.exception('load_chunks_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to load chunks:\n{e}')

    def _get_selected_chunk_uuid(self) -> str | None:
        """Extract the chunk UUID from the currently selected treeview item."""
        selection = self.chunks_tree.selection()
        if not selection or not hasattr(self, 'current_chunks'):
            return None
        tags = self.chunks_tree.item(selection[0]).get('tags', [])
        for tag in tags:
            if tag != 'chunk' and tag != 'document':
                return tag if tag in self.current_chunks else None
        return None

    def _get_selected_document_id(self) -> str | None:
        """Resolve the document_id from the selected treeview item (document or chunk)."""
        selection = self.chunks_tree.selection()
        if not selection:
            return None
        item = self.chunks_tree.item(selection[0])
        tags = item.get('tags', [])
        values = item.get('values', [])
        if 'document' in tags:
            return values[1] if len(values) > 1 else None
        parent = self.chunks_tree.parent(selection[0])
        if parent:
            parent_values = self.chunks_tree.item(parent).get('values', [])
            return parent_values[1] if len(parent_values) > 1 else None
        return None

    def on_chunk_select(self, event: tk.Event) -> None:
        """Handle chunk selection event.

        Args:
            event: The selection event
        """
        chunk_uuid = self._get_selected_chunk_uuid()

        if not chunk_uuid:
            self.details_text.delete(1.0, tk.END)
            self.details_text.insert(tk.END, 'No details available for this item.')
            return

        chunk = self.current_chunks[chunk_uuid]
        props = chunk.properties

        # Display chunk details
        self.details_text.delete(1.0, tk.END)

        # Build details dynamically from all properties
        lines = [f'UUID: {chunk.uuid}']

        # Ordered display groups — content and searchable fields shown at the end
        _top_fields = [
            'chunk_id', 'document_id', 'parent_id', 'chunk_level',
            'section_header', 'page_number', 'is_table', 'content_type',
            'ocr_quality_score',
        ]
        _meta_fields = [
            'doc_type', 'tax_year', 'document_category', 'is_amended',
            'filing_period_start', 'filing_period_end',
            'original_filename', 'document_number',
        ]
        _entity_fields = [
            'entity_name', 'entity_id', 'resolved_entity_id',
            'filer_code', 'binder_code',
        ]
        _jurisdiction_fields = [
            'jurisdiction', 'jurisdictions',
        ]
        _description_fields = [
            'doc_description', 'retrieval_description', 'chunk_description',
        ]
        _correspondence_fields = [
            'correspondence_sender', 'correspondence_recipient',
            'correspondence_date', 'correspondence_subject', 'notice_type',
        ]
        _kv_fields = [
            'structured_data', 'supports_form_line',
        ]
        _content_fields = [
            'content', 'content_bm25',
        ]

        _ordered = (
            _top_fields + _meta_fields + _entity_fields
            + _jurisdiction_fields + _description_fields
            + _correspondence_fields + _kv_fields
        )
        _shown = set(_ordered) | set(_content_fields)

        def _fmt(key: str, val: object) -> str:
            label = key.replace('_', ' ').title()
            if isinstance(val, list):
                return f'{label}: {", ".join(str(v) for v in val) if val else "(empty)"}'
            if val is None or val == '':
                return f'{label}: '
            return f'{label}: {val}'

        for key in _ordered:
            if key in props:
                lines.append(_fmt(key, props[key]))

        # Any properties not in the ordered list (future-proofing)
        for key in sorted(props.keys()):
            if key not in _shown:
                lines.append(_fmt(key, props[key]))

        # Content fields last, separated
        lines.append('')
        lines.append(f'Content:\n{"-" * 40}')
        lines.append(props.get('content', 'No content'))

        searchable = props.get('content_bm25', '')
        if searchable and searchable != props.get('content', ''):
            lines.append(f'\nContent Searchable:\n{"-" * 40}')
            lines.append(searchable)

        details = '\n'.join(lines) + '\n'

        self.details_text.insert(tk.END, details)

    def show_context_menu(self, event: tk.Event) -> None:
        """Show context menu on right-click.

        Args:
            event: The click event
        """
        # Select the item under cursor
        item = self.chunks_tree.identify_row(event.y)
        if item:
            self.chunks_tree.selection_set(item)
            self.context_menu.post(event.x_root, event.y_root)

    def delete_tenant(self) -> None:
        """Delete the selected tenant and all its data."""
        selection = self.tenant_listbox.curselection()
        if not selection:
            messagebox.showwarning('Warning', 'Please select a tenant to delete.')
            return

        tenant_name = self.tenant_listbox.get(selection[0])

        # Confirmation dialog
        result = messagebox.askyesno(
            'Confirm Delete',
            f'Are you sure you want to delete tenant "{tenant_name}"?\n\n'
            f'This will permanently delete all documents and chunks for this tenant.\n'
            f'This action cannot be undone!',
            icon='warning',
        )

        if not result:
            return

        try:
            collection = self.client.collections.get(self.current_collection)
            collection.tenants.remove([tenant_name])

            # Wait for Weaviate Cloud to fully tear down the shard.
            # Re-creating a tenant before cleanup completes causes
            # permanent "bucket already registered" LSM corruption.
            import time
            max_wait = 30
            for i in range(max_wait):
                remaining = collection.tenants.get_by_names([tenant_name])
                if tenant_name not in remaining:
                    break
                time.sleep(1)
            else:
                logger.warning('tenant_delete_slow', tenant=tenant_name,
                               waited_seconds=max_wait)

            # Extra grace period for internal shard file cleanup
            time.sleep(5)

            messagebox.showinfo('Success', f'Tenant "{tenant_name}" deleted successfully.')
            logger.info('tenant_deleted', tenant=tenant_name)

            # Refresh the tenant list
            self.load_tenants()

            # Clear the chunks and details
            self.chunks_tree.delete(*self.chunks_tree.get_children())
            self.details_text.delete(1.0, tk.END)
            self.current_tenant = None

        except Exception as e:
            logger.exception('delete_tenant_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to delete tenant:\n{e}')

    def delete_selected_item(self) -> None:
        """Delete the selected chunk or document."""
        selection = self.chunks_tree.selection()
        if not selection or not hasattr(self, 'current_chunks'):
            messagebox.showwarning('Warning', 'Please select an item to delete.')
            return

        # Check if this is a document node
        tags = self.chunks_tree.item(selection[0]).get('tags', [])
        if 'document' in tags:
            self.delete_document()
            return

        chunk_uuid = self._get_selected_chunk_uuid()
        if not chunk_uuid:
            messagebox.showwarning('Warning', 'Unable to identify the selected chunk.')
            return

        chunk = self.current_chunks[chunk_uuid]
        props = chunk.properties

        # Confirmation dialog
        result = messagebox.askyesno(
            'Confirm Delete',
            f'Are you sure you want to delete this chunk?\n\n'
            f'Chunk ID: {props.get("chunk_id", "N/A")[:20]}...\n'
            f'Level: {props.get("chunk_level", "N/A")}\n\n'
            f'This action cannot be undone!',
            icon='warning',
        )

        if not result:
            return

        try:
            collection = self.client.collections.get(self.current_collection)
            tenant_collection = collection.with_tenant(self.current_tenant)

            # Delete the chunk by UUID
            tenant_collection.data.delete_by_id(chunk.uuid)

            messagebox.showinfo('Success', 'Chunk deleted successfully.')
            logger.info('chunk_deleted', chunk_uuid=str(chunk.uuid), tenant=self.current_tenant)

            # Reload chunks
            self.load_chunks()

        except Exception as e:
            logger.exception('delete_chunk_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to delete chunk:\n{e}')

    def delete_document(self) -> None:
        """Delete all chunks for the selected document."""
        document_id = self._get_selected_document_id()
        if not document_id:
            messagebox.showwarning('Warning', 'Please select a document to delete.')
            return

        # Count chunks for this document
        chunk_count = sum(
            1 for chunk in self.current_chunks.values()
            if chunk.properties.get('document_id') == document_id
        )

        # Confirmation dialog
        result = messagebox.askyesno(
            'Confirm Delete',
            f'Are you sure you want to delete this document?\n\n'
            f'Document ID: {document_id[:30]}...\n'
            f'This will delete {chunk_count} chunk(s).\n\n'
            f'This action cannot be undone!',
            icon='warning',
        )

        if not result:
            return

        try:
            collection = self.client.collections.get(self.current_collection)
            tenant_collection = collection.with_tenant(self.current_tenant)

            # Delete all chunks with this document_id
            deleted_count = 0
            for chunk_uuid, chunk in self.current_chunks.items():
                if chunk.properties.get('document_id') == document_id:
                    tenant_collection.data.delete_by_id(chunk.uuid)
                    deleted_count += 1

            messagebox.showinfo(
                'Success', f'Document deleted successfully.\n{deleted_count} chunk(s) removed.'
            )
            logger.info(
                'document_deleted',
                document_id=document_id,
                chunks_deleted=deleted_count,
                tenant=self.current_tenant,
            )

            # Reload chunks
            self.load_chunks()

        except Exception as e:
            logger.exception('delete_document_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to delete document:\n{e}')

    def download_document(self) -> None:
        """Download all chunks for a document as a JSON file."""
        if not hasattr(self, 'current_chunks'):
            messagebox.showwarning('Warning', 'Please select a document or chunk first.')
            return

        document_id = self._get_selected_document_id()
        if not document_id:
            messagebox.showwarning('Warning', 'Unable to identify the document.')
            return

        # Collect all chunks for this document
        doc_chunks = [
            chunk for chunk in self.current_chunks.values()
            if chunk.properties.get('document_id') == document_id
        ]

        if not doc_chunks:
            messagebox.showwarning('Warning', 'No chunks found for this document.')
            return

        # Build the export structure
        metadata_chunks = []
        section_chunks = []
        text_chunks = []

        for chunk in sorted(doc_chunks, key=lambda c: (
            c.properties.get('chunk_level', 0),
            c.properties.get('page_number', 0),
        )):
            props = chunk.properties
            chunk_data = {
                'uuid': str(chunk.uuid),
                'chunk_id': props.get('chunk_id', ''),
                'document_id': props.get('document_id', ''),
                'parent_id': props.get('parent_id', ''),
                'chunk_level': props.get('chunk_level', 0),
                'section_header': props.get('section_header', ''),
                'page_number': props.get('page_number', 0),
                'is_table': props.get('is_table', False),
                'content_type': props.get('content_type', ''),
                'ocr_quality_score': props.get('ocr_quality_score', None),
                'doc_type': props.get('doc_type', ''),
                'tax_year': props.get('tax_year', None),
                'document_category': props.get('document_category', ''),
                'is_amended': props.get('is_amended', False),
                'filing_period_start': props.get('filing_period_start', ''),
                'filing_period_end': props.get('filing_period_end', ''),
                'original_filename': props.get('original_filename', ''),
                'document_number': props.get('document_number', ''),
                'entity_name': props.get('entity_name', ''),
                'entity_id': props.get('entity_id', ''),
                'resolved_entity_id': props.get('resolved_entity_id', ''),
                'filer_code': props.get('filer_code', ''),
                'binder_code': props.get('binder_code', ''),
                'jurisdiction': props.get('jurisdiction', ''),
                'jurisdictions': props.get('jurisdictions', []),
                'doc_description': props.get('doc_description', ''),
                'retrieval_description': props.get('retrieval_description', ''),
                'chunk_description': props.get('chunk_description', ''),
                'correspondence_sender': props.get('correspondence_sender', ''),
                'correspondence_recipient': props.get('correspondence_recipient', ''),
                'correspondence_date': props.get('correspondence_date', ''),
                'correspondence_subject': props.get('correspondence_subject', ''),
                'notice_type': props.get('notice_type', ''),
                'structured_data': props.get('structured_data', ''),
                'supports_form_line': props.get('supports_form_line', False),
                'content': props.get('content', ''),
                'content_bm25': props.get('content_bm25', ''),
            }

            level = props.get('chunk_level', 0)
            if level == 0:
                metadata_chunks.append(chunk_data)
            elif level == 1:
                section_chunks.append(chunk_data)
            else:
                text_chunks.append(chunk_data)

        export_data = {
            'document_id': document_id,
            'tenant': self.current_tenant,
            'collection': self.current_collection,
            'exported_at': datetime.utcnow().isoformat() + 'Z',
            'summary': {
                'total_chunks': len(doc_chunks),
                'metadata_chunks': len(metadata_chunks),
                'section_chunks': len(section_chunks),
                'text_chunks': len(text_chunks),
            },
            'metadata': metadata_chunks,
            'sections': section_chunks,
            'chunks': text_chunks,
        }

        # Prompt user for save location
        safe_name = document_id[:50].replace('/', '_').replace('\\', '_')
        default_filename = f'{safe_name}.json'

        file_path = filedialog.asksaveasfilename(
            defaultextension='.json',
            filetypes=[('JSON files', '*.json'), ('All files', '*.*')],
            initialfile=default_filename,
            title='Save Document Export',
        )

        if not file_path:
            return

        try:
            with open(file_path, 'w', encoding='utf-8') as f:
                json.dump(export_data, f, indent=2, ensure_ascii=False)

            messagebox.showinfo(
                'Success',
                f'Document exported successfully.\n\n'
                f'{len(doc_chunks)} chunk(s) saved to:\n{file_path}',
            )
            logger.info(
                'document_exported',
                document_id=document_id,
                chunks=len(doc_chunks),
                path=file_path,
            )

        except Exception as e:
            logger.exception('export_document_failed', error=str(e))
            messagebox.showerror('Error', f'Failed to export document:\n{e}')

    def edit_selected_chunk(self) -> None:
        """Open a dialog to edit the selected chunk's properties."""
        selection = self.chunks_tree.selection()
        if not selection or not hasattr(self, 'current_chunks'):
            messagebox.showwarning('Warning', 'Please select a chunk to edit.')
            return

        # Check if this is a document node
        tags = self.chunks_tree.item(selection[0]).get('tags', [])
        if 'document' in tags:
            messagebox.showinfo(
                'Info', 'Cannot edit document nodes. Please select a specific chunk.'
            )
            return

        chunk_uuid = self._get_selected_chunk_uuid()
        if not chunk_uuid:
            messagebox.showwarning('Warning', 'Unable to identify the selected chunk.')
            return

        chunk = self.current_chunks[chunk_uuid]
        props = chunk.properties

        # Create edit dialog
        dialog = ChunkEditDialog(self.root, chunk, props)
        self.root.wait_window(dialog.dialog)

        # If changes were made, update the chunk
        if dialog.result:
            try:
                collection = self.client.collections.get(self.current_collection)
                tenant_collection = collection.with_tenant(self.current_tenant)

                # Update the chunk properties
                tenant_collection.data.update(
                    uuid=chunk.uuid,
                    properties=dialog.result,
                )

                messagebox.showinfo('Success', 'Chunk updated successfully.')
                logger.info('chunk_updated', chunk_uuid=str(chunk.uuid), tenant=self.current_tenant)

                # Reload chunks to show changes
                self.load_chunks()

            except Exception as e:
                logger.exception('update_chunk_failed', error=str(e))
                messagebox.showerror('Error', f'Failed to update chunk:\n{e}')

    def cleanup(self) -> None:
        """Clean up resources before closing."""
        if self.client:
            try:
                self.client.close()
                logger.info('weaviate_client_closed')
            except Exception as e:
                logger.exception('client_close_failed', error=str(e))


def main() -> None:
    """Main entry point for the GUI application."""
    root = tk.Tk()
    app = WeaviateGUI(root)

    # Handle window close event
    def on_closing() -> None:
        app.cleanup()
        root.destroy()

    root.protocol('WM_DELETE_WINDOW', on_closing)

    # Start the GUI event loop
    root.mainloop()


if __name__ == '__main__':
    main()
