import {
  BomDocument,
  OLLAMA_BOM_JSON_SCHEMA,
  normalizeBomDocument,
} from "./bom-schema";
import {
  BOM_EXTRACTION_SYSTEM_PROMPT,
  PromptOptions,
  buildBomUserPrompt,
  ensureImageDataUrl,
  parseJsonFromModelOutput,
} from "./prompts";

const OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export interface OpenRouterModelOption {
  id: string;
  name: string;
  supportsStructuredOutputs: boolean;
}

export const DEFAULT_OPENROUTER_FREE_MODELS: OpenRouterModelOption[] = [
  {
    id: "nvidia/nemotron-3.5-super-vl:free",
    name: "NVIDIA: Nemotron 3.5 Super VL (free)",
    supportsStructuredOutputs: true,
  },
  {
    id: "google/gemma-4-31b-it:free",
    name: "Google: Gemma 4 31B (free)",
    supportsStructuredOutputs: false,
  },
  {
    id: "google/gemma-4-26b-a4b-it:free",
    name: "Google: Gemma 4 26B A4B (free)",
    supportsStructuredOutputs: false,
  },
  {
    id: "particle-ai/particle-1:free",
    name: "Particle AI: Particle-1 (free)",
    supportsStructuredOutputs: true,
  },
  {
    id: "openrouter/free",
    name: "OpenRouter: Free Models Router",
    supportsStructuredOutputs: true,
  },
];

let cachedModels: { expiresAt: number; models: OpenRouterModelOption[] } | null =
  null;

export function getOpenRouterConfig() {
  return {
    envKeyConfigured: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
    configuredModel:
      process.env.OPENROUTER_MODEL?.trim() ||
      "nvidia/nemotron-3.5-super-vl:free",
  };
}

/**
 * Fetches live free vision models from OpenRouter's public catalog,
 * falling back to DEFAULT_OPENROUTER_FREE_MODELS if offline.
 */
export async function fetchOpenRouterFreeVisionModels(): Promise<
  OpenRouterModelOption[]
> {
  if (cachedModels && cachedModels.expiresAt > Date.now()) {
    return cachedModels.models;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 4000);
    const res = await fetch(`${OPENROUTER_BASE_URL}/models`, {
      method: "GET",
      headers: { "User-Agent": "BOM-Data-Extraction/1.0" },
      cache: "no-store",
      signal: controller.signal,
    });
    clearTimeout(timeout);

    if (!res.ok) {
      return DEFAULT_OPENROUTER_FREE_MODELS;
    }

    const payload = (await res.json()) as {
      data?: Array<{
        id?: string;
        name?: string;
        pricing?: { prompt?: string; completion?: string };
        architecture?: {
          input_modalities?: string[];
          output_modalities?: string[];
        };
        supported_parameters?: string[];
      }>;
    };

    const models = (payload.data || [])
      .filter((m) => {
        if (!m.id) return false;
        const inputMods = m.architecture?.input_modalities || [];
        const outputMods = m.architecture?.output_modalities || [];
        const promptZero =
          m.pricing?.prompt === "0" || m.pricing?.prompt === "0.0";
        const completionZero =
          m.pricing?.completion === "0" || m.pricing?.completion === "0.0";
        const isFree = m.id.endsWith(":free") || (promptZero && completionZero);
        const supportsImageIn = inputMods.includes("image");
        const isTextOut =
          outputMods.length === 0 || outputMods.includes("text");
        return isFree && supportsImageIn && isTextOut;
      })
      .map((m) => ({
        id: m.id!,
        name: m.name || m.id!,
        supportsStructuredOutputs: Boolean(
          m.supported_parameters?.includes("structured_outputs"),
        ),
      }));

    if (models.length === 0) {
      return DEFAULT_OPENROUTER_FREE_MODELS;
    }

    // Prioritize known reliable vision OCR models first while preserving live models
    const priorityOrder = new Map(
      DEFAULT_OPENROUTER_FREE_MODELS.map((m, i) => [m.id, i]),
    );
    models.sort((a, b) => {
      const pa = priorityOrder.get(a.id) ?? 999;
      const pb = priorityOrder.get(b.id) ?? 999;
      return pa - pb;
    });

    cachedModels = {
      expiresAt: Date.now() + 5 * 60_000,
      models,
    };
    return models;
  } catch {
    return DEFAULT_OPENROUTER_FREE_MODELS;
  }
}

export interface OpenRouterExtractOptions extends PromptOptions {
  imageBase64: string;
  apiKey?: string;
  model?: string;
}

interface OpenRouterChatResponse {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  error?: { message?: string; code?: number };
}

function extractTextContent(
  content: string | Array<{ type?: string; text?: string }> | undefined,
): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part.type === "text" ? part.text || "" : ""))
      .join("\n")
      .trim();
  }
  return "";
}

async function callOpenRouterOnce({
  apiKey,
  model,
  userPrompt,
  imageDataUrl,
  useStructuredSchema,
  signal,
}: {
  apiKey: string;
  model: string;
  userPrompt: string;
  imageDataUrl: string;
  useStructuredSchema: boolean;
  signal: AbortSignal;
}) {
  const body: Record<string, unknown> = {
    model,
    temperature: 0,
    messages: [
      {
        role: "system",
        content: BOM_EXTRACTION_SYSTEM_PROMPT,
      },
      {
        role: "user",
        content: [
          { type: "text", text: userPrompt },
          { type: "image_url", image_url: { url: imageDataUrl } },
        ],
      },
    ],
  };

  if (useStructuredSchema) {
    body.response_format = {
      type: "json_schema",
      json_schema: {
        name: "bom_extraction",
        strict: true,
        schema: OLLAMA_BOM_JSON_SCHEMA,
      },
    };
  }

  return fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: "POST",
    signal,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer":
        process.env.NEXT_PUBLIC_APP_URL || "http://localhost:3000",
      "X-Title": "BOM PDF to JSON Extractor",
    },
    body: JSON.stringify(body),
  });
}

export async function extractBomWithOpenRouter({
  imageBase64,
  pageNumber = 1,
  totalPages = 1,
  previousTitle,
  apiKey,
  model,
}: OpenRouterExtractOptions): Promise<{
  data: BomDocument;
  model: string;
  durationMs: number;
}> {
  const resolvedKey =
    apiKey?.trim() || process.env.OPENROUTER_API_KEY?.trim() || "";
  if (!resolvedKey) {
    throw new Error(
      "OpenRouter API key is required when using OpenRouter. Enter your key in the UI or set OPENROUTER_API_KEY in .env.local.",
    );
  }

  const resolvedModel =
    model?.trim() || getOpenRouterConfig().configuredModel;
  const imageDataUrl = ensureImageDataUrl(imageBase64);
  const userPrompt = buildBomUserPrompt({
    pageNumber,
    totalPages,
    previousTitle,
  });

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180_000);
  const startedAt = Date.now();

  try {
    let response = await callOpenRouterOnce({
      apiKey: resolvedKey,
      model: resolvedModel,
      userPrompt,
      imageDataUrl,
      useStructuredSchema: true,
      signal: controller.signal,
    });

    // Some free models reject strict json_schema; retry cleanly with prompt-only JSON
    if (response.status === 400 || response.status === 422) {
      response = await callOpenRouterOnce({
        apiKey: resolvedKey,
        model: resolvedModel,
        userPrompt,
        imageDataUrl,
        useStructuredSchema: false,
        signal: controller.signal,
      });
    }

    if (!response.ok) {
      const errText = await response.text().catch(() => "");
      let detail = errText || response.statusText;
      try {
        const parsedErr = JSON.parse(errText) as OpenRouterChatResponse;
        if (parsedErr.error?.message) detail = parsedErr.error.message;
      } catch {
        // Keep raw error text
      }

      if (response.status === 401) {
        throw new Error(`OpenRouter authentication failed: ${detail}`);
      }
      if (response.status === 429) {
        throw new Error(
          `OpenRouter free model "${resolvedModel}" is rate-limited right now. Try another free model or retry shortly. (${detail})`,
        );
      }
      throw new Error(`OpenRouter returned HTTP ${response.status}: ${detail}`);
    }

    const payload = (await response.json()) as OpenRouterChatResponse;
    const rawContent = extractTextContent(
      payload.choices?.[0]?.message?.content,
    );

    if (!rawContent) {
      throw new Error(
        `OpenRouter model "${resolvedModel}" returned an empty response.`,
      );
    }

    const parsedJson = parseJsonFromModelOutput(rawContent);
    const normalized = normalizeBomDocument(parsedJson);

    return {
      data: normalized,
      model: payload.model || resolvedModel,
      durationMs: Date.now() - startedAt,
    };
  } catch (err) {
    if (err instanceof Error && err.name === "AbortError") {
      throw new Error(
        `OpenRouter request timed out after 180s using model "${resolvedModel}".`,
      );
    }
    throw err;
  } finally {
    clearTimeout(timeout);
  }
}

