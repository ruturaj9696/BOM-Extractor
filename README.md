# BOM PDF to Fixed JSON Extractor (Next.js + TypeScript + Ollama / OpenRouter)

Upload Bill of Material (BOM) PDF files or table images and extract structured rows into a **fixed JSON format** using local Ollama (`qwen3-vl:4b-instruct`), with automatic fallback to **OpenRouter free vision models** when Ollama is unavailable.

## Key Features

- **PDF & Image Upload**: Converts PDF pages to high-resolution images directly in the browser via `pdfjs-dist` (no `poppler` or `ghostscript` system dependencies required) and also accepts `.png`, `.jpg`, `.webp` images.
- **Fixed JSON Schema**: Defined in one place ([src/lib/bom-schema.ts](src/lib/bom-schema.ts)) and enforced via structured schema + Zod validation. The JSON format will never drift unless you edit that file.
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
- **Ollama + OpenRouter Free Fallback**:
  - **Auto mode** (default): Uses local Ollama when running and `qwen3-vl:4b-instruct` is installed; automatically falls back to OpenRouter free vision models if Ollama is offline or unavailable.
  - **Local Ollama only**: Forces local Ollama execution.
  - **OpenRouter Free Vision Models**: Lets you select from live OpenRouter `:free` vision models (such as `nvidia/nemotron-3.5-super-vl:free`, `google/gemma-4-31b-it:free`, `google/gemma-4-26b-a4b-it:free`, or `openrouter/free`) using either `OPENROUTER_API_KEY` in `.env.local` or an API key entered in the UI.

## Local Setup

1. Ensure Ollama is running locally with `qwen3-vl:4b-instruct` (or configure `OPENROUTER_API_KEY` in `.env.local` / the UI):
   ```bash
   ollama list
   ```
2. Start the Next.js development server:
   ```bash
   npm run dev
   ```
3. Open `http://localhost:3000`, upload a PDF or BOM image, choose your Vision Provider mode, and click **Extract BOM JSON**.

## Changing the Fixed JSON Format

Edit `BomRowSchema`, `BomDocumentSchema`, and `OLLAMA_BOM_JSON_SCHEMA` in `src/lib/bom-schema.ts`.
