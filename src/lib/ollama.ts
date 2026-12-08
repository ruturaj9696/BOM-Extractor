import {
  BomDocument,
  OLLAMA_BOM_JSON_SCHEMA,
  normalizeBomDocument,
} from "./bom-schema";

export function getOllamaConfig() {
  return {
    baseUrl: (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(
      /\/+$/,
      "",
    ),
    model: process.env.OLLAMA_MODEL || "qwen3-vl:4b-instruct",
  };
}

export interface ExtractPageOptions {
  imageBase64: string;
  pageNumber?: number;
  totalPages?: number;
  previousTitle?: string;
}

interface OllamaChatResponse {
  model?: string;
  message?: {
    role?: string;
    content?: string;
  };
  eval_count?: number;
  total_duration?: number;
}

const SYSTEM_PROMPT = `You are a deterministic Bill of Materials (BOM) OCR and structured extraction engine.
Your job is to read the table in the provided document image and output STRICT JSON matching the provided JSON schema.

CRITICAL RULES:
1. FIXED OUTPUT KEYS: Every table row MUST be mapped to the exact keys: "no", "item", "make", "description".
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
   - Extract ALL rows from top to bottom in exact reading order. Do not skip rows or summarize.`;

function stripDataUrlPrefix(input: string): string {
  const commaIdx = input.indexOf(",");
  if (input.startsWith("data:") && commaIdx !== -1) {
    return input.slice(commaIdx + 1).trim();
  }
  return input.trim();
}

export async function extractBomFromImage({
  imageBase64,
  pageNumber = 1,
  totalPages = 1,
  previousTitle,
}: ExtractPageOptions): Promise<{
  data: BomDocument;
  model: string;
  durationMs: number;
}> {
  const { baseUrl, model } = getOllamaConfig();
  const cleanBase64 = stripDataUrlPrefix(imageBase64);

  const userPrompt =
    totalPages > 1 && pageNumber > 1
      ? `Extract all BOM table rows from page ${pageNumber} of ${totalPages} into the fixed JSON schema (no, item, make, description).${
          previousTitle
            ? ` The document title from page 1 is "${previousTitle}". If this page is a continuation without headers, still map columns semantically to item, make, and description.`
            : ""
        }`
      : `Extract the Bill of Material / table from this image into the fixed JSON schema (documentTitle, items[{no, item, make, description}]).`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);

  const startedAt = Date.now();

  try {
    const response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: false,
        format: OLLAMA_BOM_JSON_SCHEMA,
        options: {
          temperature: 0,
          num_ctx: 8192,
        },
        messages: [
          {
            role: "system",
            content: SYSTEM_PROMPT,
          },
          {
            role: "user",
            content: userPrompt,
            images: [cleanBase64],
          },
        ],
      }),
    });

    if (!response.ok) {
      const errBody = await response.text().catch(() => "");
      throw new Error(
        `Ollama returned HTTP ${response.status}: ${errBody || response.statusText}`,
      );
    }

    const payload = (await response.json()) as OllamaChatResponse;
    const rawContent = payload.message?.content;

    if (!rawContent) {
      throw new Error("Ollama returned an empty response body.");
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawContent);
    } catch {
      throw new Error(
        `Model output was not valid JSON: ${rawContent.slice(0, 300)}`,
      );
    }

    const normalized = normalizeBomDocument(parsedJson);

    return {
      data: normalized,
      model: payload.model || model,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(
        `Ollama request timed out after 180s using model "${model}".`,
      );
    }
    if (
      err instanceof Error &&
      (err.message.includes("ECONNREFUSED") ||
        err.message.includes("fetch failed"))
    ) {
      throw new Error(
        `Cannot connect to local Ollama at ${baseUrl}. Ensure Ollama is running ("ollama serve") and "${model}" is pulled.`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkOllamaStatus(): Promise<{
  connected: boolean;
  baseUrl: string;
  configuredModel: string;
  modelAvailable: boolean;
  availableModels: string[];
  error?: string;
}> {
  const { baseUrl, model } = getOllamaConfig();
  try {
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      cache: "no-store",
    });

    if (!res.ok) {
      return {
        connected: false,
        baseUrl,
        configuredModel: model,
        modelAvailable: false,
        availableModels: [],
        error: `Ollama HTTP ${res.status}`,
      };
    }

    const json = (await res.json()) as {
      models?: Array<{ name?: string; model?: string }>;
    };
    const names = (json.models || [])
      .map((m) => m.name || m.model || "")
      .filter(Boolean);

    const modelAvailable = names.some(
      (n) => n === model || n.startsWith(`${model}:`),
    );

    return {
      connected: true,
      baseUrl,
      configuredModel: model,
      modelAvailable,
      availableModels: names,
    };
  } catch (err) {
    return {
      connected: false,
      baseUrl,
      configuredModel: model,
      modelAvailable: false,
      availableModels: [],
      error: err instanceof Error ? err.message : "Connection failed",
    };
  }
}

