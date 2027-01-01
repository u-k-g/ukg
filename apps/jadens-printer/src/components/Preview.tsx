import { Show, createEffect } from "solid-js";
import type { JSX } from "solid-js";
import { bitmapToCanvas } from "../raster.ts";
import { DPI } from "../types.ts";
import type { FileKind, PlacedBitmap, PrintOptions } from "../types.ts";

export type PreviewProps = {
  options: PrintOptions;
  bitmap: PlacedBitmap | null;
  tsplPreview: string;
  fileName: string | null;
  fileKind: FileKind | null;
  currentPage: number;
  totalPages: number;
  loading: boolean;
  onPageChange: (page: number) => void;
};

function formatMillimeters(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  return String(Number(value.toFixed(2)));
}

export default function Preview(props: PreviewProps): JSX.Element {
  let canvas: HTMLCanvasElement | undefined;

  createEffect(() => {
    const bitmap = props.bitmap;
    const direction = props.options.direction;
    const width = Math.max(1, Math.round(props.options.widthDots));
    const height = Math.max(1, Math.round(props.options.heightDots));
    const element = canvas;
    if (!element) return;

    if (element.width !== width) element.width = width;
    if (element.height !== height) element.height = height;

    const context = element.getContext("2d");
    if (!context) return;

    context.setTransform(1, 0, 0, 1, 0, 0);
    context.imageSmoothingEnabled = false;
    context.fillStyle = "#fffefb";
    context.fillRect(0, 0, width, height);

    if (!bitmap) return;

    const image = bitmapToCanvas(bitmap);
    if (direction === 0) {
      context.save();
      context.translate(width / 2, height / 2);
      context.rotate(Math.PI);
      context.translate(-width / 2, -height / 2);
      context.imageSmoothingEnabled = false;
      context.drawImage(image, bitmap.x, bitmap.y);
      context.restore();
    } else {
      context.drawImage(image, bitmap.x, bitmap.y);
    }
  });

  const hasDocument = () => props.fileName !== null || props.fileKind !== null;

  return (
    <section class="flex min-w-0 flex-col gap-3" aria-label="Label preview">
      <header class="flex flex-wrap items-start justify-between gap-3 border-b border-border-subtle pb-2">
        <div class="min-w-0">
          <div class="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span class="text-[13px] font-semibold tabular-nums">
              {formatMillimeters(props.options.widthMm)} ×{" "}
              {formatMillimeters(props.options.heightMm)} mm
            </span>
            <span class="text-muted tabular-nums">
              {props.options.widthDots} × {props.options.heightDots} dots · {DPI} dpi
            </span>
          </div>
          <Show when={hasDocument()}>
            <div class="mt-1 flex min-w-0 items-center gap-1.5">
              <Show when={props.fileKind}>
                {(kind) => (
                  <span class="shrink-0 border border-border px-1 py-0.5 text-[10px] font-semibold uppercase leading-none">
                    {kind() === "pdf" ? "PDF" : "IMG"}
                  </span>
                )}
              </Show>
              <Show when={props.fileName}>
                <span class="truncate text-muted" title={props.fileName ?? undefined}>
                  {props.fileName}
                </span>
              </Show>
            </div>
          </Show>
        </div>

        <Show when={props.totalPages > 1}>
          <div class="flex shrink-0 items-center gap-1.5" role="group" aria-label="Page navigation">
            <button
              type="button"
              class="btn btn-sm"
              disabled={props.currentPage <= 1}
              onClick={() => props.onPageChange(props.currentPage - 1)}
            >
              Prev
            </button>
            <span class="min-w-[5.5rem] text-center text-[11px] tabular-nums">
              Page {props.currentPage} / {props.totalPages}
            </span>
            <button
              type="button"
              class="btn btn-sm"
              disabled={props.currentPage >= props.totalPages}
              onClick={() => props.onPageChange(props.currentPage + 1)}
            >
              Next
            </button>
          </div>
        </Show>
      </header>

      <div class="min-h-[1.125rem] text-muted" aria-live="polite">
        <Show when={props.loading}>Rendering page...</Show>
      </div>

      <div class="flex w-full justify-center">
        <div
          class="relative w-full max-w-[560px] border border-border bg-paper"
          style={{ "aspect-ratio": `${props.options.widthDots} / ${props.options.heightDots}` }}
        >
          <canvas
            ref={(element) => {
              canvas = element;
            }}
            class="pixelated absolute inset-0 h-full w-full"
            role="img"
            aria-label={`Label preview, ${props.options.widthDots} by ${props.options.heightDots} dots`}
          />
          <Show when={!props.bitmap && !props.loading}>
            <div class="pointer-events-none absolute inset-0 flex items-center justify-center p-4 text-center text-muted">
              Drop a PDF or image to preview
            </div>
          </Show>
        </div>
      </div>

      <details class="border-t border-border-subtle pt-2">
        <summary class="cursor-pointer select-none text-xs font-semibold">TSPL commands</summary>
        <pre class="mt-2 max-h-64 overflow-auto border border-border-subtle bg-surface p-2.5 font-mono text-[11px] leading-relaxed whitespace-pre">
          {props.tsplPreview}
        </pre>
      </details>
    </section>
  );
}
