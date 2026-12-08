import { z } from "zod";

/**
 * ============================================================================
 * FIXED BOM JSON SCHEMA (Single Source of Truth)
 * ============================================================================
 * The extracted JSON output will ALWAYS strictly match this shape regardless
 * of column order, column position, or header naming differences in the PDF
 * until you explicitly modify this file in code.
 */

export const BomRowSchema = z.object({
  no: z.number().int().nullable(),
  item: z.string(),
  make: z.string(),
  description: z.string(),
});

export const BomDocumentSchema = z.object({
  documentTitle: z.string(),
  items: z.array(BomRowSchema),
});

export type BomRow = z.infer<typeof BomRowSchema>;
export type BomDocument = z.infer<typeof BomDocumentSchema>;

/**
 * Strict JSON Schema passed to Ollama's `format` parameter so the local
 * vision model is constrained at token generation time to emit this exact
 * JSON structure with fixed keys: `documentTitle` and `items[{no, item, make, description}]`.
 */
export const OLLAMA_BOM_JSON_SCHEMA = {
  type: "object",
  properties: {
    documentTitle: {
      type: "string",
      description:
        "Document or table title (e.g. 'Bill of Material'). Empty string if absent.",
    },
    items: {
      type: "array",
      items: {
        type: "object",
        properties: {
          no: {
            type: ["integer", "null"],
            description: "Row serial number if present in the table, else null.",
          },
          item: {
            type: "string",
            description:
              "Normalized item/material/component name regardless of source column header or position.",
          },
          make: {
            type: "string",
            description:
              "Normalized manufacturer/brand/vendor/make regardless of source column header or position.",
          },
          description: {
            type: "string",
            description:
              "Normalized technical description/specification/rating/size/doc number regardless of source column header or position.",
          },
        },
        required: ["no", "item", "make", "description"],
        additionalProperties: false,
      },
    },
  },
  required: ["documentTitle", "items"],
  additionalProperties: false,
} as const;

/**
 * Normalizes and validates raw parsed JSON against the fixed schema,
 * ensuring exact key ordering (`no`, `item`, `make`, `description`) and
 * clean whitespace without altering technical symbols (`/`, `*`, `-`, `.`).
 */
export function normalizeBomDocument(raw: unknown): BomDocument {
  const parsed = BomDocumentSchema.parse(raw);

  return {
    documentTitle: cleanCellText(parsed.documentTitle) || "Bill of Material",
    items: parsed.items
      .map((row) => ({
        no: typeof row.no === "number" && Number.isFinite(row.no) ? row.no : null,
        item: cleanCellText(row.item),
        make: cleanCellText(row.make),
        description: cleanCellText(row.description),
      }))
      .filter(
        (row) =>
          row.item.length > 0 ||
          row.make.length > 0 ||
          row.description.length > 0,
      ),
  };
}

function cleanCellText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

