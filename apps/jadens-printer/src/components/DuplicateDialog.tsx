import { Show, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
import { formatPrintedTimestamp } from "../history.ts";
import type { DuplicateSummary, FileKind, TransportKind } from "../types.ts";

export type DuplicateDialogProps = {
  duplicate: DuplicateSummary | null;
  fileName: string;
  fileKind: FileKind;
  pages: number[];
  copies: number;
  onCancel: () => void;
  onConfirm: () => void;
};

function transportLabel(kind: TransportKind): string {
  return kind === "bluetooth" ? "Bluetooth" : "USB";
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function formatPages(pages: readonly number[]): string {
  if (pages.length === 0) return "—";
  return pages.join(", ");
}

function DuplicateDialogContent(
  props: Omit<DuplicateDialogProps, "duplicate"> & { duplicate: DuplicateSummary },
): JSX.Element {
  let cancelButton: HTMLButtonElement | undefined;

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.onCancel();
    }
  };

  onMount(() => {
    cancelButton?.focus();
    window.addEventListener("keydown", handleKeyDown);
  });

  onCleanup(() => {
    window.removeEventListener("keydown", handleKeyDown);
  });

  const latest = () => props.duplicate.latest;
  const kindLabel = () => (props.fileKind === "pdf" ? "PDF" : "image");

  return (
    <div
      class="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="duplicate-dialog-title"
        class="max-h-[calc(100vh-2rem)] w-full max-w-md overflow-y-auto border border-border bg-paper p-5"
      >
        <h2 id="duplicate-dialog-title" class="text-[15px] font-bold leading-tight">
          Already printed this exact {kindLabel()}
        </h2>
        <p class="mt-2 text-muted">
          You have printed this content {plural(props.duplicate.count, "time")} before.
        </p>

        <dl class="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 border-y border-border-subtle py-3">
          <dt class="text-muted">Print count</dt>
          <dd class="tabular-nums">{plural(props.duplicate.count, "time")}</dd>

          <dt class="text-muted">Last printed</dt>
          <dd class="tabular-nums">{formatPrintedTimestamp(latest().printedAt)}</dd>

          <dt class="text-muted">Transport</dt>
          <dd>{transportLabel(latest().transport)}</dd>

          <dt class="text-muted">Pages printed</dt>
          <dd class="tabular-nums">{formatPages(latest().pages)}</dd>

          <dt class="text-muted">Copies</dt>
          <dd class="tabular-nums">{plural(latest().copies, "copy", "copies")}</dd>
        </dl>

        <Show when={latest().name !== props.fileName}>
          <p class="mt-3 border border-warn-border bg-warn-bg p-2.5 text-warn-ink">
            Previously printed as <span class="font-semibold break-all">{latest().name}</span>. Same
            SHA-256 content.
          </p>
        </Show>

        <p class="mt-3">
          About to print: {plural(props.pages.length, "page")},{" "}
          {plural(props.copies, "copy", "copies")}.
        </p>

        <div class="mt-5 flex justify-end gap-2">
          <button
            ref={(element) => {
              cancelButton = element;
            }}
            type="button"
            class="btn"
            onClick={props.onCancel}
          >
            Cancel
          </button>
          <button type="button" class="btn btn-primary" onClick={props.onConfirm}>
            Print anyway
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DuplicateDialog(props: DuplicateDialogProps): JSX.Element {
  return (
    <Show when={props.duplicate}>
      {(duplicate) => (
        <DuplicateDialogContent
          duplicate={duplicate()}
          fileName={props.fileName}
          fileKind={props.fileKind}
          pages={props.pages}
          copies={props.copies}
          onCancel={props.onCancel}
          onConfirm={props.onConfirm}
        />
      )}
    </Show>
  );
}
