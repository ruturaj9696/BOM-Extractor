import {
  BomDocument,
  OLLAMA_BOM_JSON_SCHEMA,
  normalizeBomDocument,
} from "./bom-schema";
import {
  BOM_EXTRACTION_SYSTEM_PROMPT,
  PromptOptions,
  buildBomUserPrompt,
  parseJsonFromModelOutput,
  stripDataUrlPrefix,
} from "./prompts";

export function getOllamaConfig() {
  return {
    baseUrl: (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(
      /\/+$/,
      "",
    ),
    model: process.env.OLLAMA_MODEL || "qwen3-vl:4b-instruct",
  };
}

export interface ExtractPageOptions extends PromptOptions {
  imageBase64: string;
}

interface OllamaChatResponse {
  model?: string;
  message?: {
    role?: string;
    content?: string;
  };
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
  const userPrompt = buildBomUserPrompt({
    pageNumber,
    totalPages,
    previousTitle,
  });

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
            content: BOM_EXTRACTION_SYSTEM_PROMPT,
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

    const parsedJson = parseJsonFromModelOutput(rawContent);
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
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${baseUrl}/api/tags`, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    clearTimeout(timeout);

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
