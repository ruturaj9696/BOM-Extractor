import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { BomDocument, BomRow, normalizeBomDocument } from "@/lib/bom-schema";
import { extractBomFromImage } from "@/lib/ollama";

export const runtime = "nodejs";
export const maxDuration = 300;

const SingleImageRequestSchema = z.object({
  imageBase64: z.string().min(32, "Image payload is required."),
  pageNumber: z.number().int().min(1).optional(),
  totalPages: z.number().int().min(1).optional(),
  previousTitle: z.string().optional(),
});

const MultiImageRequestSchema = z.object({
  images: z.array(z.string().min(32)).min(1).max(30),
});

export async function POST(req: NextRequest) {
  try {
    const contentType = req.headers.get("content-type") || "";

    // Support direct image file upload via multipart/form-data as well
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

      const arrayBuffer = await file.arrayBuffer();
      const base64 = Buffer.from(arrayBuffer).toString("base64");
      const result = await extractBomFromImage({ imageBase64: base64 });

      return NextResponse.json({
        ...result.data,
        meta: {
          model: result.model,
          durationMs: result.durationMs,
          pagesProcessed: 1,
        },
      });
    }

    const body: unknown = await req.json();

    // Case 1: Single-page image extraction (used by progressive PDF page loop)
    const singleParsed = SingleImageRequestSchema.safeParse(body);
    if (singleParsed.success) {
      const result = await extractBomFromImage(singleParsed.data);
      return NextResponse.json({
        ...result.data,
        meta: {
          model: result.model,
          durationMs: result.durationMs,
          pagesProcessed: 1,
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

      const totalPages = multiParsed.data.images.length;
      for (let i = 0; i < totalPages; i++) {
        const result = await extractBomFromImage({
          imageBase64: multiParsed.data.images[i],
          pageNumber: i + 1,
          totalPages,
          previousTitle: documentTitle || undefined,
        });
        if (!documentTitle && result.data.documentTitle) {
          documentTitle = result.data.documentTitle;
        }
        allRows.push(...result.data.items);
        totalDurationMs += result.durationMs;
        usedModel = result.model;
      }

      const merged: BomDocument = normalizeBomDocument({
        documentTitle: documentTitle || "Bill of Material",
        items: allRows,
      });

      return NextResponse.json({
        ...merged,
        meta: {
          model: usedModel,
          durationMs: totalDurationMs,
          pagesProcessed: totalPages,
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

