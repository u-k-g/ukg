import { DPI } from "./types.ts";
import type { RgbaImage } from "./types.ts";

export interface LoadedPdf {
  readonly pageCount: number;
  renderPage(pageNumber: number, dpi?: number): Promise<RgbaImage>;
  destroy(): Promise<void>;
}

export function parsePageSelection(
  spec: string,
  totalPages: number,
): { pages: number[]; error: string | null } {
  if (totalPages < 1) {
    return { pages: [], error: "PDF has no pages." };
  }

  const trimmed = spec.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "all") {
    return {
      pages: Array.from({ length: totalPages }, (_, index) => index + 1),
      error: null,
    };
  }

  const pages: number[] = [];
  const seen = new Set<number>();
  const pageWord = totalPages === 1 ? "page" : "pages";

  const addPage = (page: number) => {
    if (!seen.has(page)) {
      seen.add(page);
      pages.push(page);
    }
  };

  for (const rawToken of trimmed.split(",")) {
    const token = rawToken.trim();
    if (token === "") {
      return { pages: [], error: `Invalid page list: empty entry in "${spec.trim()}".` };
    }

    if (/^\d+$/.test(token)) {
      const page = Number(token);
      if (!Number.isSafeInteger(page) || page < 1) {
        return { pages: [], error: `Page numbers start at 1 (got "${token}").` };
      }
      if (page > totalPages) {
        return {
          pages: [],
          error: `Page ${page} is out of range; this PDF has ${totalPages} ${pageWord}.`,
        };
      }
      addPage(page);
      continue;
    }

    const range = /^(\d+)\s*-\s*(\d+)$/.exec(token);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) {
        return { pages: [], error: `Page numbers start at 1 (got "${token}").` };
      }
      if (start > end) {
        return {
          pages: [],
          error: `Page range "${token}" is reversed; start must not be greater than end.`,
        };
      }
      if (end > totalPages) {
        return {
          pages: [],
          error: `Page range "${token}" is out of range; this PDF has ${totalPages} ${pageWord}.`,
        };
      }
      for (let page = start; page <= end; page++) addPage(page);
      continue;
    }

    if (/^-\d+$/.test(token)) {
      return { pages: [], error: `Page numbers start at 1; "${token}" is not valid.` };
    }

    return {
      pages: [],
      error: `Invalid page "${token}". Use page numbers or ranges like "3-5", or "all".`,
    };
  }

  return { pages, error: null };
}

type PdfJsModule = typeof import("pdfjs-dist");

let pdfJsPromise: Promise<PdfJsModule> | null = null;

async function ensurePdfJs(): Promise<PdfJsModule> {
  if (!pdfJsPromise) {
    pdfJsPromise = (async () => {
      const pdfjs = await import("pdfjs-dist");
      const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    })().catch((error) => {
      pdfJsPromise = null;
      throw error;
    });
  }
  return pdfJsPromise;
}

export async function loadPdfBytes(bytes: ArrayBuffer | Uint8Array): Promise<LoadedPdf> {
  const pdfjs = await ensurePdfJs();
  const data = new Uint8Array(bytes).slice();
  const loadingTask = pdfjs.getDocument({ data });
  let doc;
  try {
    doc = await loadingTask.promise;
  } catch (error) {
    try {
      await loadingTask.destroy();
    } catch {
      /* ignore cleanup failure */
    }
    throw error;
  }

  const pageCount = doc.numPages;
  let destroyed = false;

  const renderPage = async (pageNumber: number, dpi = DPI): Promise<RgbaImage> => {
    if (destroyed) throw new Error("PDF document has been closed.");
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) {
      throw new RangeError(`Page ${pageNumber} is out of range (1-${pageCount}).`);
    }
    if (!Number.isFinite(dpi) || dpi <= 0) {
      throw new RangeError(`Invalid DPI: ${dpi}.`);
    }
    const page = await doc.getPage(pageNumber);
    try {
      const scale = dpi / 72;
      const viewport = page.getViewport({ scale });
      const width = Math.max(1, Math.ceil(viewport.width));
      const height = Math.max(1, Math.ceil(viewport.height));
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Could not create a 2D canvas context to render the PDF.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      await page.render({ canvas, viewport, background: "#ffffff" }).promise;
      const image = context.getImageData(0, 0, width, height);
      return { width, height, data: image.data };
    } finally {
      page.cleanup();
    }
  };

  const destroy = async (): Promise<void> => {
    if (destroyed) return;
    destroyed = true;
    await loadingTask.destroy();
  };

  return { pageCount, renderPage, destroy };
}
