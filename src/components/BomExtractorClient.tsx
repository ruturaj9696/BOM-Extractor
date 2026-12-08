"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  FileText,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { BomDocument, BomRow, normalizeBomDocument } from "@/lib/bom-schema";
import { RenderedPage, renderFileToPageImages } from "@/lib/pdf-renderer";

interface HealthStatus {
  connected: boolean;
  baseUrl: string;
  configuredModel: string;
  modelAvailable: boolean;
  availableModels: string[];
  error?: string;
}

interface ExtractMeta {
  model: string;
  durationMs: number;
  pagesProcessed: number;
}

type ActiveTab = "table" | "json";

export default function BomExtractorClient() {
  const formHeadingId = useId();
  const fileInputId = useId();
  const tableCaptionId = useId();
  const tableTabId = useId();
  const jsonTabId = useId();
  const progressId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [renderedPages, setRenderedPages] = useState<RenderedPage[]>([]);
  const [activePageIndex, setActivePageIndex] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const [phase, setPhase] = useState<
    "idle" | "rendering" | "extracting" | "done" | "error"
  >("idle");
  const [progressValue, setProgressValue] = useState<number | undefined>(
    undefined,
  );
  const [progressMax, setProgressMax] = useState<number>(1);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");

  const [result, setResult] = useState<BomDocument | null>(null);
  const [extractMeta, setExtractMeta] = useState<ExtractMeta | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>("table");
  const [copied, setCopied] = useState(false);

  async function refreshHealth() {
    try {
      const res = await fetch("/api/health", { cache: "no-store" });
      const data = (await res.json()) as HealthStatus;
      setHealth(data);
    } catch {
      setHealth({
        connected: false,
        baseUrl: "http://127.0.0.1:11434",
        configuredModel: "qwen3-vl:4b-instruct",
        modelAvailable: false,
        availableModels: [],
        error: "Unable to reach /api/health.",
      });
    }
  }

  useEffect(() => {
    void refreshHealth();
  }, []);

  async function handleFileSelected(file: File | null) {
    if (!file) return;
    setSelectedFile(file);
    setErrorMessage("");
    setResult(null);
    setExtractMeta(null);
    setActivePageIndex(0);
    setPhase("rendering");
    setProgressValue(undefined);
    setStatusMessage(`Rendering "${file.name}" for preview and OCR...`);

    try {
      const pages = await renderFileToPageImages(file, (done, total) => {
        setProgressMax(total);
        setProgressValue(done);
        setStatusMessage(`Rendered page ${done} of ${total}...`);
      });
      setRenderedPages(pages);
      setPhase("idle");
      setProgressValue(undefined);
      setStatusMessage(
        `Ready: ${pages.length} page${pages.length === 1 ? "" : "s"} loaded. Click "Extract BOM JSON" to run local Ollama.`,
      );
    } catch (err) {
      setRenderedPages([]);
      setPhase("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to load the file.",
      );
      setStatusMessage("");
    }
  }

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage("Please select a PDF or image file first.");
      fileInputRef.current?.focus();
      return;
    }

    setErrorMessage("");
    setResult(null);
    setExtractMeta(null);

    try {
      let pages = renderedPages;
      if (pages.length === 0) {
        setPhase("rendering");
        setProgressValue(undefined);
        setStatusMessage("Rendering PDF pages...");
        pages = await renderFileToPageImages(selectedFile);
        setRenderedPages(pages);
      }

      setPhase("extracting");
      setProgressMax(pages.length);
      setProgressValue(0);

      const mergedRows: BomRow[] = [];
      let documentTitle = "";
      let totalDurationMs = 0;
      let modelName = health?.configuredModel || "qwen3-vl:4b-instruct";

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        setStatusMessage(
          `Extracting page ${i + 1} of ${pages.length} with local Ollama (${modelName})...`,
        );

        const response = await fetch("/api/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: page.dataUrl,
            pageNumber: i + 1,
            totalPages: pages.length,
            previousTitle: documentTitle || undefined,
          }),
        });

        const payload = await response.json();
        if (!response.ok) {
          throw new Error(
            payload?.error || `Extraction failed on page ${i + 1}.`,
          );
        }

        const pageDoc = normalizeBomDocument(payload);
        if (!documentTitle && pageDoc.documentTitle) {
          documentTitle = pageDoc.documentTitle;
        }
        mergedRows.push(...pageDoc.items);

        if (payload.meta) {
          totalDurationMs += Number(payload.meta.durationMs || 0);
          if (payload.meta.model) modelName = payload.meta.model;
        }

        // Show progressive results after each page finishes
        setResult(
          normalizeBomDocument({
            documentTitle: documentTitle || "Bill of Material",
            items: mergedRows,
          }),
        );
        setProgressValue(i + 1);
      }

      const finalDocument = normalizeBomDocument({
        documentTitle: documentTitle || "Bill of Material",
        items: mergedRows,
      });

      setResult(finalDocument);
      setExtractMeta({
        model: modelName,
        durationMs: totalDurationMs,
        pagesProcessed: pages.length,
      });
      setPhase("done");
      setStatusMessage(
        `Extracted ${finalDocument.items.length} row${finalDocument.items.length === 1 ? "" : "s"} across ${pages.length} page${pages.length === 1 ? "" : "s"}.`,
      );
    } catch (err) {
      setPhase("error");
      setErrorMessage(
        err instanceof Error ? err.message : "Extraction failed.",
      );
      setStatusMessage("");
    }
  }

  function handleClear() {
    setSelectedFile(null);
    setRenderedPages([]);
    setActivePageIndex(0);
    setResult(null);
    setExtractMeta(null);
    setPhase("idle");
    setErrorMessage("");
    setStatusMessage("");
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  }

  async function handleCopyJson() {
    if (!result) return;
    await navigator.clipboard.writeText(JSON.stringify(result, null, 2));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  function handleDownloadJson() {
    if (!result) return;
    const blob = new Blob([JSON.stringify(result, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    const baseName =
      selectedFile?.name.replace(/\.[^.]+$/, "") || "bom-extracted";
    link.href = url;
    link.download = `${baseName}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleTabKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault();
      setActiveTab((prev) => (prev === "table" ? "json" : "table"));
    }
  }

  const isBusy = phase === "rendering" || phase === "extracting";
  const activePage = renderedPages[activePageIndex];
  const formattedJson = result ? JSON.stringify(result, null, 2) : "";

  const healthState = !health
    ? "warn"
    : health.connected && health.modelAvailable
      ? "ok"
      : health.connected
        ? "warn"
        : "error";

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">BOM PDF to Fixed JSON Extractor</h1>
          <p className="app-subtitle">
            Upload a Bill of Material PDF or scanned table image. Columns are
            normalized automatically to fixed JSON keys (<code>no</code>,{" "}
            <code>item</code>, <code>make</code>, <code>description</code>)
            regardless of column order or header names, powered by local Ollama.
          </p>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <div className="status-pill" data-state={healthState}>
            <span className="status-dot" aria-hidden="true" />
            {!health && "Checking Ollama..."}
            {health && health.connected && health.modelAvailable && (
              <span>Ollama Ready: {health.configuredModel}</span>
            )}
            {health && health.connected && !health.modelAvailable && (
              <span>Model missing: {health.configuredModel}</span>
            )}
            {health && !health.connected && <span>Ollama Offline</span>}
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void refreshHealth()}
            aria-label="Refresh Ollama status"
            title="Refresh Ollama status"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="workspace-grid">
        {/* Left Column: Upload Form & PDF Page Preview */}
        <section className="card" aria-labelledby={formHeadingId}>
          <h2 id={formHeadingId} className="card-title">
            1. Upload Document
          </h2>

          <form
            className="upload-form"
            aria-labelledby={formHeadingId}
            onSubmit={handleSubmit}
          >
            <label
              htmlFor={fileInputId}
              className="dropzone"
              data-dragging={isDragging ? "true" : "false"}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                const dropped = e.dataTransfer.files?.[0] || null;
                void handleFileSelected(dropped);
              }}
            >
              <Upload size={26} aria-hidden="true" />
              <span className="dropzone-title">
                Drop PDF or table image here, or click to browse
              </span>
              <span className="dropzone-hint">
                Supports .pdf (scanned or digital), .png, .jpg, .webp
              </span>
              <input
                ref={fileInputRef}
                id={fileInputId}
                name="bomFile"
                type="file"
                accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
                className="visually-hidden"
                onChange={(e) =>
                  void handleFileSelected(e.target.files?.[0] || null)
                }
              />
            </label>

            {selectedFile && (
              <div className="file-meta">
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: "0.5rem",
                    minWidth: 0,
                  }}
                >
                  <FileText size={16} aria-hidden="true" />
                  <span className="file-name">{selectedFile.name}</span>
                </div>
                <span style={{ color: "var(--text-muted)", flexShrink: 0 }}>
                  {(selectedFile.size / 1024).toFixed(1)} KB
                </span>
              </div>
            )}

            <div className="actions-row">
              <button
                type="submit"
                className="btn btn-primary"
                disabled={isBusy}
              >
                {isBusy ? (
                  <>
                    <Loader2 size={17} aria-hidden="true" />
                    Extracting...
                  </>
                ) : (
                  "Extract BOM JSON"
                )}
              </button>

              {selectedFile && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isBusy}
                  onClick={handleClear}
                >
                  Clear
                </button>
              )}
            </div>

            {isBusy && (
              <div className="progress-group">
                <label htmlFor={progressId} className="progress-label">
                  <span>{statusMessage || "Processing..."}</span>
                  {progressValue !== undefined && (
                    <span>
                      {progressValue}/{progressMax}
                    </span>
                  )}
                </label>
                <progress
                  id={progressId}
                  className="extract-progress"
                  max={progressMax}
                  {...(progressValue !== undefined
                    ? { value: progressValue }
                    : {})}
                />
              </div>
            )}

            <div role="status" aria-live="polite" className="visually-hidden">
              {statusMessage}
            </div>

            {!isBusy && statusMessage && !errorMessage && (
              <div className="alert alert-info">{statusMessage}</div>
            )}

            {errorMessage && (
              <div className="alert alert-error" role="alert">
                {errorMessage}
              </div>
            )}
          </form>

          {renderedPages.length > 0 && activePage && (
            <div className="preview-strip">
              <div className="preview-header">
                <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>
                  Page Preview ({activePage.pageNumber}/{renderedPages.length})
                </span>
                {renderedPages.length > 1 && (
                  <div className="page-pills" aria-label="PDF pages">
                    {renderedPages.map((p, idx) => (
                      <button
                        key={p.pageNumber}
                        type="button"
                        className="page-pill"
                        aria-pressed={idx === activePageIndex}
                        onClick={() => setActivePageIndex(idx)}
                      >
                        P{p.pageNumber}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="preview-image-frame">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={activePage.dataUrl}
                  alt={`Preview of page ${activePage.pageNumber} of ${selectedFile?.name || "document"}`}
                />
              </div>
            </div>
          )}
        </section>

        {/* Right Column: Fixed-Schema Extracted Output */}
        <section className="card" aria-label="Extracted BOM Output">
          <div className="output-header">
            <div>
              <h2 className="card-title" style={{ marginBottom: "0.25rem" }}>
                2. Extracted Output
              </h2>
              <span className="schema-badge">
                Fixed Schema: items[].&#123;no, item, make, description&#125;
              </span>
            </div>

            {result && (
              <div className="actions-row">
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => void handleCopyJson()}
                >
                  {copied ? (
                    <>
                      <Check size={15} aria-hidden="true" />
                      Copied
                    </>
                  ) : (
                    <>
                      <Copy size={15} aria-hidden="true" />
                      Copy JSON
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={handleDownloadJson}
                >
                  <Download size={15} aria-hidden="true" />
                  Download .json
                </button>
              </div>
            )}
          </div>

          <div
            role="tablist"
            aria-label="Output format view"
            className="tablist"
            onKeyDown={handleTabKeyDown}
          >
            <button
              type="button"
              id={tableTabId}
              role="tab"
              aria-selected={activeTab === "table"}
              tabIndex={activeTab === "table" ? 0 : -1}
              className="tab-btn"
              onClick={() => setActiveTab("table")}
            >
              Normalized Table {result ? `(${result.items.length})` : ""}
            </button>
            <button
              type="button"
              id={jsonTabId}
              role="tab"
              aria-selected={activeTab === "json"}
              tabIndex={activeTab === "json" ? 0 : -1}
              className="tab-btn"
              onClick={() => setActiveTab("json")}
            >
              Fixed JSON
            </button>
          </div>

          {!result ? (
            <div className="empty-state">
              <strong>No extracted data yet</strong>
              <p>
                Upload a Bill of Material PDF or image and click{" "}
                <strong>Extract BOM JSON</strong>. Even if columns are reordered
                or renamed (e.g. Material / Brand / Specs), the output JSON
                keeps fixed keys: <code>item</code>, <code>make</code>,{" "}
                <code>description</code>.
              </p>
            </div>
          ) : (
            <>
              <div
                role="tabpanel"
                aria-labelledby={tableTabId}
                hidden={activeTab !== "table"}
              >
                <div
                  tabIndex={0}
                  role="region"
                  aria-labelledby={tableCaptionId}
                  className="table-wrapper"
                >
                  <table className="bom-table">
                    <caption id={tableCaptionId}>
                      {result.documentTitle || "Bill of Material"}
                      {extractMeta && (
                        <span
                          style={{
                            marginLeft: "0.75rem",
                            fontWeight: 400,
                            fontSize: "0.82rem",
                            color: "var(--text-muted)",
                          }}
                        >
                          ({result.items.length} rows &bull; {extractMeta.model}{" "}
                          &bull; {(extractMeta.durationMs / 1000).toFixed(1)}s)
                        </span>
                      )}
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">No</th>
                        <th scope="col">Item</th>
                        <th scope="col">Make</th>
                        <th scope="col">Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.items.map((row, index) => (
                        <tr key={`${row.no ?? "x"}-${index}`}>
                          <th scope="row" className="mono">
                            {row.no ?? index + 1}
                          </th>
                          <td data-label="Item">{row.item}</td>
                          <td data-label="Make">{row.make}</td>
                          <td data-label="Description" className="mono">
                            {row.description}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div
                role="tabpanel"
                aria-labelledby={jsonTabId}
                hidden={activeTab !== "json"}
                tabIndex={activeTab === "json" ? 0 : undefined}
              >
                <pre className="json-viewer">
                  <code>{formattedJson}</code>
                </pre>
              </div>
            </>
          )}
        </section>
      </div>
    </main>
  );
}

