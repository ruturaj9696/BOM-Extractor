"use client";

import React, { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  FileText,
  Loader2,
  RefreshCw,
  Upload,
} from "lucide-react";
import { BomDocument, BomRow, normalizeBomDocument } from "@/lib/bom-schema";
import { RenderedPage, renderFileToPageImages } from "@/lib/pdf-renderer";

interface OpenRouterModelOption {
  id: string;
  name: string;
  supportsStructuredOutputs: boolean;
}

interface HealthStatus {
  connected: boolean;
  baseUrl: string;
  configuredModel: string;
  modelAvailable: boolean;
  availableModels: string[];
  error?: string;
  openrouter?: {
    envKeyConfigured: boolean;
    configuredModel: string;
    freeVisionModels: OpenRouterModelOption[];
  };
}

interface ExtractMeta {
  provider: "ollama" | "openrouter";
  model: string;
  durationMs: number;
  pagesProcessed: number;
  fallbackUsed?: boolean;
  fallbackReason?: string;
}

type ActiveTab = "table" | "json";
type ProviderMode = "auto" | "ollama" | "openrouter";

const FALLBACK_OPENROUTER_MODELS: OpenRouterModelOption[] = [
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
    id: "openrouter/free",
    name: "OpenRouter: Free Models Router",
    supportsStructuredOutputs: true,
  },
];

export default function BomExtractorClient() {
  const formHeadingId = useId();
  const fileInputId = useId();
  const tableCaptionId = useId();
  const tableTabId = useId();
  const jsonTabId = useId();
  const progressId = useId();
  const apiKeyInputId = useId();
  const apiKeyHintId = useId();
  const openrouterModelId = useId();

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [provider, setProvider] = useState<ProviderMode>("auto");
  const [openrouterApiKey, setOpenrouterApiKey] = useState("");
  const [showApiKey, setShowApiKey] = useState(false);
  const [openrouterModel, setOpenrouterModel] = useState(
    "nvidia/nemotron-3.5-super-vl:free",
  );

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
      if (data.openrouter?.configuredModel) {
        setOpenrouterModel((prev) => prev || data.openrouter!.configuredModel);
      }
    } catch {
      setHealth({
        connected: false,
        baseUrl: "http://127.0.0.1:11434",
        configuredModel: "qwen3-vl:4b-instruct",
        modelAvailable: false,
        availableModels: [],
        error: "Unable to reach /api/health.",
        openrouter: {
          envKeyConfigured: false,
          configuredModel: "nvidia/nemotron-3.5-super-vl:free",
          freeVisionModels: FALLBACK_OPENROUTER_MODELS,
        },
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
        `Ready: ${pages.length} page${pages.length === 1 ? "" : "s"} loaded. Click "Extract BOM JSON" to run extraction.`,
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

    const hasOpenRouterKey = Boolean(
      openrouterApiKey.trim() || health?.openrouter?.envKeyConfigured,
    );
    if (provider === "openrouter" && !hasOpenRouterKey) {
      setErrorMessage(
        "Enter an OpenRouter API key (or set OPENROUTER_API_KEY in .env.local) to use OpenRouter free models.",
      );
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
      let usedProvider: "ollama" | "openrouter" =
        provider === "openrouter" ? "openrouter" : "ollama";
      let modelName =
        provider === "openrouter"
          ? openrouterModel
          : health?.configuredModel || "qwen3-vl:4b-instruct";
      let fallbackUsed = false;
      let fallbackReason: string | undefined;

      for (let i = 0; i < pages.length; i++) {
        const page = pages[i];
        setStatusMessage(
          `Extracting page ${i + 1} of ${pages.length} (${provider === "auto" ? "Auto: Ollama -> OpenRouter" : provider})...`,
        );

        const response = await fetch("/api/extract", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            imageBase64: page.dataUrl,
            pageNumber: i + 1,
            totalPages: pages.length,
            previousTitle: documentTitle || undefined,
            provider,
            openrouterApiKey: openrouterApiKey.trim() || undefined,
            openrouterModel,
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
          if (payload.meta.provider) usedProvider = payload.meta.provider;
          if (payload.meta.fallbackUsed) fallbackUsed = true;
          if (payload.meta.fallbackReason) {
            fallbackReason = payload.meta.fallbackReason;
          }
        }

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
        provider: usedProvider,
        model: modelName,
        durationMs: totalDurationMs,
        pagesProcessed: pages.length,
        fallbackUsed,
        fallbackReason,
      });
      setPhase("done");
      setStatusMessage(
        `Extracted ${finalDocument.items.length} row${finalDocument.items.length === 1 ? "" : "s"} across ${pages.length} page${pages.length === 1 ? "" : "s"} using ${usedProvider === "openrouter" ? "OpenRouter" : "Ollama"} (${modelName}).`,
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
  const freeModels =
    health?.openrouter?.freeVisionModels &&
    health.openrouter.freeVisionModels.length > 0
      ? health.openrouter.freeVisionModels
      : FALLBACK_OPENROUTER_MODELS;

  const ollamaReady = Boolean(health?.connected && health?.modelAvailable);
  const openrouterKeyReady = Boolean(
    openrouterApiKey.trim() || health?.openrouter?.envKeyConfigured,
  );

  const ollamaPillState = !health
    ? "warn"
    : ollamaReady
      ? "ok"
      : health.connected
        ? "warn"
        : "error";

  const openrouterPillState = openrouterKeyReady ? "ok" : "warn";

  return (
    <main className="app-shell">
      <header className="app-header">
        <div>
          <h1 className="app-title">BOM PDF to Fixed JSON Extractor</h1>
          <p className="app-subtitle">
            Upload a Bill of Material PDF or scanned table image. Columns are
            normalized automatically to fixed JSON keys (<code>no</code>,{" "}
            <code>item</code>, <code>make</code>, <code>description</code>)
            using local Ollama with automatic fallback to OpenRouter free
            vision models.
          </p>
        </div>

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <div className="status-pill" data-state={ollamaPillState}>
            <span className="status-dot" aria-hidden="true" />
            {!health && "Checking Ollama..."}
            {health && ollamaReady && (
              <span>Ollama Ready: {health.configuredModel}</span>
            )}
            {health && health.connected && !health.modelAvailable && (
              <span>Ollama Missing: {health.configuredModel}</span>
            )}
            {health && !health.connected && <span>Ollama Offline</span>}
          </div>

          <div className="status-pill" data-state={openrouterPillState}>
            <span className="status-dot" aria-hidden="true" />
            {openrouterKeyReady
              ? "OpenRouter Fallback Ready"
              : "OpenRouter Key Not Set"}
          </div>

          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => void refreshHealth()}
            aria-label="Refresh provider status"
            title="Refresh provider status"
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>

      <div className="workspace-grid">
        {/* Left Column: Upload Form, Provider Settings & PDF Page Preview */}
        <section className="card" aria-labelledby={formHeadingId}>
          <h2 id={formHeadingId} className="card-title">
            1. Upload Document &amp; Provider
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

            <fieldset className="provider-fieldset">
              <legend>Vision Provider</legend>
              <div className="radio-group">
                <label className="radio-option">
                  <input
                    type="radio"
                    name="providerMode"
                    value="auto"
                    checked={provider === "auto"}
                    onChange={() => setProvider("auto")}
                  />
                  <span>
                    Auto (Local Ollama, fallback to OpenRouter free models)
                  </span>
                </label>

                <label className="radio-option">
                  <input
                    type="radio"
                    name="providerMode"
                    value="ollama"
                    checked={provider === "ollama"}
                    onChange={() => setProvider("ollama")}
                  />
                  <span>
                    Local Ollama only (
                    {health?.configuredModel || "qwen3-vl:4b-instruct"})
                  </span>
                </label>

                <label className="radio-option">
                  <input
                    type="radio"
                    name="providerMode"
                    value="openrouter"
                    checked={provider === "openrouter"}
                    onChange={() => setProvider("openrouter")}
                  />
                  <span>OpenRouter Free Vision Models</span>
                </label>
              </div>

              {provider !== "ollama" && (
                <div className="openrouter-fields">
                  <div className="field-group">
                    <label htmlFor={openrouterModelId} className="field-label">
                      OpenRouter Free Vision Model
                    </label>
                    <select
                      id={openrouterModelId}
                      name="openrouterModel"
                      className="select-input"
                      value={openrouterModel}
                      onChange={(e) => setOpenrouterModel(e.target.value)}
                    >
                      {freeModels.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name} ({m.id})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="field-group">
                    <label htmlFor={apiKeyInputId} className="field-label">
                      OpenRouter API Key{" "}
                      {health?.openrouter?.envKeyConfigured
                        ? "(Optional — configured in .env.local)"
                        : "(Required for OpenRouter)"}
                    </label>
                    <div className="password-row">
                      <input
                        id={apiKeyInputId}
                        name="openrouterApiKey"
                        type={showApiKey ? "text" : "password"}
                        className="text-input"
                        value={openrouterApiKey}
                        onChange={(e) => setOpenrouterApiKey(e.target.value)}
                        placeholder={
                          health?.openrouter?.envKeyConfigured
                            ? "Using OPENROUTER_API_KEY from .env.local"
                            : "sk-or-v1-..."
                        }
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-describedby={apiKeyHintId}
                      />
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        aria-pressed={showApiKey}
                        aria-label={
                          showApiKey
                            ? "Hide OpenRouter API key"
                            : "Show OpenRouter API key"
                        }
                        onClick={() => setShowApiKey((prev) => !prev)}
                      >
                        {showApiKey ? (
                          <EyeOff size={16} aria-hidden="true" />
                        ) : (
                          <Eye size={16} aria-hidden="true" />
                        )}
                      </button>
                    </div>
                    <span id={apiKeyHintId} className="field-hint">
                      Used only when OpenRouter runs (in OpenRouter mode or when
                      local Ollama is unavailable in Auto mode).
                    </span>
                  </div>
                </div>
              )}
            </fieldset>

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

            {extractMeta?.fallbackUsed && (
              <div className="alert alert-warn">
                Local Ollama was unavailable ({extractMeta.fallbackReason}).
                Automatically fell back to OpenRouter ({extractMeta.model}).
              </div>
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
                          ({result.items.length} rows &bull;{" "}
                          {extractMeta.provider === "openrouter"
                            ? "OpenRouter"
                            : "Ollama"}
                          : {extractMeta.model} &bull;{" "}
                          {(extractMeta.durationMs / 1000).toFixed(1)}s)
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
