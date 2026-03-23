# Each value is a JSON Schema dict that TaskResult.output must satisfy.
SKILL_OUTPUT_SCHEMAS: dict[str, dict] = {
    'tax_notice_creation': {
        'type': 'object',
        'required': [
            'plan',
            'analysis',
            'calculation_trail',
            'supporting_documents',
            'response_letter',
            'confidence_score',
            'requires_human_review',
            'requires_attorney_review',
            'attorney_review_notes',
            'missing_documents',
        ],
        'properties': {
            'plan': {
                'type': 'array',
                'items': {'type': 'string'},
            },
            'analysis': {
                'type': 'object',
                'required': [
                    'notice_type',
                    'challenged_line_item',
                    'challenged_amount',
                    'tax_year',
                    'response_deadline',
                    'key_issues',
                ],
                'properties': {
                    'notice_type': {'type': 'string'},
                    'challenged_line_item': {'type': 'string'},
                    'challenged_amount': {'type': 'number'},
                    'tax_year': {'type': 'string'},
                    'response_deadline': {'type': 'string'},
                    'key_issues': {
                        'type': 'array',
                        'items': {'type': 'string'},
                    },
                },
            },
            'calculation_trail': {
                'type': 'object',
                'required': [
                    'source_document_id',
                    'sheet',
                    'cell_reference',
                    'formula',
                    'component_values',
                ],
                'properties': {
                    'source_document_id': {'type': 'string'},
                    'sheet': {'type': 'string'},
                    'cell_reference': {'type': 'string'},
                    'formula': {'type': 'string'},
                    'component_values': {
                        'type': 'array',
                        'items': {
                            'type': 'object',
                            'required': ['cell', 'value', 'label'],
                            'properties': {
                                'cell': {'type': 'string'},
                                'value': {'type': 'number'},
                                'label': {'type': 'string'},
                            },
                        },
                    },
                },
            },
            'supporting_documents': {
                'type': 'array',
                'items': {'type': 'string'},
            },
            'response_letter': {'type': 'string'},
            'confidence_score': {
                'type': 'number',
                'minimum': 0,
                'maximum': 1,
            },
            'requires_human_review': {'type': 'boolean'},
            'requires_attorney_review': {'type': 'boolean'},
            'attorney_review_notes': {
                'type': 'array',
                'items': {'type': 'string'},
            },
            'missing_documents': {
                'type': 'array',
                'items': {'type': 'string'},
            },
        },
    },
}
