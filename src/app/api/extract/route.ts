import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { BomDocument, BomRow, normalizeBomDocument } from "@/lib/bom-schema";
import { checkOllamaStatus, extractBomFromImage } from "@/lib/ollama";
import {
  extractBomWithOpenRouter,
  getOpenRouterConfig,
} from "@/lib/openrouter";

export const runtime = "nodejs";
export const maxDuration = 300;

const ProviderModeSchema = z.enum(["auto", "ollama", "openrouter"]);
type ProviderMode = z.infer<typeof ProviderModeSchema>;

const ProviderOptionsSchema = z.object({
  provider: ProviderModeSchema.optional().default("auto"),
  openrouterApiKey: z.string().optional(),
  openrouterModel: z.string().optional(),
});

const SingleImageRequestSchema = ProviderOptionsSchema.extend({
  imageBase64: z.string().min(32, "Image payload is required."),
  pageNumber: z.number().int().min(1).optional(),
  totalPages: z.number().int().min(1).optional(),
  previousTitle: z.string().optional(),
});

const MultiImageRequestSchema = ProviderOptionsSchema.extend({
  images: z.array(z.string().min(32)).min(1).max(30),
});

interface PageExtractionResult {
  data: BomDocument;
  model: string;
  durationMs: number;
  provider: "ollama" | "openrouter";
  fallbackUsed: boolean;
  fallbackReason?: string;
}

async function runExtractionWithProvider(params: {
  imageBase64: string;
  pageNumber?: number;
  totalPages?: number;
  previousTitle?: string;
  provider: ProviderMode;
  openrouterApiKey?: string;
  openrouterModel?: string;
}): Promise<PageExtractionResult> {
  const {
    imageBase64,
    pageNumber,
    totalPages,
    previousTitle,
    provider,
    openrouterApiKey,
    openrouterModel,
  } = params;

  const hasOpenRouterKey = Boolean(
    openrouterApiKey?.trim() || getOpenRouterConfig().envKeyConfigured,
  );

  if (provider === "openrouter") {
    const res = await extractBomWithOpenRouter({
      imageBase64,
      pageNumber,
      totalPages,
      previousTitle,
      apiKey: openrouterApiKey,
      model: openrouterModel,
    });
    return {
      ...res,
      provider: "openrouter",
      fallbackUsed: false,
    };
  }

  if (provider === "ollama") {
    const res = await extractBomFromImage({
      imageBase64,
      pageNumber,
      totalPages,
      previousTitle,
    });
    return {
      ...res,
      provider: "ollama",
      fallbackUsed: false,
    };
  }

  // Auto mode: prefer local Ollama when connected and model is pulled,
  // otherwise fall back to OpenRouter free vision models.
  const ollamaStatus = await checkOllamaStatus();
  let ollamaFailureReason: string | undefined;

  if (ollamaStatus.connected && ollamaStatus.modelAvailable) {
    try {
      const res = await extractBomFromImage({
        imageBase64,
        pageNumber,
        totalPages,
        previousTitle,
      });
      return {
        ...res,
        provider: "ollama",
        fallbackUsed: false,
      };
    } catch (err) {
      ollamaFailureReason =
        err instanceof Error ? err.message : "Local Ollama extraction failed.";
    }
  } else if (!ollamaStatus.connected) {
    ollamaFailureReason =
      ollamaStatus.error || "Local Ollama is not reachable.";
  } else {
    ollamaFailureReason = `Ollama model "${ollamaStatus.configuredModel}" is not installed locally.`;
  }

  if (!hasOpenRouterKey) {
    throw new Error(
      `${ollamaFailureReason} OpenRouter fallback is available: enter your OpenRouter API key in the UI (or set OPENROUTER_API_KEY in .env.local) to use free OpenRouter vision models.`,
    );
  }

  const fallbackRes = await extractBomWithOpenRouter({
    imageBase64,
    pageNumber,
    totalPages,
    previousTitle,
    apiKey: openrouterApiKey,
    model: openrouterModel,
  });

  return {
    ...fallbackRes,
    provider: "openrouter",
    fallbackUsed: true,
    fallbackReason: ollamaFailureReason,
  };
}

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") || "";

    // Support direct image file upload via multipart/form-data
    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const file = formData.get("file");
      if (!(file instanceof File)) {
        return NextResponse.json(
          { error: "Missing 'file' field in multipart form data." },
          { status: 400 },
        );
      }

      if (!file.type.startsWith("image/")) {
        return NextResponse.json(
          {
            error:
              "Direct multipart upload to /api/extract accepts image files (PNG/JPEG/WebP). PDF files are rendered per-page in the browser UI before extraction.",
          },
          { status: 400 },
        );
      }

      const providerRaw = formData.get("provider");
      const provider = ProviderModeSchema.safeParse(providerRaw).success
        ? (providerRaw as ProviderMode)
        : "auto";
      const openrouterApiKey =
        typeof formData.get("openrouterApiKey") === "string"
          ? (formData.get("openrouterApiKey") as string)
          : undefined;
      const openrouterModel =
        typeof formData.get("openrouterModel") === "string"
          ? (formData.get("openrouterModel") as string)
          : undefined;

      const arrayBuffer = await file.arrayBuffer();
      const base64 = Buffer.from(arrayBuffer).toString("base64");
      const result = await runExtractionWithProvider({
        imageBase64: base64,
        provider,
        openrouterApiKey,
        openrouterModel,
      });

      return NextResponse.json({
        ...result.data,
        meta: {
          provider: result.provider,
          model: result.model,
          durationMs: result.durationMs,
          pagesProcessed: 1,
          fallbackUsed: result.fallbackUsed,
          fallbackReason: result.fallbackReason,
        },
      });
    }

    const body: unknown = await req.json();

    // Case 1: Single-page image extraction (used by progressive PDF page loop)
    const singleParsed = SingleImageRequestSchema.safeParse(body);
    if (singleParsed.success) {
      const result = await runExtractionWithProvider(singleParsed.data);
      return NextResponse.json({
        ...result.data,
        meta: {
          provider: result.provider,
          model: result.model,
          durationMs: result.durationMs,
          pagesProcessed: 1,
          fallbackUsed: result.fallbackUsed,
          fallbackReason: result.fallbackReason,
        },
      });
    }

    // Case 2: Multi-page batch extraction
    const multiParsed = MultiImageRequestSchema.safeParse(body);
    if (multiParsed.success) {
      const allRows: BomRow[] = [];
      let documentTitle = "";
      let totalDurationMs = 0;
      let usedModel = "";
      let usedProvider: "ollama" | "openrouter" = "ollama";
      let fallbackUsed = false;
      let fallbackReason: string | undefined;

      const totalPages = multiParsed.data.images.length;
      for (let i = 0; i < totalPages; i++) {
        const result = await runExtractionWithProvider({
          imageBase64: multiParsed.data.images[i],
          pageNumber: i + 1,
          totalPages,
          previousTitle: documentTitle || undefined,
          provider: multiParsed.data.provider,
          openrouterApiKey: multiParsed.data.openrouterApiKey,
          openrouterModel: multiParsed.data.openrouterModel,
        });
        if (!documentTitle && result.data.documentTitle) {
          documentTitle = result.data.documentTitle;
        }
        allRows.push(...result.data.items);
        totalDurationMs += result.durationMs;
        usedModel = result.model;
        usedProvider = result.provider;
        fallbackUsed = fallbackUsed || result.fallbackUsed;
        fallbackReason = fallbackReason || result.fallbackReason;
      }

      const merged: BomDocument = normalizeBomDocument({
        documentTitle: documentTitle || "Bill of Material",
        items: allRows,
      });

      return NextResponse.json({
        ...merged,
        meta: {
          provider: usedProvider,
          model: usedModel,
          durationMs: totalDurationMs,
          pagesProcessed: totalPages,
          fallbackUsed,
          fallbackReason,
        },
      });
    }

    return NextResponse.json(
      {
        error:
          "Invalid request payload. Expected { imageBase64 } or { images: string[] }.",
      },
      { status: 400 },
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unexpected extraction error.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
