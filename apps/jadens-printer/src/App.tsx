import {
  For,
  Show,
  batch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js";
import {
  DPI,
  type DuplicateSummary,
  type FileKind,
  type PlacedBitmap,
  type PrintRecord,
  type PrinterTransport,
  type RgbaImage,
  type Settings,
  type Unit,
} from "./types.ts";
import {
  LABEL_PRESETS,
  choices,
  convertUnitSettings,
  defaults,
  errorMessage,
  loadSettings,
  normalizeOptions,
  numericLimits,
  saveSettings,
} from "./settings.ts";
import { buildTestPrintJob, buildTsplJob, formatTsplPreview } from "./protocol.ts";
import { bitmapToThumbnailDataUrl, loadImageFile, rasterizeRgbaToBitmap } from "./raster.ts";
import {
  PrintWorkflowController,
  createDefaultHistoryStore,
  formatPrintedTimestamp,
  sha256Hex,
  type LoadedDocMeta,
  type NewPrintRecord,
} from "./history.ts";
import {
  PageSendError,
  formatTransportError,
  hasWebSerial,
  hasWebUsb,
  requestBluetoothSerialTransport,
  requestUsbTransport,
  sendPageJobs,
  type PageJob,
} from "./transport.ts";
import { loadPdfBytes, parsePageSelection, type LoadedPdf } from "./pdf.ts";
import Preview from "./components/Preview.tsx";
import DuplicateDialog from "./components/DuplicateDialog.tsx";
import HistoryPanel from "./components/HistoryPanel.tsx";

const inputClass =
  "w-full rounded border border-border bg-paper px-2 py-1 text-sm text-ink focus:outline-none focus:ring-2 focus:ring-ink/30 disabled:cursor-not-allowed disabled:opacity-50";
const selectClass = inputClass;
const labelClass = "block text-xs font-medium text-muted";
const secondaryButtonClass =
  "inline-flex items-center justify-center rounded border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50";
const primaryButtonClass =
  "inline-flex items-center justify-center rounded bg-ink px-3 py-1.5 text-xs font-semibold text-paper hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const cardClass = "rounded-lg border border-border bg-surface p-3";
const sectionTitleClass = "text-xs font-semibold uppercase tracking-wide text-muted";

const MODE_STORAGE_KEY = "ukg.jadens-printer.transport-mode.v1";
type ConnectMode = "bluetooth" | "usb" | "serial";

function detectDefaultConnectMode(serialSupported: boolean, usbSupported: boolean): ConnectMode {
  try {
    const saved = localStorage.getItem(MODE_STORAGE_KEY);
    if (saved === "bluetooth" && serialSupported) return "bluetooth";
    if (saved === "serial" && serialSupported) return "serial";
    if (saved === "usb" && usbSupported) return "usb";
  } catch {
    // Ignore storage access errors
  }
  if (serialSupported) return "bluetooth";
  if (usbSupported) return "usb";
  return "bluetooth";
}

function saveConnectMode(mode: ConnectMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode);
  } catch {
    // Ignore storage access errors
  }
}

function connectModeLabel(mode: ConnectMode): string {
  if (mode === "usb") return "USB";
  if (mode === "serial") return "Any serial port";
  return "Bluetooth";
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function sameNumeric(a: string, b: string): boolean {
  const left = Number(a);
  const right = Number(b);
  if (Number.isFinite(left) && Number.isFinite(right)) return left === right;
  return a.trim() === b.trim();
}

export default function App() {
  const serialSupported = hasWebSerial();
  const usbSupported = hasWebUsb();

  const store = createDefaultHistoryStore();
  let controller = new PrintWorkflowController();
  let loadedMeta: LoadedDocMeta | null = null;
  let pdfDoc: LoadedPdf | null = null;
  let imageRgba: RgbaImage | null = null;
  let currentRgbaPage: number | null = null;
  let renderGeneration = 0;
  let renderSeq = 0;
  let fileInput!: HTMLInputElement;

  const [settings, setSettings] = createSignal<Settings>(loadSettings());
  const [transport, setTransport] = createSignal<PrinterTransport | null>(null);
  const [connectMode, setConnectMode] = createSignal<ConnectMode>(
    detectDefaultConnectMode(serialSupported, usbSupported),
  );
  const [connectMenuOpen, setConnectMenuOpen] = createSignal(false);
  let splitBtnRef: HTMLDivElement | undefined;
  const [connecting, setConnecting] = createSignal(false);
  const [printing, setPrinting] = createSignal(false);
  const [downloading, setDownloading] = createSignal(false);
  const [error, setError] = createSignal("");
  const [status, setStatus] = createSignal("");

  const [historyOpen, setHistoryOpen] = createSignal(false);
  const [records, setRecords] = createSignal<readonly PrintRecord[]>([]);
  const [duplicate, setDuplicate] = createSignal<DuplicateSummary | null>(null);
  const [pendingConfirm, setPendingConfirm] = createSignal<DuplicateSummary | null>(null);

  const [fileName, setFileName] = createSignal<string | null>(null);
  const [fileKind, setFileKind] = createSignal<FileKind | null>(null);
  const [fileSize, setFileSize] = createSignal(0);
  const [sha256, setSha256] = createSignal<string | null>(null);
  const [totalPages, setTotalPages] = createSignal(0);
  const [pageSpec, setPageSpec] = createSignal("");
  const [currentPage, setCurrentPage] = createSignal(1);
  const [currentRgba, setCurrentRgba] = createSignal<RgbaImage | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [dragOver, setDragOver] = createSignal(false);

  const options = createMemo(() => normalizeOptions(settings()));
  const busy = () => printing() || connecting() || downloading();

  const pageSpecParsed = createMemo<{ pages: number[]; error: string | null }>(() => {
    if (fileKind() !== "pdf") return { pages: [], error: null };
    return parsePageSelection(pageSpec(), totalPages());
  });

  const pageSpecError = createMemo(() => (fileKind() === "pdf" ? pageSpecParsed().error : null));

  const selectedPages = createMemo<number[]>(() => {
    if (!fileName()) return [];
    if (fileKind() === "image") return [1];
    if (fileKind() === "pdf") {
      const parsed = pageSpecParsed();
      return parsed.error ? [] : parsed.pages;
    }
    return [];
  });

  const previewBitmap = createMemo<PlacedBitmap | null>(() => {
    const rgba = currentRgba();
    if (!rgba) return null;
    return rasterizeRgbaToBitmap(rgba, options());
  });

  const tsplPreview = createMemo(() => formatTsplPreview(options(), previewBitmap()));

  const presetId = createMemo(() => {
    const current = settings();
    const match = LABEL_PRESETS.find(
      (preset) =>
        preset.unit === current.unit &&
        sameNumeric(preset.width, current.width) &&
        sameNumeric(preset.height, current.height) &&
        sameNumeric(preset.gap, current.gap),
    );
    return match ? match.id : "custom";
  });

  const gapDisabled = () => settings().reg === "continuous" || settings().reg === "current";
  const canDownload = () =>
    Boolean(fileName()) && !busy() && !loading() && selectedPages().length > 0;

  createEffect(() => {
    saveSettings(settings());
  });

  function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
    setSettings((prev) => ({ ...prev, [key]: value }));
  }

  function applyPreset(id: string) {
    if (id === "custom") return;
    const preset = LABEL_PRESETS.find((entry) => entry.id === id);
    if (!preset) return;
    setSettings((prev) => ({
      ...prev,
      unit: preset.unit,
      width: preset.width,
      height: preset.height,
      gap: preset.gap,
    }));
  }

  function changeUnit(unit: Unit) {
    if (settings().unit === unit) return;
    setSettings((prev) => convertUnitSettings(prev, unit));
  }

  function resetAllSettings() {
    setSettings({ ...defaults });
    setError("");
    setStatus("Settings reset to defaults.");
  }

  function isModeSupported(mode: ConnectMode): boolean {
    return mode === "usb" ? usbSupported : serialSupported;
  }

  async function connectWith(mode: ConnectMode) {
    if (connecting() || printing()) return;
    setConnectMode(mode);
    saveConnectMode(mode);
    if (!isModeSupported(mode)) {
      setError(
        mode === "usb"
          ? "WebUSB is not available here. Use Chrome or Edge on desktop over HTTPS or localhost."
          : "Web Serial is not available here. Use Chrome or Edge on desktop over HTTPS or localhost.",
      );
      return;
    }
    const previous = transport();
    setConnecting(true);
    setError("");
    setStatus(
      mode === "usb"
        ? "Selecting a USB printer…"
        : mode === "serial"
          ? "Selecting a serial port…"
          : "Selecting a Bluetooth printer…",
    );
    try {
      const next =
        mode === "usb"
          ? await requestUsbTransport()
          : await requestBluetoothSerialTransport(
              mode === "serial" ? { allowAnySerial: true } : undefined,
            );
      if (previous) {
        await previous.close().catch(() => {});
      }
      setTransport(next);
      setStatus(`Connected to ${next.label}.`);
    } catch (err) {
      setStatus("");
      setError(formatTransportError(err, mode === "usb" ? "usb" : "bluetooth"));
    } finally {
      setConnecting(false);
    }
  }

  async function disconnect() {
    const current = transport();
    if (!current) return;
    setTransport(null);
    try {
      await current.close();
      setStatus("Printer disconnected.");
    } catch (err) {
      setError(formatTransportError(err, current.kind));
    }
  }

  async function showPage(page: number) {
    if (busy()) return;
    if (!fileName() || page < 1 || page > totalPages()) return;
    if (page === currentPage() && currentRgbaPage === page && currentRgba()) return;

    const gen = renderGeneration;
    const seq = ++renderSeq;
    batch(() => {
      setLoading(true);
      setError("");
    });

    try {
      let rgba: RgbaImage;
      if (fileKind() === "image") {
        if (!imageRgba) throw new Error("Image is not loaded.");
        rgba = imageRgba;
      } else {
        if (!pdfDoc) throw new Error("PDF is not loaded.");
        rgba = await pdfDoc.renderPage(page, DPI);
      }
      if (gen !== renderGeneration || seq !== renderSeq) return;
      currentRgbaPage = page;
      batch(() => {
        setCurrentPage(page);
        setCurrentRgba(rgba);
        setLoading(false);
      });
    } catch (err) {
      if (gen !== renderGeneration || seq !== renderSeq) return;
      batch(() => {
        setLoading(false);
        setError(errorMessage(err));
      });
    }
  }

  async function loadFile(file: File) {
    if (busy()) return;

    const gen = ++renderGeneration;
    renderSeq++;
    const previousPdf = pdfDoc;
    pdfDoc = null;
    imageRgba = null;
    loadedMeta = null;
    currentRgbaPage = null;
    controller.unloadDocument();
    if (previousPdf) void previousPdf.destroy().catch(() => {});

    batch(() => {
      setLoading(true);
      setError("");
      setStatus("");
      setFileName(null);
      setFileKind(null);
      setFileSize(0);
      setSha256(null);
      setTotalPages(0);
      setPageSpec("");
      setCurrentPage(1);
      setCurrentRgba(null);
      setDuplicate(null);
      setPendingConfirm(null);
    });

    let createdPdf: LoadedPdf | null = null;
    try {
      const buffer = await file.arrayBuffer();
      if (gen !== renderGeneration) return;
      const hash = await sha256Hex(buffer);
      if (gen !== renderGeneration) return;

      const lower = file.name.toLowerCase();
      const kind: FileKind | null =
        file.type === "application/pdf" || lower.endsWith(".pdf")
          ? "pdf"
          : file.type === "image/png" ||
              file.type === "image/jpeg" ||
              file.type === "image/webp" ||
              /\.(png|jpe?g|webp)$/.test(lower)
            ? "image"
            : null;
      if (!kind) {
        throw new Error("Unsupported file type. Use a PDF, PNG, JPEG, or WebP file.");
      }

      let total: number;
      let firstRgba: RgbaImage;
      if (kind === "pdf") {
        createdPdf = await loadPdfBytes(buffer);
        if (gen !== renderGeneration) {
          await createdPdf.destroy().catch(() => {});
          return;
        }
        total = createdPdf.pageCount;
        firstRgba = await createdPdf.renderPage(1, DPI);
        if (gen !== renderGeneration) {
          await createdPdf.destroy().catch(() => {});
          return;
        }
        pdfDoc = createdPdf;
        createdPdf = null;
        imageRgba = null;
      } else {
        firstRgba = await loadImageFile(file);
        if (gen !== renderGeneration) return;
        total = 1;
        imageRgba = firstRgba;
      }

      const meta: LoadedDocMeta = {
        sha256: hash,
        name: file.name,
        kind,
        size: file.size,
        totalPages: total,
      };
      loadedMeta = meta;
      currentRgbaPage = 1;
      const dup = controller.loadDocument(meta);
      batch(() => {
        setFileName(file.name);
        setFileKind(kind);
        setFileSize(file.size);
        setSha256(hash);
        setTotalPages(total);
        setPageSpec("");
        setCurrentPage(1);
        setCurrentRgba(firstRgba);
        setDuplicate(dup);
        setPendingConfirm(null);
        setLoading(false);
      });
    } catch (err) {
      if (createdPdf) await createdPdf.destroy().catch(() => {});
      if (gen !== renderGeneration) return;
      if (pdfDoc) {
        const doc = pdfDoc;
        pdfDoc = null;
        void doc.destroy().catch(() => {});
      }
      imageRgba = null;
      loadedMeta = null;
      currentRgbaPage = null;
      controller.unloadDocument();
      batch(() => {
        setLoading(false);
        setFileName(null);
        setFileKind(null);
        setFileSize(0);
        setSha256(null);
        setTotalPages(0);
        setPageSpec("");
        setCurrentPage(1);
        setCurrentRgba(null);
        setDuplicate(null);
        setPendingConfirm(null);
        setError(`Could not load ${file.name}: ${errorMessage(err)}`);
      });
    }
  }

  function clearDocument() {
    if (busy()) return;
    renderGeneration++;
    renderSeq++;
    const oldPdf = pdfDoc;
    pdfDoc = null;
    imageRgba = null;
    loadedMeta = null;
    currentRgbaPage = null;
    controller.unloadDocument();
    if (oldPdf) void oldPdf.destroy().catch(() => {});
    batch(() => {
      setFileName(null);
      setFileKind(null);
      setFileSize(0);
      setSha256(null);
      setTotalPages(0);
      setPageSpec("");
      setCurrentPage(1);
      setCurrentRgba(null);
      setLoading(false);
      setDuplicate(null);
      setPendingConfirm(null);
      setStatus("");
      setError("");
    });
  }

  async function getPageRgba(page: number): Promise<RgbaImage> {
    if (fileKind() === "image") {
      if (!imageRgba) throw new Error("Image is not loaded.");
      return imageRgba;
    }
    if (currentPage() === page && currentRgbaPage === page && currentRgba()) {
      return currentRgba()!;
    }
    if (!pdfDoc) throw new Error("PDF is not loaded.");
    return pdfDoc.renderPage(page, DPI);
  }

  async function downloadTspl() {
    if (busy() || loading()) return;
    if (!fileName()) {
      setError("Load a PDF or image before downloading TSPL.");
      return;
    }
    const pages = selectedPages();
    if (pages.length === 0) {
      setError(pageSpecError() ?? "Select at least one page to download.");
      return;
    }
    const opts = options();
    const gen = renderGeneration;
    const targetName = fileName()!;
    setDownloading(true);
    setError("");
    setStatus(`Preparing TSPL for ${pages.length} page${pages.length === 1 ? "" : "s"}…`);
    try {
      const jobs: Uint8Array<ArrayBuffer>[] = [];
      for (const page of pages) {
        const rgba = await getPageRgba(page);
        if (gen !== renderGeneration) return;
        const bitmap = rasterizeRgbaToBitmap(rgba, opts);
        jobs.push(buildTsplJob(opts, bitmap));
      }
      const blob = new Blob(jobs, { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const base = targetName.replace(/\.[^.]+$/, "") || "label";
      link.href = url;
      link.download = `${base}.tspl`;
      link.click();
      URL.revokeObjectURL(url);
      setStatus(`Downloaded ${pages.length} page${pages.length === 1 ? "" : "s"} as ${base}.tspl.`);
    } catch (err) {
      setStatus("");
      setError(errorMessage(err));
    } finally {
      setDownloading(false);
    }
  }

  async function testPrint() {
    const current = transport();
    if (!current) {
      setError("Connect a printer before sending a test print.");
      return;
    }
    if (busy()) return;
    setError("");
    setStatus("Sending test print…");
    try {
      const job = buildTestPrintJob(options());
      await current.write(job, (sent, total) => {
        const pct = total > 0 ? Math.round((sent / total) * 100) : 100;
        setStatus(`Sending test print… ${pct}%`);
      });
      setStatus("Test print sent.");
    } catch (err) {
      setStatus("");
      setError(formatTransportError(err, current.kind));
    }
  }

  async function executePrint(confirmed: boolean) {
    if (busy()) return;
    const current = transport();
    if (!current) {
      setError("Connect a printer before printing.");
      return;
    }
    if (!fileName()) {
      setError("Load a PDF or image before printing.");
      return;
    }
    const pages = selectedPages();
    if (pages.length === 0) {
      setError(pageSpecError() ?? "Select at least one page to print.");
      return;
    }
    const meta = loadedMeta;
    if (!meta) {
      setError("No document loaded.");
      return;
    }
    const opts = options();
    const result = controller.requestPrint(pages, opts.copies, current.kind, confirmed);
    if (result.action === "needs-confirm") {
      setPendingConfirm(result.duplicate);
      return;
    }
    if (result.action === "blocked") {
      setError(result.reason);
      return;
    }

    setPendingConfirm(null);
    setPrinting(true);
    setError("");
    setStatus(`Preparing page 1 of ${pages.length}…`);
    const gen = renderGeneration;

    try {
      const jobs: PageJob[] = [];
      let firstBitmap: PlacedBitmap | null = null;
      for (let index = 0; index < pages.length; index++) {
        const page = pages[index];
        setStatus(`Preparing page ${index + 1} of ${pages.length}…`);
        const rgba = await getPageRgba(page);
        if (gen !== renderGeneration) {
          throw new Error("Document changed while preparing the print.");
        }
        const bitmap = rasterizeRgbaToBitmap(rgba, opts);
        if (!firstBitmap) firstBitmap = bitmap;
        jobs.push({ page, bytes: buildTsplJob(opts, bitmap) });
      }

      await sendPageJobs(current, jobs, (index, job, total) => {
        const pdfSuffix = job.page !== index + 1 ? ` (PDF page ${job.page})` : "";
        setStatus(`Sending page ${index + 1} of ${total}${pdfSuffix}…`);
      });

      const thumbnail = firstBitmap ? bitmapToThumbnailDataUrl(firstBitmap) : undefined;
      const entry: NewPrintRecord = {
        sha256: meta.sha256,
        name: meta.name,
        kind: meta.kind,
        size: meta.size,
        pages: [...pages],
        copies: opts.copies,
        transport: current.kind,
        printedAt: Date.now(),
        settings: {
          widthMm: opts.widthMm,
          heightMm: opts.heightMm,
          reg: opts.reg,
        },
      };
      if (thumbnail !== undefined) entry.thumbnail = thumbnail;

      let historyFailed: string | null = null;
      try {
        const saved = await store.record(entry);
        controller.completePrintSuccess(saved);
      } catch (err) {
        controller.completePrintSuccess(entry);
        historyFailed = errorMessage(err);
      }

      const snapshot = controller.snapshot();
      batch(() => {
        setRecords(snapshot.records);
        setDuplicate(snapshot.duplicate);
      });

      if (historyFailed) {
        setStatus("");
        setError(`Printed, but saving to history failed: ${historyFailed}`);
      } else {
        setStatus(
          `Printed ${pages.length} page${pages.length === 1 ? "" : "s"} × ${opts.copies} via ${
            current.kind === "bluetooth" ? "Bluetooth" : "USB"
          }.`,
        );
      }
    } catch (err) {
      controller.completePrintFailure();
      setStatus("");
      setError(
        err instanceof PageSendError ? err.message : formatTransportError(err, current.kind),
      );
    } finally {
      setPrinting(false);
    }
  }

  function confirmDuplicate() {
    setPendingConfirm(null);
    void executePrint(true);
  }

  function cancelDuplicate() {
    controller.cancelConfirm();
    setPendingConfirm(null);
  }

  async function forgetHash(hash: string) {
    try {
      await store.forgetHash(hash);
      controller.forgetHash(hash);
      const snapshot = controller.snapshot();
      batch(() => {
        setRecords(snapshot.records);
        setDuplicate(snapshot.duplicate);
        setPendingConfirm(snapshot.pendingConfirm);
      });
      setStatus("Removed that file from print history.");
    } catch (err) {
      setError(`Could not update history: ${errorMessage(err)}`);
    }
  }

  async function clearHistory() {
    try {
      await store.clear();
      controller.clearHistory();
      const snapshot = controller.snapshot();
      batch(() => {
        setRecords(snapshot.records);
        setDuplicate(snapshot.duplicate);
        setPendingConfirm(snapshot.pendingConfirm);
      });
      setStatus("Print history cleared.");
    } catch (err) {
      setError(`Could not clear history: ${errorMessage(err)}`);
    }
  }

  onMount(() => {
    let disposed = false;
    const handleDocMouseDown = (event: MouseEvent) => {
      if (connectMenuOpen() && splitBtnRef && !splitBtnRef.contains(event.target as Node)) {
        setConnectMenuOpen(false);
      }
    };
    const handleDocKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && connectMenuOpen()) setConnectMenuOpen(false);
    };
    document.addEventListener("mousedown", handleDocMouseDown);
    document.addEventListener("keydown", handleDocKeyDown);

    void (async () => {
      try {
        const loaded = await store.list();
        if (disposed) return;
        controller = new PrintWorkflowController(loaded);
        const dup = loadedMeta ? controller.loadDocument(loadedMeta) : null;
        batch(() => {
          setRecords(loaded);
          setDuplicate(dup);
          setPendingConfirm(null);
        });
      } catch (err) {
        if (disposed) return;
        setError(`Could not load print history: ${errorMessage(err)}`);
      }
    })();

    onCleanup(() => {
      disposed = true;
      document.removeEventListener("mousedown", handleDocMouseDown);
      document.removeEventListener("keydown", handleDocKeyDown);
      renderGeneration++;
      renderSeq++;
      const doc = pdfDoc;
      pdfDoc = null;
      if (doc) void doc.destroy().catch(() => {});
      const current = transport();
      if (current) void current.close().catch(() => {});
    });
  });

  return (
    <div class="min-h-screen bg-paper text-ink">
      <header class="sticky top-0 z-30 border-b border-border bg-paper">
        <div class="mx-auto flex max-w-[1600px] flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
          <div class="mr-1 min-w-0">
            <h1 class="text-sm font-bold leading-tight tracking-tight text-ink">JADENS JD-268BT</h1>
          </div>

          <div class="flex flex-wrap items-center gap-1.5">
            <div
              class="relative inline-flex items-stretch"
              ref={(el) => {
                splitBtnRef = el;
              }}
            >
              <button
                type="button"
                class="inline-flex items-center justify-center border border-r-0 border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50"
                disabled={connecting() || printing() || !isModeSupported(connectMode())}
                title={
                  isModeSupported(connectMode())
                    ? `Connect via ${connectModeLabel(connectMode())}`
                    : "Requires Chrome or Edge on desktop over HTTPS or localhost"
                }
                onClick={() => void connectWith(connectMode())}
              >
                {transport() ? "Reconnect" : "Connect"}
              </button>
              <button
                type="button"
                class="inline-flex items-center justify-center border border-border bg-surface px-1.5 py-1.5 text-ink hover:bg-paper disabled:cursor-not-allowed disabled:opacity-50"
                aria-label="Connection options"
                aria-haspopup="menu"
                aria-expanded={connectMenuOpen()}
                disabled={connecting() || printing()}
                onClick={() => setConnectMenuOpen((open) => !open)}
              >
                <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden="true">
                  <path
                    d="M2.5 4.25L6 7.75L9.5 4.25"
                    stroke="currentColor"
                    stroke-width="1.75"
                    stroke-linecap="square"
                  />
                </svg>
              </button>

              <Show when={connectMenuOpen()}>
                <div
                  class="absolute left-0 top-full z-40 mt-0.5 grid min-w-[180px] border border-border bg-paper"
                  role="menu"
                >
                  <button
                    type="button"
                    role="menuitem"
                    class="flex w-full items-center justify-between gap-3 border-b border-border-subtle bg-paper px-2.5 py-1.5 text-left text-xs text-ink hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!serialSupported}
                    onClick={() => {
                      setConnectMenuOpen(false);
                      void connectWith("bluetooth");
                    }}
                  >
                    <span>Bluetooth</span>
                    <Show when={connectMode() === "bluetooth"}>
                      <span class="font-mono text-[10px] text-muted">default</span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class="flex w-full items-center justify-between gap-3 border-b border-border-subtle bg-paper px-2.5 py-1.5 text-left text-xs text-ink hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!usbSupported}
                    onClick={() => {
                      setConnectMenuOpen(false);
                      void connectWith("usb");
                    }}
                  >
                    <span>USB</span>
                    <Show when={connectMode() === "usb"}>
                      <span class="font-mono text-[10px] text-muted">default</span>
                    </Show>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    class="flex w-full items-center justify-between gap-3 border-b border-border-subtle bg-paper px-2.5 py-1.5 text-left text-xs text-ink last:border-b-0 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={!serialSupported}
                    onClick={() => {
                      setConnectMenuOpen(false);
                      void connectWith("serial");
                    }}
                  >
                    <span>Any serial port</span>
                    <Show when={connectMode() === "serial"}>
                      <span class="font-mono text-[10px] text-muted">default</span>
                    </Show>
                  </button>
                  <Show when={transport()}>
                    <button
                      type="button"
                      role="menuitem"
                      class="flex w-full items-center justify-between gap-3 bg-paper px-2.5 py-1.5 text-left text-xs font-medium text-danger hover:bg-surface"
                      onClick={() => {
                        setConnectMenuOpen(false);
                        void disconnect();
                      }}
                    >
                      <span>Disconnect</span>
                    </button>
                  </Show>
                </div>
              </Show>
            </div>

            <Show when={transport()}>
              {(current) => (
                <span class="inline-flex items-center gap-1.5 border border-border bg-surface px-2 py-1 text-xs text-ink">
                  <span class="inline-block h-2 w-2 rounded-full bg-ok" aria-hidden="true" />
                  <span class="font-medium">{current().label}</span>
                </span>
              )}
            </Show>
          </div>

          <div class="ml-auto flex flex-wrap items-center gap-1.5">
            <button type="button" class={secondaryButtonClass} onClick={() => setHistoryOpen(true)}>
              History ({records().length})
            </button>
            <button
              type="button"
              class={secondaryButtonClass}
              disabled={!transport() || busy()}
              title={
                transport()
                  ? "Send a test pattern (not recorded in history)"
                  : "Connect a printer first"
              }
              onClick={() => void testPrint()}
            >
              Test print
            </button>
            <button
              type="button"
              class={secondaryButtonClass}
              disabled={!canDownload()}
              title="Download TSPL bytes for the selected page(s)"
              onClick={() => void downloadTspl()}
            >
              Download .tspl
            </button>
            <button
              type="button"
              class={primaryButtonClass}
              disabled={!fileName() || busy() || selectedPages().length === 0}
              onClick={() => void executePrint(false)}
            >
              {printing() ? "Printing…" : "Print"}
            </button>
          </div>
        </div>
      </header>

      <main class="mx-auto w-full max-w-[1600px] px-3 py-3">
        <Show when={!serialSupported && !usbSupported}>
          <div
            class="mb-3 rounded border border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn-ink"
            role="note"
          >
            Direct printing needs Chrome or Edge on desktop over HTTPS or localhost (Web Serial or
            Web USB). Preview and .tspl download still work in this browser.
          </div>
        </Show>

        <Show when={duplicate()}>
          {(dup) => (
            <div
              class="mb-3 flex flex-wrap items-center justify-between gap-2 rounded border border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn-ink"
              role="status"
            >
              <span>
                Already printed {formatPrintedTimestamp(dup().latest.printedAt)} via{" "}
                {dup().latest.transport === "bluetooth" ? "Bluetooth" : "USB"} ·{" "}
                {dup().count === 1 ? "1 time" : `${dup().count} times`}
              </span>
              <button
                type="button"
                class="rounded border border-warn-border bg-surface px-2 py-0.5 text-[11px] font-medium text-warn-ink hover:bg-paper"
                onClick={() => void forgetHash(dup().sha256)}
              >
                Forget
              </button>
            </div>
          )}
        </Show>

        <Show when={error() || status()}>
          <div class="mb-3 space-y-1.5">
            <Show when={error()}>
              {(message) => (
                <div
                  class="flex items-start justify-between gap-3 rounded border border-warn-border bg-warn-bg px-3 py-2 text-xs text-warn-ink"
                  role="alert"
                >
                  <span class="min-w-0 break-words">{message()}</span>
                  <button
                    type="button"
                    class="shrink-0 rounded border border-warn-border px-1.5 py-0.5 text-[11px] font-medium hover:bg-paper"
                    aria-label="Dismiss error"
                    onClick={() => setError("")}
                  >
                    Dismiss
                  </button>
                </div>
              )}
            </Show>
            <Show when={status()}>
              {(message) => (
                <div
                  class="rounded border border-border bg-surface px-3 py-2 text-xs text-ink"
                  role="status"
                  aria-live="polite"
                >
                  {message()}
                </div>
              )}
            </Show>
          </div>
        </Show>

        <div class="grid grid-cols-1 gap-3 lg:grid-cols-[340px_1fr]">
          <div class="space-y-3">
            <section
              class={`${cardClass} border-dashed`}
              classList={{ "border-ink bg-paper": dragOver() }}
              aria-labelledby="documentHeading"
              onDragOver={(event) => {
                event.preventDefault();
                if (!busy()) setDragOver(true);
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragOver(false);
                const file = event.dataTransfer?.files?.[0];
                if (file) void loadFile(file);
              }}
            >
              <div class="mb-2 flex items-center justify-between gap-2">
                <h2 id="documentHeading" class={sectionTitleClass}>
                  Document
                </h2>
                <Show when={fileName()}>
                  <button
                    type="button"
                    class={secondaryButtonClass}
                    disabled={busy()}
                    onClick={clearDocument}
                  >
                    Clear
                  </button>
                </Show>
              </div>

              <Show
                when={fileName()}
                fallback={
                  <div class="space-y-2 rounded border border-dashed border-border bg-paper/50 p-3 text-center">
                    <p class="text-xs text-muted">
                      Drop a PDF, PNG, JPEG, or WebP here, or choose a file.
                    </p>
                    <button
                      type="button"
                      class={secondaryButtonClass}
                      disabled={busy() || loading()}
                      onClick={() => fileInput.click()}
                    >
                      Choose file
                    </button>
                  </div>
                }
              >
                {(name) => (
                  <div class="space-y-2">
                    <div class="min-w-0">
                      <p class="truncate text-sm font-medium text-ink" title={name()}>
                        {name()}
                      </p>
                      <p class="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted">
                        <span>{formatFileSize(fileSize())}</span>
                        <span class="font-mono" title={sha256() ?? ""}>
                          {sha256()?.slice(0, 12)}
                        </span>
                        <span class="rounded border border-border px-1 py-px uppercase">
                          {fileKind()}
                        </span>
                        <Show when={fileKind() === "pdf"}>
                          <span>
                            {totalPages()} {totalPages() === 1 ? "page" : "pages"}
                          </span>
                        </Show>
                      </p>
                    </div>
                    <div class="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        class={secondaryButtonClass}
                        disabled={busy() || loading()}
                        onClick={() => fileInput.click()}
                      >
                        Replace file
                      </button>
                      <Show when={loading()}>
                        <span class="text-[11px] text-muted">Rendering…</span>
                      </Show>
                    </div>
                    <Show when={fileKind() === "pdf" && totalPages() > 1}>
                      <div class="space-y-1">
                        <label for="pageSpec" class={labelClass}>
                          Pages
                        </label>
                        <input
                          id="pageSpec"
                          type="text"
                          class={inputClass}
                          placeholder="All (e.g. 1, 3-5)"
                          value={pageSpec()}
                          disabled={busy()}
                          autocomplete="off"
                          onInput={(event) => setPageSpec(event.currentTarget.value)}
                        />
                        <Show
                          when={pageSpecError()}
                          fallback={
                            <p class="text-[11px] text-muted">
                              {selectedPages().length} of {totalPages()}{" "}
                              {totalPages() === 1 ? "page" : "pages"} selected
                            </p>
                          }
                        >
                          {(message) => (
                            <p class="text-[11px] text-warn-ink" role="alert">
                              {message()}
                            </p>
                          )}
                        </Show>
                      </div>
                    </Show>
                  </div>
                )}
              </Show>

              <input
                ref={(element) => {
                  fileInput = element;
                }}
                type="file"
                class="hidden"
                accept="application/pdf,.pdf,image/png,image/jpeg,image/webp"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  event.currentTarget.value = "";
                  if (file) void loadFile(file);
                }}
              />
            </section>

            <section class={cardClass} aria-labelledby="stockHeading">
              <div class="mb-2 flex items-center justify-between gap-2">
                <h2 id="stockHeading" class={sectionTitleClass}>
                  Label stock
                </h2>
                <div
                  class="inline-flex rounded border border-border p-0.5"
                  role="group"
                  aria-label="Units"
                >
                  <button
                    type="button"
                    class="rounded px-2 py-0.5 text-[11px] font-medium"
                    classList={{
                      "bg-ink text-paper": settings().unit === "in",
                      "text-muted": settings().unit !== "in",
                    }}
                    aria-pressed={settings().unit === "in"}
                    onClick={() => changeUnit("in")}
                  >
                    in
                  </button>
                  <button
                    type="button"
                    class="rounded px-2 py-0.5 text-[11px] font-medium"
                    classList={{
                      "bg-ink text-paper": settings().unit === "mm",
                      "text-muted": settings().unit !== "mm",
                    }}
                    aria-pressed={settings().unit === "mm"}
                    onClick={() => changeUnit("mm")}
                  >
                    mm
                  </button>
                </div>
              </div>

              <div class="space-y-2.5">
                <div>
                  <label for="preset" class={labelClass}>
                    Preset
                  </label>
                  <select
                    id="preset"
                    class={selectClass}
                    value={presetId()}
                    onChange={(event) => applyPreset(event.currentTarget.value)}
                  >
                    <For each={LABEL_PRESETS}>
                      {(preset) => <option value={preset.id}>{preset.label}</option>}
                    </For>
                    <Show when={presetId() === "custom"}>
                      <option value="custom">Custom</option>
                    </Show>
                  </select>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="width" class={labelClass}>
                      Width ({settings().unit})
                    </label>
                    <input
                      id="width"
                      type="number"
                      class={inputClass}
                      min={numericLimits.width[0]}
                      max={numericLimits.width[1]}
                      step="0.01"
                      value={settings().width}
                      disabled={busy()}
                      onInput={(event) => updateSetting("width", event.currentTarget.value)}
                    />
                  </div>
                  <div>
                    <label for="height" class={labelClass}>
                      Height ({settings().unit})
                    </label>
                    <input
                      id="height"
                      type="number"
                      class={inputClass}
                      min={numericLimits.height[0]}
                      max={numericLimits.height[1]}
                      step="0.01"
                      value={settings().height}
                      disabled={busy()}
                      onInput={(event) => updateSetting("height", event.currentTarget.value)}
                    />
                  </div>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="reg" class={labelClass}>
                      Registration
                    </label>
                    <select
                      id="reg"
                      class={selectClass}
                      value={settings().reg}
                      disabled={busy()}
                      onChange={(event) => updateSetting("reg", event.currentTarget.value)}
                    >
                      <option value="gap">Gap</option>
                      <option value="bline">Black line</option>
                      <option value="continuous">Continuous</option>
                      <option value="current">Current position</option>
                    </select>
                  </div>
                  <div>
                    <label for="gap" class={labelClass}>
                      Gap ({settings().unit})
                    </label>
                    <input
                      id="gap"
                      type="number"
                      class={inputClass}
                      min={numericLimits.gap[0]}
                      max={numericLimits.gap[1]}
                      step="0.01"
                      value={settings().gap}
                      disabled={busy() || gapDisabled()}
                      onInput={(event) => updateSetting("gap", event.currentTarget.value)}
                    />
                  </div>
                </div>

                <p class="text-[11px] text-muted">
                  {options().widthDots} × {options().heightDots} dots at {DPI} dpi ·{" "}
                  {options().widthMm.toFixed(1)} × {options().heightMm.toFixed(1)} mm
                </p>
              </div>
            </section>

            <section class={cardClass} aria-labelledby="layoutHeading">
              <h2 id="layoutHeading" class={`${sectionTitleClass} mb-2`}>
                Layout & monochrome
              </h2>
              <div class="space-y-2.5">
                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="fit" class={labelClass}>
                      Fit
                    </label>
                    <select
                      id="fit"
                      class={selectClass}
                      value={settings().fit}
                      disabled={busy()}
                      onChange={(event) => updateSetting("fit", event.currentTarget.value)}
                    >
                      <option value="contain">Contain</option>
                      <option value="cover">Cover</option>
                      <option value="stretch">Stretch</option>
                    </select>
                  </div>
                  <div>
                    <label for="rotation" class={labelClass}>
                      Rotation
                    </label>
                    <select
                      id="rotation"
                      class={selectClass}
                      value={settings().rotation}
                      disabled={busy()}
                      onChange={(event) => updateSetting("rotation", event.currentTarget.value)}
                    >
                      <option value="0">0°</option>
                      <option value="90">90°</option>
                      <option value="180">180°</option>
                      <option value="270">270°</option>
                    </select>
                  </div>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="mono" class={labelClass}>
                      Monochrome
                    </label>
                    <select
                      id="mono"
                      class={selectClass}
                      value={settings().mono}
                      disabled={busy()}
                      onChange={(event) => updateSetting("mono", event.currentTarget.value)}
                    >
                      <option value="threshold">Threshold</option>
                      <option value="dither">Dither</option>
                    </select>
                  </div>
                  <div>
                    <label for="copies" class={labelClass}>
                      Copies
                    </label>
                    <input
                      id="copies"
                      type="number"
                      class={inputClass}
                      min={numericLimits.copies[0]}
                      max={numericLimits.copies[1]}
                      step="1"
                      value={settings().copies}
                      disabled={busy()}
                      onInput={(event) => updateSetting("copies", event.currentTarget.value)}
                    />
                  </div>
                </div>

                <Show when={settings().mono === "threshold"}>
                  <div class="space-y-1">
                    <div class="flex items-center justify-between gap-2">
                      <label for="threshold" class={labelClass}>
                        Threshold
                      </label>
                      <output for="threshold" class="font-mono text-xs text-ink">
                        {options().threshold}
                      </output>
                    </div>
                    <input
                      id="threshold"
                      type="range"
                      class="w-full accent-ink"
                      min={numericLimits.threshold[0]}
                      max={numericLimits.threshold[1]}
                      step="1"
                      value={options().threshold}
                      disabled={busy()}
                      onInput={(event) => updateSetting("threshold", event.currentTarget.value)}
                    />
                  </div>
                </Show>
              </div>
            </section>

            <details class={cardClass}>
              <summary class="cursor-pointer text-xs font-semibold text-ink">
                Printer & offsets
              </summary>
              <div class="mt-3 space-y-2.5">
                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="speed" class={labelClass}>
                      Speed
                    </label>
                    <select
                      id="speed"
                      class={selectClass}
                      value={settings().speed}
                      disabled={busy()}
                      onChange={(event) => updateSetting("speed", event.currentTarget.value)}
                    >
                      <For each={choices.speed}>
                        {(value) => <option value={value}>{value}</option>}
                      </For>
                    </select>
                  </div>
                  <div>
                    <label for="density" class={labelClass}>
                      Density
                    </label>
                    <input
                      id="density"
                      type="number"
                      class={inputClass}
                      min={numericLimits.density[0]}
                      max={numericLimits.density[1]}
                      step="1"
                      value={settings().density}
                      disabled={busy()}
                      onInput={(event) => updateSetting("density", event.currentTarget.value)}
                    />
                  </div>
                </div>

                <div>
                  <label for="direction" class={labelClass}>
                    Direction
                  </label>
                  <select
                    id="direction"
                    class={selectClass}
                    value={settings().direction}
                    disabled={busy()}
                    onChange={(event) => updateSetting("direction", event.currentTarget.value)}
                  >
                    <option value="1">1 · Upright</option>
                    <option value="0">0 · Rotate 180°</option>
                  </select>
                </div>

                <div class="grid grid-cols-2 gap-2.5">
                  <div>
                    <label for="offsetX" class={labelClass}>
                      Offset X (dots)
                    </label>
                    <input
                      id="offsetX"
                      type="number"
                      class={inputClass}
                      min={numericLimits.offsetX[0]}
                      max={numericLimits.offsetX[1]}
                      step="1"
                      value={settings().offsetX}
                      disabled={busy()}
                      onInput={(event) => updateSetting("offsetX", event.currentTarget.value)}
                    />
                  </div>
                  <div>
                    <label for="offsetY" class={labelClass}>
                      Offset Y (dots)
                    </label>
                    <input
                      id="offsetY"
                      type="number"
                      class={inputClass}
                      min={numericLimits.offsetY[0]}
                      max={numericLimits.offsetY[1]}
                      step="1"
                      value={settings().offsetY}
                      disabled={busy()}
                      onInput={(event) => updateSetting("offsetY", event.currentTarget.value)}
                    />
                  </div>
                </div>

                <button
                  type="button"
                  class={secondaryButtonClass}
                  disabled={busy()}
                  onClick={resetAllSettings}
                >
                  Reset settings
                </button>
              </div>
            </details>
          </div>

          <div class="min-w-0">
            <Preview
              options={options()}
              bitmap={previewBitmap()}
              tsplPreview={tsplPreview()}
              fileName={fileName()}
              fileKind={fileKind()}
              currentPage={currentPage()}
              totalPages={totalPages()}
              loading={loading()}
              onPageChange={(page) => void showPage(page)}
            />
          </div>
        </div>
      </main>

      <Show when={pendingConfirm()}>
        {(dup) => (
          <DuplicateDialog
            duplicate={dup()}
            fileName={fileName() ?? ""}
            fileKind={fileKind() ?? "image"}
            pages={selectedPages()}
            copies={options().copies}
            onCancel={cancelDuplicate}
            onConfirm={confirmDuplicate}
          />
        )}
      </Show>

      <HistoryPanel
        open={historyOpen()}
        records={records()}
        activeSha256={sha256()}
        onClose={() => setHistoryOpen(false)}
        onForgetHash={(hash) => void forgetHash(hash)}
        onClearAll={() => void clearHistory()}
      />
    </div>
  );
}
