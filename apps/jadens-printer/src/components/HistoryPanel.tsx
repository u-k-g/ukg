import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import type { JSX } from "solid-js";
import { formatPrintedTimestamp } from "../history.ts";
import type { PrintRecord, TransportKind } from "../types.ts";

export type HistoryPanelProps = {
  open: boolean;
  records: readonly PrintRecord[];
  activeSha256: string | null;
  onClose: () => void;
  onForgetHash: (sha256: string) => void;
  onClearAll: () => void;
};

function transportLabel(kind: TransportKind): string {
  return kind === "usb" ? "USB" : "Bluetooth";
}

function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

function formatPages(pages: readonly number[]): string {
  if (pages.length === 0) return "—";
  return pages.join(", ");
}

function HistoryPanelContent(props: HistoryPanelProps): JSX.Element {
  let panel: HTMLElement | undefined;
  const [confirmingClear, setConfirmingClear] = createSignal(false);

  const sortedRecords = createMemo(() => {
    return [...props.records].sort((a, b) => {
      if (a.printedAt !== b.printedAt) return b.printedAt - a.printedAt;
      if (a.id === b.id) return 0;
      return a.id < b.id ? 1 : -1;
    });
  });

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      props.onClose();
    }
  };

  onMount(() => {
    panel?.focus();
    window.addEventListener("keydown", handleKeyDown);
  });

  onCleanup(() => {
    window.removeEventListener("keydown", handleKeyDown);
  });

  const handleClearAll = () => {
    if (!confirmingClear()) {
      setConfirmingClear(true);
      return;
    }
    setConfirmingClear(false);
    props.onClearAll();
  };

  const isLoaded = (record: PrintRecord): boolean => {
    if (props.activeSha256 === null) return false;
    return record.sha256.toLowerCase() === props.activeSha256.toLowerCase();
  };

  return (
    <div
      class="fixed inset-0 z-50 flex justify-end bg-black/45"
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <section
        ref={(element) => {
          panel = element;
        }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-panel-title"
        tabIndex={-1}
        class="flex h-full w-full max-w-md flex-col border-l border-border bg-paper outline-none"
      >
        <header class="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <h2 id="history-panel-title" class="min-w-0 text-[13px] font-semibold leading-tight">
            Print history ({props.records.length})
          </h2>
          <div class="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              class={confirmingClear() ? "btn btn-sm btn-danger" : "btn btn-sm"}
              disabled={props.records.length === 0}
              onClick={handleClearAll}
            >
              <Show when={confirmingClear()} fallback="Clear all">
                Confirm clear?
              </Show>
            </button>
            <button type="button" class="btn btn-sm" onClick={props.onClose}>
              Close
            </button>
          </div>
        </header>

        <div class="min-h-0 flex-1 overflow-y-auto">
          <Show
            when={sortedRecords().length > 0}
            fallback={
              <p class="px-4 py-10 text-center text-muted">
                No prints recorded in this browser yet.
              </p>
            }
          >
            <ul>
              <For each={sortedRecords()}>
                {(record) => (
                  <li class="border-b border-border-subtle px-4 py-3 last:border-b-0">
                    <div class="flex items-start gap-3">
                      <div class="flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden border border-border-subtle bg-paper">
                        <Show
                          when={record.thumbnail}
                          fallback={<span class="text-[10px] text-muted">—</span>}
                        >
                          <img
                            src={record.thumbnail}
                            alt=""
                            width="48"
                            height="48"
                            class="pixelated block h-12 w-12 object-contain"
                          />
                        </Show>
                      </div>

                      <div class="min-w-0 flex-1">
                        <div class="flex flex-wrap items-center gap-1.5">
                          <span class="min-w-0 truncate font-semibold" title={record.name}>
                            {record.name}
                          </span>
                          <span class="shrink-0 border border-border px-1 py-0.5 text-[10px] font-semibold uppercase leading-none">
                            {record.kind === "pdf" ? "PDF" : "IMG"}
                          </span>
                          <Show when={isLoaded(record)}>
                            <span class="shrink-0 border border-ok px-1 py-0.5 text-[10px] font-semibold uppercase leading-none text-ok">
                              Loaded
                            </span>
                          </Show>
                        </div>

                        <dl class="mt-1.5 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[11px] leading-snug">
                          <dt class="text-muted">Printed</dt>
                          <dd class="tabular-nums">{formatPrintedTimestamp(record.printedAt)}</dd>

                          <dt class="text-muted">Transport</dt>
                          <dd>{transportLabel(record.transport)}</dd>

                          <dt class="text-muted">Pages</dt>
                          <dd class="tabular-nums">
                            {formatPages(record.pages)} · {plural(record.copies, "copy", "copies")}
                          </dd>

                          <dt class="text-muted">Label</dt>
                          <dd class="tabular-nums">
                            {record.settings.widthMm} × {record.settings.heightMm} mm
                          </dd>
                        </dl>
                      </div>

                      <button
                        type="button"
                        class="btn btn-sm shrink-0"
                        aria-label={`Forget ${record.name}`}
                        onClick={() => props.onForgetHash(record.sha256)}
                      >
                        Forget
                      </button>
                    </div>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>

        <footer class="border-t border-border-subtle bg-surface px-4 py-2.5 text-[11px] leading-snug text-muted">
          History is stored locally in this browser's IndexedDB per origin. Clearing site data or
          using a private window resets it. Only records bytes handed to the printer.
        </footer>
      </section>
    </div>
  );
}

export default function HistoryPanel(props: HistoryPanelProps): JSX.Element {
  return (
    <Show when={props.open}>
      <HistoryPanelContent
        open={props.open}
        records={props.records}
        activeSha256={props.activeSha256}
        onClose={props.onClose}
        onForgetHash={props.onForgetHash}
        onClearAll={props.onClearAll}
      />
    </Show>
  );
}
