export interface RenderedPage {
  pageNumber: number;
  dataUrl: string;
  width: number;
  height: number;
}

const MAX_DIMENSION_PX = 2200;
const BASE_PDF_SCALE = 2.25;

/**
 * Converts an uploaded PDF or image file into high-resolution PNG data URLs
 * entirely in the browser (no OS binaries like poppler/ghostscript required).
 */
export async function renderFileToPageImages(
  file: File,
  onPageRendered?: (rendered: number, total: number) => void,
): Promise<RenderedPage[]> {
  if (file.type.startsWith("image/")) {
    const dataUrl = await readFileAsDataUrl(file);
    const dimensions = await getImageDimensions(dataUrl);
    onPageRendered?.(1, 1);
    return [
      {
        pageNumber: 1,
        dataUrl,
        width: dimensions.width,
        height: dimensions.height,
      },
    ];
  }

  const isPdf =
    file.type === "application/pdf" ||
    file.name.toLowerCase().endsWith(".pdf");

  if (!isPdf) {
    throw new Error(
      "Unsupported file type. Please upload a PDF (.pdf) or an image (.png, .jpg, .webp).",
    );
  }

  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";

  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
  const pdf = await loadingTask.promise;

  const pages: RenderedPage[] = [];
  const totalPages = pdf.numPages;

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    const page = await pdf.getPage(pageNum);
    const unscaledViewport = page.getViewport({ scale: 1 });
    const maxUnscaled = Math.max(
      unscaledViewport.width,
      unscaledViewport.height,
    );
    const scale = Math.min(
      BASE_PDF_SCALE,
      MAX_DIMENSION_PX / Math.max(1, maxUnscaled),
    );

    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const context = canvas.getContext("2d");
    if (!context) {
      throw new Error("Could not acquire 2D canvas context for PDF rendering.");
    }

    // Fill white background so transparent PDFs stay legible for vision OCR
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: context,
      viewport,
      canvas,
    }).promise;

    const dataUrl = canvas.toDataURL("image/png");
    pages.push({
      pageNumber: pageNum,
      dataUrl,
      width: canvas.width,
      height: canvas.height,
    });

    onPageRendered?.(pageNum, totalPages);
  }

  return pages;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") {
        resolve(reader.result);
      } else {
        reject(new Error("Failed to read file as data URL."));
      }
    };
    reader.onerror = () => reject(new Error("Failed to read uploaded file."));
    reader.readAsDataURL(file);
  });
}

function getImageDimensions(
  dataUrl: string,
): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () =>
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = dataUrl;
  });
}

