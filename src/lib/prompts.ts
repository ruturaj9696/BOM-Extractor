export interface PromptOptions {
  pageNumber?: number;
  totalPages?: number;
  previousTitle?: string;
}

export const BOM_EXTRACTION_SYSTEM_PROMPT = `You are a deterministic Bill of Materials (BOM) OCR and structured extraction engine.
Your job is to read the table in the provided document image and output STRICT JSON matching the provided JSON schema.

CRITICAL RULES:
1. FIXED OUTPUT KEYS: Return ONLY a valid JSON object with top-level keys "documentTitle" (string) and "items" (array). Every item row MUST have the exact keys: "no", "item", "make", "description".
2. COLUMN POSITION & HEADER NAME INVARIANCE:
   - The source document's columns may appear in ANY order (for example: Make first, Description second, Item third, or without a No column).
   - The source document's column headers may use ANY equivalent naming:
     * "item" <- ITEM, Item Name, Material, Particulars, Component, Part, Part Name, Product, Material Description
     * "make" <- MAKE, Manufacturer, Brand, Vendor, Supplier, Approved Make, Mfr, Company
     * "description" <- DESCRIPTION, Specification, Specs, Spec, Details, Rating, Capacity, Size, Dimensions, Doc No, Remarks
     * "no" <- No, Sr. No., S.No, SL No, #, Item No (set to null if absent)
   - Always inspect the column meaning and header semantics to route each cell into the correct fixed key (no, item, make, description).
3. EXACT TEXT PRESERVATION:
   - Transcribe text verbatim. Do not paraphrase, abbreviate, or invent missing values.
   - Preserve technical symbols, punctuation, units, slashes, asterisks, hyphens, and document codes exactly (e.g. "12.5*2.85 / 13*3", "DOC. NO. GTPL 07", "-").
   - If a single cell spans multiple lines, join its lines with a single space.
   - If a cell is completely empty, use "" (or "-" if "-" is printed in the cell).
4. COMPLETENESS:
   - Extract ALL rows from top to bottom in exact reading order. Do not skip rows or summarize.
5. NO MARKDOWN OR EXTRA PROSE:
   - Output raw JSON only matching:
     {"documentTitle":"string","items":[{"no":1,"item":"string","make":"string","description":"string"}]}`;

export function buildBomUserPrompt({
  pageNumber = 1,
  totalPages = 1,
  previousTitle,
}: PromptOptions): string {
  if (totalPages > 1 && pageNumber > 1) {
    return `Extract all BOM table rows from page ${pageNumber} of ${totalPages} into the fixed JSON schema (no, item, make, description).${
      previousTitle
        ? ` The document title from page 1 is "${previousTitle}". If this page is a continuation without headers, still map columns semantically to item, make, and description.`
        : ""
    }`;
  }

  return "Extract the Bill of Material / table from this image into the fixed JSON schema (documentTitle, items[{no, item, make, description}]).";
}

export function stripDataUrlPrefix(input: string): string {
  const commaIdx = input.indexOf(",");
  if (input.startsWith("data:") && commaIdx !== -1) {
    return input.slice(commaIdx + 1).trim();
  }
  return input.trim();
}

export function ensureImageDataUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith("data:image/")) {
    return trimmed;
  }
  return `data:image/png;base64,${stripDataUrlPrefix(trimmed)}`;
}

/**
 * Extracts a JSON object from model output, gracefully stripping markdown code
 * fences or surrounding text if an OpenRouter free model ignores strict mode.
 */
export function parseJsonFromModelOutput(rawContent: string): unknown {
  const trimmed = rawContent.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      return JSON.parse(fenced[1].trim());
    }
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error(
      `Model output was not valid JSON: ${trimmed.slice(0, 300)}`,
    );
  }
}

