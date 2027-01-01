import type { DuplicateSummary, FileKind, PrintRecord, RegMode, TransportKind } from "./types.ts";

export const HISTORY_DB_NAME = "ukg-jadens-printer-history";
export const HISTORY_STORE_NAME = "prints";
export const HISTORY_LIMIT = 200;

export type LoadedDocMeta = {
  sha256: string;
  name: string;
  kind: FileKind;
  size: number;
  totalPages: number;
};

export type NewPrintRecord = Omit<PrintRecord, "id"> & { id?: string };

export interface PrintHistoryStore {
  list(): Promise<PrintRecord[]>;
  findByHash(sha256: string): Promise<DuplicateSummary | null>;
  record(entry: NewPrintRecord): Promise<PrintRecord>;
  forgetHash(sha256: string): Promise<void>;
  clear(): Promise<void>;
}

export type PrintRequestResult =
  | { action: "needs-confirm"; duplicate: DuplicateSummary }
  | { action: "proceed" }
  | { action: "blocked"; reason: string };

export type PrintWorkflowSnapshot = {
  readonly loaded: LoadedDocMeta | null;
  readonly records: readonly PrintRecord[];
  readonly duplicate: DuplicateSummary | null;
  readonly pendingConfirm: DuplicateSummary | null;
  readonly inFlight: boolean;
};

export async function sha256Hex(bytes: ArrayBuffer | Uint8Array): Promise<string> {
  const data: BufferSource = bytes instanceof Uint8Array ? new Uint8Array(bytes) : bytes;
  const digest = await crypto.subtle.digest("SHA-256", data);
  const view = new Uint8Array(digest);
  let hex = "";
  for (const byte of view) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFileKind(value: unknown): value is FileKind {
  return value === "pdf" || value === "image";
}

function isTransportKind(value: unknown): value is TransportKind {
  return value === "bluetooth" || value === "usb";
}

function isRegMode(value: unknown): value is RegMode {
  return value === "gap" || value === "bline" || value === "continuous" || value === "current";
}

export function normalizeRecord(input: unknown): PrintRecord | null {
  if (!isPlainObject(input)) return null;

  const id = input.id;
  if (typeof id !== "string" || id.length === 0) return null;

  const sha256 = input.sha256;
  if (typeof sha256 !== "string" || !/^[0-9a-fA-F]{64}$/.test(sha256)) {
    return null;
  }

  const name = input.name;
  if (typeof name !== "string" || name.length === 0) return null;

  const kind = input.kind;
  if (!isFileKind(kind)) return null;

  const size = input.size;
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) {
    return null;
  }

  const pages = input.pages;
  if (!Array.isArray(pages) || !pages.every((page) => Number.isInteger(page) && page >= 1)) {
    return null;
  }

  const copies = input.copies;
  if (typeof copies !== "number" || !Number.isInteger(copies) || copies < 1) {
    return null;
  }

  const transport = input.transport;
  if (!isTransportKind(transport)) return null;

  const printedAt = input.printedAt;
  if (typeof printedAt !== "number" || !Number.isFinite(printedAt) || printedAt < 0) {
    return null;
  }

  const settings = input.settings;
  if (!isPlainObject(settings)) return null;

  const widthMm = settings.widthMm;
  const heightMm = settings.heightMm;
  const reg = settings.reg;
  if (
    typeof widthMm !== "number" ||
    !Number.isFinite(widthMm) ||
    widthMm <= 0 ||
    typeof heightMm !== "number" ||
    !Number.isFinite(heightMm) ||
    heightMm <= 0 ||
    !isRegMode(reg)
  ) {
    return null;
  }

  const thumbnail = input.thumbnail;
  if (thumbnail !== undefined && typeof thumbnail !== "string") return null;

  const record: PrintRecord = {
    id,
    sha256: sha256.toLowerCase(),
    name,
    kind,
    size,
    pages: [...(pages as number[])],
    copies,
    transport,
    printedAt,
    settings: { widthMm, heightMm, reg },
  };
  if (thumbnail !== undefined) record.thumbnail = thumbnail;
  return record;
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return HISTORY_LIMIT;
  return Math.max(0, Math.floor(limit));
}

function compareRecords(a: PrintRecord, b: PrintRecord): number {
  if (a.printedAt !== b.printedAt) return b.printedAt - a.printedAt;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

export function pruneRecords(
  records: readonly PrintRecord[],
  limit: number = HISTORY_LIMIT,
): PrintRecord[] {
  const sorted = [...records].sort(compareRecords);
  return sorted.slice(0, normalizeLimit(limit));
}

export function appendRecord(
  records: readonly PrintRecord[],
  record: PrintRecord,
  limit: number = HISTORY_LIMIT,
): PrintRecord[] {
  return pruneRecords([...records, record], limit);
}

export function summarizeDuplicate(
  records: readonly PrintRecord[],
  sha256: string,
): DuplicateSummary | null {
  const hash = sha256.toLowerCase();
  const matching = [...records]
    .filter((record) => record.sha256.toLowerCase() === hash)
    .sort(compareRecords);
  if (matching.length === 0) return null;
  return {
    sha256: hash,
    count: matching.length,
    latest: matching[0],
    records: matching,
  };
}

export function removeRecordsByHash(
  records: readonly PrintRecord[],
  sha256: string,
): PrintRecord[] {
  const hash = sha256.toLowerCase();
  return records.filter((record) => record.sha256.toLowerCase() !== hash);
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

export function formatPrintedTimestamp(timestampMs: number): string {
  const date = new Date(timestampMs);
  if (!Number.isFinite(timestampMs) || Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(
    date.getDate(),
  )} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function createRecordId(): string {
  const cryptoApi: Crypto | undefined =
    typeof globalThis.crypto !== "undefined" ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function buildRecord(entry: NewPrintRecord): PrintRecord {
  const id = entry.id && entry.id.length > 0 ? entry.id : createRecordId();
  const record: PrintRecord = {
    id,
    sha256: entry.sha256.toLowerCase(),
    name: entry.name,
    kind: entry.kind,
    size: entry.size,
    pages: [...entry.pages],
    copies: entry.copies,
    transport: entry.transport,
    printedAt: entry.printedAt,
    settings: {
      widthMm: entry.settings.widthMm,
      heightMm: entry.settings.heightMm,
      reg: entry.settings.reg,
    },
  };
  if (entry.thumbnail !== undefined) record.thumbnail = entry.thumbnail;
  return record;
}

export function createMemoryHistoryStore(limit: number = HISTORY_LIMIT): PrintHistoryStore {
  const effectiveLimit = normalizeLimit(limit);
  let records: PrintRecord[] = [];

  return {
    async list(): Promise<PrintRecord[]> {
      return pruneRecords(records, effectiveLimit);
    },
    async findByHash(sha256: string): Promise<DuplicateSummary | null> {
      return summarizeDuplicate(records, sha256);
    },
    async record(entry: NewPrintRecord): Promise<PrintRecord> {
      const record = buildRecord(entry);
      records = appendRecord(records, record, effectiveLimit);
      return record;
    },
    async forgetHash(sha256: string): Promise<void> {
      records = removeRecordsByHash(records, sha256);
    },
    async clear(): Promise<void> {
      records = [];
    },
  };
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction failed"));
    transaction.onabort = () =>
      reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
  });
}

function openHistoryDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(HISTORY_DB_NAME, 1);
    } catch (error) {
      reject(error);
      return;
    }

    request.onupgradeneeded = () => {
      const db = request.result;
      const store = db.objectStoreNames.contains(HISTORY_STORE_NAME)
        ? request.transaction!.objectStore(HISTORY_STORE_NAME)
        : db.createObjectStore(HISTORY_STORE_NAME, { keyPath: "id" });
      if (!store.indexNames.contains("by_sha256")) {
        store.createIndex("by_sha256", "sha256", { unique: false });
      }
      if (!store.indexNames.contains("by_printedAt")) {
        store.createIndex("by_printedAt", "printedAt", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Unable to open print history IndexedDB"));
    request.onblocked = () => reject(new Error("Opening print history IndexedDB was blocked"));
  });
}

async function pruneDatabase(db: IDBDatabase, limit: number): Promise<void> {
  const readTx = db.transaction(HISTORY_STORE_NAME, "readonly");
  const readDone = transactionDone(readTx);
  const raw = (await requestToPromise(
    readTx.objectStore(HISTORY_STORE_NAME).getAll(),
  )) as unknown[];
  await readDone;

  const ids: string[] = [];
  const normalized: PrintRecord[] = [];
  for (const item of raw) {
    if (isPlainObject(item) && typeof item.id === "string") ids.push(item.id);
    const record = normalizeRecord(item);
    if (record) normalized.push(record);
  }

  const kept = new Set(pruneRecords(normalized, limit).map((record) => record.id));
  const deleteIds = [...new Set(ids.filter((id) => !kept.has(id)))];
  if (deleteIds.length === 0) return;

  const writeTx = db.transaction(HISTORY_STORE_NAME, "readwrite");
  const writeDone = transactionDone(writeTx);
  const store = writeTx.objectStore(HISTORY_STORE_NAME);
  for (const id of deleteIds) store.delete(id);
  await writeDone;
}

export function createIndexedDbHistoryStore(limit: number = HISTORY_LIMIT): PrintHistoryStore {
  if (typeof indexedDB === "undefined") {
    throw new Error("IndexedDB is not available in this environment");
  }

  const effectiveLimit = normalizeLimit(limit);
  const dbPromise = openHistoryDatabase();

  return {
    async list(): Promise<PrintRecord[]> {
      const db = await dbPromise;
      const tx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const done = transactionDone(tx);
      const raw = (await requestToPromise(
        tx.objectStore(HISTORY_STORE_NAME).getAll(),
      )) as unknown[];
      await done;
      const records: PrintRecord[] = [];
      for (const item of raw) {
        const record = normalizeRecord(item);
        if (record) records.push(record);
      }
      return pruneRecords(records, effectiveLimit);
    },

    async findByHash(sha256: string): Promise<DuplicateSummary | null> {
      const hash = sha256.toLowerCase();
      const db = await dbPromise;
      const tx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const done = transactionDone(tx);
      const index = tx.objectStore(HISTORY_STORE_NAME).index("by_sha256");
      const raw = (await requestToPromise(index.getAll(hash))) as unknown[];
      await done;
      const records: PrintRecord[] = [];
      for (const item of raw) {
        const record = normalizeRecord(item);
        if (record) records.push(record);
      }
      return summarizeDuplicate(records, hash);
    },

    async record(entry: NewPrintRecord): Promise<PrintRecord> {
      const record = buildRecord(entry);
      const db = await dbPromise;
      const tx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      tx.objectStore(HISTORY_STORE_NAME).put(record);
      await done;
      await pruneDatabase(db, effectiveLimit);
      return record;
    },

    async forgetHash(sha256: string): Promise<void> {
      const hash = sha256.toLowerCase();
      const db = await dbPromise;

      const readTx = db.transaction(HISTORY_STORE_NAME, "readonly");
      const readDone = transactionDone(readTx);
      const index = readTx.objectStore(HISTORY_STORE_NAME).index("by_sha256");
      const keys = await requestToPromise(index.getAllKeys(hash));
      await readDone;

      if (keys.length === 0) return;

      const writeTx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      const writeDone = transactionDone(writeTx);
      const store = writeTx.objectStore(HISTORY_STORE_NAME);
      for (const key of keys) store.delete(key);
      await writeDone;
    },

    async clear(): Promise<void> {
      const db = await dbPromise;
      const tx = db.transaction(HISTORY_STORE_NAME, "readwrite");
      const done = transactionDone(tx);
      tx.objectStore(HISTORY_STORE_NAME).clear();
      await done;
    },
  };
}

export function createDefaultHistoryStore(limit: number = HISTORY_LIMIT): PrintHistoryStore {
  try {
    if (typeof indexedDB !== "undefined" && indexedDB !== null) {
      return createIndexedDbHistoryStore(limit);
    }
  } catch {
    // Fall through to the in-memory store when IndexedDB cannot be opened.
  }
  return createMemoryHistoryStore(limit);
}

function cloneRecord(record: PrintRecord): PrintRecord {
  const copy: PrintRecord = {
    ...record,
    pages: [...record.pages],
    settings: { ...record.settings },
  };
  return copy;
}

export class PrintWorkflowController {
  private limit: number;
  private loaded: LoadedDocMeta | null = null;
  private records: PrintRecord[];
  private pendingConfirm: DuplicateSummary | null = null;
  private inFlight = false;

  constructor(records?: readonly PrintRecord[], limit?: number);
  constructor(options?: { records?: readonly PrintRecord[]; limit?: number });
  constructor(
    initial: readonly PrintRecord[] | { records?: readonly PrintRecord[]; limit?: number } = [],
    limit: number = HISTORY_LIMIT,
  ) {
    if (Array.isArray(initial)) {
      this.limit = normalizeLimit(limit);
      this.records = pruneRecords(initial, this.limit);
    } else {
      const options = initial as { records?: readonly PrintRecord[]; limit?: number };
      this.limit = normalizeLimit(options.limit ?? limit);
      this.records = pruneRecords(options.records ?? [], this.limit);
    }
  }

  loadDocument(doc: LoadedDocMeta): DuplicateSummary | null {
    this.loaded = {
      sha256: doc.sha256,
      name: doc.name,
      kind: doc.kind,
      size: doc.size,
      totalPages: doc.totalPages,
    };
    this.pendingConfirm = null;
    return this.getDuplicate();
  }

  unloadDocument(): void {
    this.loaded = null;
    this.pendingConfirm = null;
  }

  getDuplicate(): DuplicateSummary | null {
    if (!this.loaded) return null;
    return summarizeDuplicate(this.records, this.loaded.sha256);
  }

  requestPrint(
    pages: number[],
    copies: number,
    transport: TransportKind,
    confirmed: boolean,
  ): PrintRequestResult {
    if (!this.loaded) {
      return { action: "blocked", reason: "No document loaded" };
    }
    if (this.inFlight) {
      return { action: "blocked", reason: "A print is already in progress" };
    }
    if (
      !Array.isArray(pages) ||
      pages.length === 0 ||
      pages.some((page) => !Number.isInteger(page) || page < 1 || page > this.loaded!.totalPages)
    ) {
      return { action: "blocked", reason: "Select at least one valid page" };
    }
    if (!Number.isInteger(copies) || copies < 1 || copies > 999) {
      return { action: "blocked", reason: "Copies must be between 1 and 999" };
    }
    if (!isTransportKind(transport)) {
      return { action: "blocked", reason: "Unknown transport" };
    }

    const duplicate = this.getDuplicate();
    if (duplicate && !confirmed) {
      this.pendingConfirm = duplicate;
      return { action: "needs-confirm", duplicate };
    }

    this.pendingConfirm = null;
    this.inFlight = true;
    return { action: "proceed" };
  }

  cancelConfirm(): void {
    this.pendingConfirm = null;
  }

  completePrintSuccess(entry: NewPrintRecord): PrintRecord {
    const record = buildRecord(entry);
    this.records = appendRecord(this.records, record, this.limit);
    this.pendingConfirm = null;
    this.inFlight = false;
    return record;
  }

  completePrintFailure(): void {
    this.pendingConfirm = null;
    this.inFlight = false;
  }

  completeTestPrint(): void {
    this.inFlight = false;
  }

  forgetHash(sha256: string): void {
    const hash = sha256.toLowerCase();
    this.records = removeRecordsByHash(this.records, hash);
    if (this.pendingConfirm && this.pendingConfirm.sha256.toLowerCase() === hash) {
      this.pendingConfirm = null;
    }
  }

  clearHistory(): void {
    this.records = [];
    this.pendingConfirm = null;
  }

  snapshot(): PrintWorkflowSnapshot {
    const loaded = this.loaded ? Object.freeze({ ...this.loaded }) : null;
    const freezeDuplicate = (summary: DuplicateSummary): DuplicateSummary => {
      const records = Object.freeze(summary.records.map(cloneRecord)) as unknown as PrintRecord[];
      return Object.freeze({
        ...summary,
        latest: cloneRecord(summary.latest),
        records,
      }) as DuplicateSummary;
    };
    const duplicate = this.getDuplicate();
    const pendingConfirm = this.pendingConfirm;
    const records = Object.freeze(
      this.records.map(cloneRecord),
    ) as unknown as readonly PrintRecord[];
    return Object.freeze({
      loaded,
      records,
      duplicate: duplicate ? freezeDuplicate(duplicate) : null,
      pendingConfirm: pendingConfirm ? freezeDuplicate(pendingConfirm) : null,
      inFlight: this.inFlight,
    });
  }
}
