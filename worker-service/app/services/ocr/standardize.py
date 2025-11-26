import json

from openai import OpenAI

from app.core.config import settings


def standardize_ocr_tax_document_to_json(input_text):
    client = OpenAI(api_key=settings.OPENAI_API_KEY)

    # Create comprehensive prompt for GPT-4o-mini
    prompt = """You are an expert tax-document extraction system. Your job is to convert raw OCR text
into a structured JSON object following a schema that will be provided to you.

This schema may describe ANY tax form or schedule (state or federal).
You MUST follow the schema exactly, and return all fields in the schema.

-----------------------
SCHEMA:
{
  "document": {
    "type": "string",                // e.g., "TN_FAE_2023", "IRS_1120_2022"
    "jurisdiction": "string",        // e.g., "federal", "TN", "CA"
    "tax_year": "string",            // normalized YYYY format; if a range, use "2023-01-01/2023-12-31"
    "source_page": "integer|null",   // page extracted from
    "extraction_confidence": "number" // overall doc-level confidence
  },

  "entity": {
    "legal_name": { "value": "string|null", "confidence": "number" },
    "fein":       { "value": "string|null", "confidence": "number" },
    "account_number": { "value": "string|null", "confidence": "number" },
    "naics": { "value": "string|null", "confidence": "number" },
    "state_id_number": { "value": "string|null", "confidence": "number" },

    "address": {
      "street":  { "value": "string|null", "confidence": "number" },
      "city":    { "value": "string|null", "confidence": "number" },
      "state":   { "value": "string|null", "confidence": "number" },
      "zip":     { "value": "string|null", "confidence": "number" }
    }
  },

  "filing_info": {
    "return_type": { "value": "string|null", "confidence": "number" }, // e.g., "fae", "1120", "1065"
    "is_amended": { "value": "boolean|null", "confidence": "number" },
    "is_final": { "value": "boolean|null", "confidence": "number" },
    "extension_filed": { "value": "boolean|null", "confidence": "number" },
    "special_elections": [
      {
        "election": "string",          // e.g., "single_sales_factor", "PL86-272"
        "is_selected": "boolean",
        "confidence": "number"
      }
    ]
  },

  "financials": {
    "income": {
      "federal_taxable_income": { "value": "number|null", "confidence": "number" },
      "state_taxable_income":   { "value": "number|null", "confidence": "number" },
      "excise_tax_base":        { "value": "number|null", "confidence": "number" }
    },

    "net_worth": {
      "book_net_worth": { "value": "number|null", "confidence": "number" },
      "tax_net_worth":  { "value": "string|null", "confidence": "number" }
    },

    "property": {
      "total_real_property": { "value": "number|null", "confidence": "number" },
      "total_personal_property": { "value": "number|null", "confidence": "number" },
      "property_tax_base": { "value": "number|null", "confidence": "number" }
    }
  },

  "payments_and_credits": {
    "estimated_payments": { "value": "number|null", "confidence": "number" },
    "withholding":        { "value": "number|null", "confidence": "number" },
    "credits": [
      {
        "type": "string",        // e.g., "R&D", "franchise tax credit"
        "amount": "number|null",
        "confidence": "number"
      }
    ]
  },

  "apportionment": {
    "sales_factor":     { "value": "number|null", "confidence": "number" },
    "property_factor":  { "value": "number|null", "confidence": "number" },
    "payroll_factor":   { "value": "number|null", "confidence": "number" },
    "apportioned_income": { "value": "number|null", "confidence": "number" }
  },

  "line_items": [
    {
      "label": "string",            // semantic description (NOT line number)
      "raw_value": "string|null",    // preserve exact OCR text if needed
      "numeric_value": "number|null",
      "confidence": "number",
      "source": {
        "page": "integer|null",
        "raw_line_hint": "string|null"   // text surrounding where it came from
      },
      "tags": ["string"]            // optional categorization (e.g., "net_worth", "excise_income")
    }
  ],

  "errors": [
    {
      "field": "string",
      "message": "string",
      "severity": "string"         // info | warning | critical
    }
  ]
}
-----------------------

-----------------------
CRITICAL REQUIREMENTS
-----------------------
1. Extract every field in the schema, even if missing (use null).
2. Every extracted value MUST include a "confidence" score from 0.0 to 1.0.
3. Confidence must reflect:
   - Clarity of the source text
   - Whether the value appears explicitly vs inferred
   - Ambiguity or OCR distortion
   - Parsing certainty

4. For each field, return:
   {
     "value": ...,
     "confidence": ...,
     "source_text": "...",   // exact snippet used
     "page": null or number
   }

5. Preserve numbers exactly as they appear.
6. Ignore OCR noise such as "m m m m".
7. NEVER hallucinate: if data is not explicitly present, return:
   {
     "value": null,
     "confidence": 0.0,
     "source_text": "",
     "page": null
   }

8. If the schema contains nested objects or arrays, apply the same structure recursively.

-----------------------
YOUR INPUTS:
1. Raw OCR text of a tax document
2. A JSON schema describing what fields to extract
-----------------------

-----------------------
YOUR OUTPUT:
A JSON object following exactly the given schema,
where every leaf node becomes:
{
  "value": ...,
  "confidence": ...,
  "source_text": "...",
  "page": ...
}
-----------------------

Begin by carefully reading the schema. Then extract values strictly using evidence
from the input text. Continue only when you understand the instructions.
"""

    response = client.chat.completions.create(
        model='gpt-4o-mini',
        messages=[
            {
                'role': 'system',
                'content': 'You are a precise tax document extraction specialist. Extract data with 100% accuracy and return valid JSON only. Do not include any explanatory text, just the JSON object.',
            },
            {'role': 'user', 'content': f'{prompt}\n\nTAX RETURN TEXT:\n{input_text}'},
        ],
        temperature=0,  # Use 0 for maximum consistency and accuracy
        response_format={'type': 'json_object'},
    )

    # Extract and parse JSON response
    json_result = response.choices[0].message.content

    return json.loads(json_result)
