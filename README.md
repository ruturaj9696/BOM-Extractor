# BOM PDF to Fixed JSON Extractor (Next.js + TypeScript + Local Ollama)

Upload Bill of Material (BOM) PDF files or table images and extract structured rows into a **fixed JSON format** using a local Ollama vision model (`qwen3-vl:4b-instruct`).

## Key Features

- **PDF & Image Upload**: Converts PDF pages to high-resolution images directly in the browser via `pdfjs-dist` (no `poppler` or `ghostscript` system dependencies required) and also accepts `.png`, `.jpg`, `.webp` images.
- **Fixed JSON Schema**: Defined in one place ([src/lib/bom-schema.ts](src/lib/bom-schema.ts)) and enforced via both Ollama's structured `format` JSON Schema and Zod validation. The JSON format will never drift unless you edit that file.
- **Column Position & Header Name Invariance**: Even if columns are reordered (e.g., `MAKE` before `ITEM`) or renamed (e.g., `Material` / `Particulars`, `Brand` / `Vendor`, `Specs` / `Rating`), extracted rows are normalized into:
  ```json
  {
    "documentTitle": "Bill of Material",
    "items": [
      {
        "no": 1,
        "item": "SOLID PRESS BOARD",
        "make": "SENAPATHY WHITELEY",
        "description": "1.5mm/3mm"
      }
    ]
  }
  ```

## Local Setup

1. Ensure Ollama is running locally with `qwen3-vl:4b-instruct`:
   ```bash
   ollama list
   ```
2. Start the Next.js development server:
   ```bash
   npm run dev
   ```
3. Open `http://localhost:3000`, upload a PDF or BOM image, and click **Extract BOM JSON**.

## Changing the Fixed JSON Format

Edit `BomRowSchema`, `BomDocumentSchema`, and `OLLAMA_BOM_JSON_SCHEMA` in `src/lib/bom-schema.ts`.

