import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import {
  appendRecord,
  pruneRecords,
  removeRecordsByHash,
  sha256Hex,
  summarizeDuplicate,
} from "../src/history.ts";
import { decodeSettings, defaults, encodeSettings, normalizeOptions } from "../src/settings.ts";
import {
  chunkBytes,
  formatTransportError,
  PageSendError,
  sendPageJobs,
  WebSerialTransport,
  WebUsbTransport,
  type SerialPortLike,
  type UsbConfigurationLike,
  type UsbDeviceLike,
  type UsbOutTransferResultLike,
} from "../src/transport.ts";
import {
  MAX_HEAD_WIDTH_MM,
  type PrintRecord,
  type PrinterTransport,
  type Settings,
} from "../src/types.ts";

const HASHES = ["a".repeat(64), "b".repeat(64), "c".repeat(64), "d".repeat(64)] as const;

function numericString(min: number, max: number): Gen<string> {
  return gen.int(min, max).map((value) => String(value));
}

const validSettingsGen: Gen<Settings> = gen.record({
  unit: gen.constantFrom("in", "mm"),
  width: numericString(1, 1000),
  height: numericString(1, 1000),
  reg: gen.constantFrom("gap", "bline", "continuous", "current"),
  gap: numericString(0, 1000),
  speed: gen.constantFrom("2", "3", "4", "5", "6"),
  density: numericString(0, 15),
  direction: gen.constantFrom("1", "0"),
  rotation: gen.constantFrom("0", "90", "180", "270"),
  fit: gen.constantFrom("contain", "cover", "stretch"),
  mono: gen.constantFrom("threshold", "dither"),
  threshold: numericString(0, 255),
  offsetX: numericString(0, 4096),
  offsetY: numericString(0, 4096),
  copies: numericString(1, 999),
});

const settingKeys = Object.keys(defaults) as (keyof Settings)[];

const invalidStringByKey: Record<keyof Settings, string> = {
  unit: "yd",
  width: "0",
  height: "1001",
  reg: "nope",
  gap: "-1",
  speed: "9",
  density: "16",
  direction: "2",
  rotation: "45",
  fit: "fill",
  mono: "halftone",
  threshold: "256",
  offsetX: "-1",
  offsetY: "4097",
  copies: "0",
};

const corruptSettingsGen = gen
  .tuple(validSettingsGen, gen.constantFrom(...settingKeys), gen.bool())
  .map(([settings, key, nonString]) => {
    const corrupted: Record<string, unknown> = {
      ...settings,
      [key]: nonString ? 123 : invalidStringByKey[key],
    };
    const expected: Settings = { ...settings, [key]: defaults[key] };
    return { corrupted, expected };
  });

const wildNumericStringGen: Gen<string> = gen.oneOf(
  gen.int(-100000, 100000).map((value) => String(value)),
  gen.constantFrom(
    "",
    " ",
    "abc",
    "NaN",
    "Infinity",
    "-Infinity",
    "1e9",
    "-1e9",
    "0.001",
    "999999999999999999999",
  ),
);

const wildSettingsGen: Gen<Settings> = gen.record({
  unit: gen.constantFrom("in", "mm", "mm", "yd", ""),
  width: wildNumericStringGen,
  height: wildNumericStringGen,
  reg: gen.constantFrom("gap", "bline", "continuous", "current", "nope"),
  gap: wildNumericStringGen,
  speed: wildNumericStringGen,
  density: wildNumericStringGen,
  direction: gen.constantFrom("0", "1", "2", ""),
  rotation: gen.constantFrom("0", "90", "180", "270", "45", ""),
  fit: gen.constantFrom("contain", "cover", "stretch", "fill"),
  mono: gen.constantFrom("threshold", "dither", "halftone"),
  threshold: wildNumericStringGen,
  offsetX: wildNumericStringGen,
  offsetY: wildNumericStringGen,
  copies: wildNumericStringGen,
});

const chunkCaseGen = gen
  .tuple(gen.bytes({ minLength: 0, maxLength: 256 }), gen.int(1, 64))
  .map(([bytes, chunkSize]) => ({ bytes: new Uint8Array(bytes), chunkSize }));

const recordFieldsGen = gen.record({
  sha256: gen.constantFrom(...HASHES),
  name: gen.constantFrom("alpha.pdf", "beta.png", "gamma.pdf", "renamed.pdf"),
  kind: gen.constantFrom("pdf", "image"),
  size: gen.int(0, 100000),
  pages: gen.array(gen.int(1, 20), { minLength: 1, maxLength: 3 }),
  copies: gen.int(1, 999),
  transport: gen.constantFrom("usb", "bluetooth"),
  printedAt: gen.int(0, 20),
  settings: gen.record({
    widthMm: gen.int(10, 108),
    heightMm: gen.int(10, 300),
    reg: gen.constantFrom("gap", "bline", "continuous", "current"),
  }),
});

const historyCaseGen = gen.record({
  records: gen.array(recordFieldsGen, { minLength: 0, maxLength: 18 }).map((items) =>
    items.map((item, index): PrintRecord => ({
      id: `r${String(index).padStart(2, "0")}`,
      ...item,
    })),
  ),
  limit: gen.int(0, 12),
});

function makeRecord(overrides: Partial<PrintRecord> = {}): PrintRecord {
  return {
    id: "rec-1",
    sha256: HASHES[0],
    name: "invoice.pdf",
    kind: "pdf",
    size: 1024,
    pages: [1],
    copies: 1,
    transport: "usb",
    printedAt: 10,
    settings: { widthMm: 100, heightMm: 150, reg: "gap" },
    ...overrides,
  };
}

type FakeSerialPort = SerialPortLike & {
  events: string[];
  openCalls: { baudRate: number }[];
  closeCalls: number;
  readyCount: number;
  releaseCount: number;
  written: Uint8Array[];
};

function createFakeSerialPort(): FakeSerialPort {
  const events: string[] = [];
  const openCalls: { baudRate: number }[] = [];
  const written: Uint8Array[] = [];
  const port: FakeSerialPort = {
    writable: null,
    events,
    openCalls,
    closeCalls: 0,
    readyCount: 0,
    releaseCount: 0,
    written,
    async open(options: { baudRate: number }): Promise<void> {
      events.push("open");
      openCalls.push(options);
    },
    async close(): Promise<void> {
      events.push("close");
      port.closeCalls++;
    },
  };
  port.writable = {
    getWriter() {
      events.push("getWriter");
      return {
        get ready() {
          port.readyCount++;
          events.push("ready");
          return Promise.resolve();
        },
        async write(chunk: Uint8Array) {
          events.push(`write:${chunk.length}`);
          written.push(new Uint8Array(chunk));
        },
        releaseLock() {
          events.push("releaseLock");
          port.releaseCount++;
        },
      } as unknown as WritableStreamDefaultWriter<Uint8Array>;
    },
  } as unknown as WritableStream<Uint8Array>;
  return port;
}

type UsbTransferFn = (
  endpointNumber: number,
  bytes: Uint8Array,
  index: number,
) => UsbOutTransferResultLike;

class FakeUsbDevice implements UsbDeviceLike {
  opened: boolean;
  productName: string | null = "JADENS Fake Printer";
  manufacturerName: string | null = "JADENS";
  readonly vendorId = 0x09c6;
  readonly productId = 0x0426;
  configuration: UsbConfigurationLike | null;
  events: string[] = [];
  openCalls = 0;
  selectCalls: number[] = [];
  claimCalls: number[] = [];
  releaseCalls: number[] = [];
  closeCalls = 0;
  transfers: { endpointNumber: number; bytes: Uint8Array }[] = [];
  private readonly configured: UsbConfigurationLike | null;
  private readonly transferImpl: UsbTransferFn | null;

  constructor(
    configuration: UsbConfigurationLike | null,
    options: {
      opened?: boolean;
      selectOnOpen?: boolean;
      transfer?: UsbTransferFn;
    } = {},
  ) {
    this.configured = configuration;
    this.configuration = options.selectOnOpen ? null : configuration;
    this.opened = options.opened ?? false;
    this.transferImpl = options.transfer ?? null;
  }

  async open(): Promise<void> {
    this.events.push("open");
    this.openCalls++;
    this.opened = true;
  }

  async selectConfiguration(configurationValue: number): Promise<void> {
    this.events.push(`selectConfiguration:${configurationValue}`);
    this.selectCalls.push(configurationValue);
    this.configuration = this.configured;
  }

  async claimInterface(interfaceNumber: number): Promise<void> {
    this.events.push(`claimInterface:${interfaceNumber}`);
    this.claimCalls.push(interfaceNumber);
  }

  async releaseInterface(interfaceNumber: number): Promise<void> {
    this.events.push(`releaseInterface:${interfaceNumber}`);
    this.releaseCalls.push(interfaceNumber);
  }

  async close(): Promise<void> {
    this.events.push("close");
    this.closeCalls++;
    this.opened = false;
  }

  async transferOut(endpointNumber: number, data: BufferSource): Promise<UsbOutTransferResultLike> {
    let bytes: Uint8Array;
    if (data instanceof Uint8Array) {
      bytes = new Uint8Array(data);
    } else if (ArrayBuffer.isView(data)) {
      bytes = new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    } else {
      bytes = new Uint8Array(data.slice(0));
    }
    const index = this.transfers.length;
    this.events.push(`transferOut:${endpointNumber}:${bytes.length}`);
    this.transfers.push({ endpointNumber, bytes });
    if (this.transferImpl) return this.transferImpl(endpointNumber, bytes, index);
    return { status: "ok", bytesWritten: bytes.length };
  }
}

describe("storage property tests", () => {
  propTest(
    "encodeSettings and decodeSettings round-trip valid settings",
    property(validSettingsGen, (settings) => {
      expect(decodeSettings(encodeSettings(settings))).toEqual(settings);
    }),
  );

  propTest(
    "decodeSettings falls back to defaults for corrupt or out-of-range fields",
    property(corruptSettingsGen, ({ corrupted, expected }) => {
      expect(decodeSettings(JSON.stringify(corrupted))).toEqual(expected);
    }),
  );

  propTest(
    "normalizeOptions clamps width, copies, density and threshold",
    property(wildSettingsGen, (settings) => {
      const options = normalizeOptions(settings);
      expect(Number.isFinite(options.widthMm)).toBe(true);
      expect(options.widthMm).toBeGreaterThanOrEqual(10);
      expect(options.widthMm).toBeLessThanOrEqual(MAX_HEAD_WIDTH_MM);
      expect(options.copies).toBeGreaterThanOrEqual(1);
      expect(options.copies).toBeLessThanOrEqual(999);
      expect(Number.isInteger(options.copies)).toBe(true);
      expect(options.density).toBeGreaterThanOrEqual(0);
      expect(options.density).toBeLessThanOrEqual(15);
      expect(options.threshold).toBeGreaterThanOrEqual(0);
      expect(options.threshold).toBeLessThanOrEqual(255);
      expect(options.heightMm).toBeGreaterThanOrEqual(10);
      expect(options.heightMm).toBeLessThanOrEqual(300);
      expect(options.gapMm).toBeGreaterThanOrEqual(0);
      expect(options.gapMm).toBeLessThanOrEqual(25.4);
      expect(options.speed).toBeGreaterThanOrEqual(2);
      expect(options.speed).toBeLessThanOrEqual(6);
      expect(options.offsetX).toBeGreaterThanOrEqual(0);
      expect(options.offsetX).toBeLessThanOrEqual(4096);
      expect(options.offsetY).toBeGreaterThanOrEqual(0);
      expect(options.offsetY).toBeLessThanOrEqual(4096);
    }),
  );

  propTest(
    "chunkBytes yields non-empty bounded chunks that concatenate to the original bytes",
    property(chunkCaseGen, ({ bytes, chunkSize }) => {
      const chunks = chunkBytes(bytes, chunkSize);
      if (bytes.length === 0) {
        expect(chunks.length).toBe(0);
        return;
      }
      expect(chunks.length).toBe(Math.ceil(bytes.length / chunkSize));
      let total = 0;
      for (const chunk of chunks) {
        expect(chunk.length).toBeGreaterThan(0);
        expect(chunk.length).toBeLessThanOrEqual(chunkSize);
        total += chunk.length;
      }
      expect(total).toBe(bytes.length);
      const joined = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        joined.set(chunk, offset);
        offset += chunk.length;
      }
      expect(Array.from(joined)).toEqual(Array.from(bytes));
    }),
  );

  propTest(
    "appendRecord, pruneRecords, summarizeDuplicate and removeRecordsByHash agree with history invariants",
    property(historyCaseGen, ({ records, limit }) => {
      let applied: PrintRecord[] = [];
      for (const record of records) {
        applied = appendRecord(applied, record, limit);
      }

      expect(applied.length).toBeLessThanOrEqual(limit);
      expect(applied.length).toBe(Math.min(records.length, limit));
      for (let i = 1; i < applied.length; i++) {
        const newer = applied[i - 1];
        const older = applied[i];
        const ordered =
          newer.printedAt > older.printedAt ||
          (newer.printedAt === older.printedAt && newer.id >= older.id);
        expect(ordered).toBe(true);
      }
      expect(pruneRecords(records, limit).map((record) => record.id)).toEqual(
        applied.map((record) => record.id),
      );
      expect(pruneRecords(applied, limit).map((record) => record.id)).toEqual(
        applied.map((record) => record.id),
      );

      for (const hash of HASHES) {
        const matching = applied.filter((record) => record.sha256 === hash);
        const summary = summarizeDuplicate(applied, hash);
        if (matching.length === 0) {
          expect(summary).toBeNull();
        } else {
          expect(summary).not.toBeNull();
          expect(summary?.count).toBe(matching.length);
          expect(summary?.sha256).toBe(hash);
          expect(summary?.latest.id).toBe(matching[0].id);
          expect(summary?.records.map((record) => record.id)).toEqual(
            matching.map((record) => record.id),
          );
        }

        const upperSummary = summarizeDuplicate(applied, hash.toUpperCase());
        expect(upperSummary?.count ?? 0).toBe(matching.length);

        const removed = removeRecordsByHash(applied, hash);
        expect(removed.length).toBe(applied.length - matching.length);
        expect(removed.some((record) => record.sha256 === hash)).toBe(false);
        expect(removed.map((record) => record.id)).toEqual(
          applied.filter((record) => record.sha256 !== hash).map((record) => record.id),
        );

        const upperRemoved = removeRecordsByHash(applied, hash.toUpperCase());
        expect(upperRemoved.map((record) => record.id)).toEqual(removed.map((record) => record.id));
      }
    }),
  );
});

describe("history and transport unit tests", () => {
  test("sha256Hex matches node:crypto on known byte vectors", async () => {
    const vectors = [
      {
        bytes: new Uint8Array(),
        hex: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      },
      {
        bytes: new TextEncoder().encode("abc"),
        hex: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
      },
      {
        bytes: new TextEncoder().encode("hello"),
        hex: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      },
    ];
    for (const vector of vectors) {
      expect(createHash("sha256").update(vector.bytes).digest("hex")).toBe(vector.hex);
      expect(await sha256Hex(vector.bytes)).toBe(vector.hex);
    }
    const binary = new Uint8Array([0, 255, 1, 128, 42]);
    expect(await sha256Hex(binary)).toBe(createHash("sha256").update(binary).digest("hex"));
    const arrayBuffer = new TextEncoder().encode("hello printer");
    const expected = createHash("sha256").update(arrayBuffer).digest("hex");
    expect(await sha256Hex(arrayBuffer.slice().buffer)).toBe(expected);
    expect(await sha256Hex(arrayBuffer)).toBe(expected);
  });

  test("identical content under different filenames yields the same hash and duplicate summary", async () => {
    const content = new TextEncoder().encode("same label content");
    const hash = await sha256Hex(content);
    expect(await sha256Hex(new TextEncoder().encode("same label content"))).toBe(hash);
    expect(hash).toBe(createHash("sha256").update(content).digest("hex"));

    const first = makeRecord({ id: "rec-1", sha256: hash, name: "invoice.pdf", printedAt: 1 });
    const second = makeRecord({
      id: "rec-2",
      sha256: hash,
      name: "renamed-copy.pdf",
      printedAt: 2,
    });
    const summary = summarizeDuplicate([first, second], hash);
    expect(summary?.count).toBe(2);
    expect(summary?.latest.id).toBe("rec-2");
    expect(summary?.records.map((record) => record.name)).toEqual([
      "renamed-copy.pdf",
      "invoice.pdf",
    ]);
  });

  test("WebSerialTransport opens, waits for ready, writes bounded chunks, releases lock and closes", async () => {
    const port = createFakeSerialPort();
    const transport = new WebSerialTransport(port, "Test serial", 4);
    expect(transport.kind).toBe("bluetooth");
    expect(transport.label).toBe("Test serial");
    expect(transport.isOpen).toBe(false);
    await expect(transport.write(new Uint8Array([1]))).rejects.toThrow("not open");

    await transport.open(115200);
    expect(port.openCalls).toEqual([{ baudRate: 115200 }]);
    expect(transport.isOpen).toBe(true);
    await transport.open(9600);
    expect(port.openCalls.length).toBe(1);

    const payload = Uint8Array.from({ length: 10 }, (_, index) => index);
    const progress: [number, number][] = [];
    await transport.write(payload, (sent, total) => progress.push([sent, total]));

    expect(port.written.map((chunk) => Array.from(chunk))).toEqual([
      [0, 1, 2, 3],
      [4, 5, 6, 7],
      [8, 9],
    ]);
    expect(port.written.map((chunk) => chunk.length)).toEqual([4, 4, 2]);
    expect(progress).toEqual([
      [4, 10],
      [8, 10],
      [10, 10],
    ]);
    expect(port.readyCount).toBe(3);
    expect(port.releaseCount).toBe(1);
    expect(port.events).toEqual([
      "open",
      "getWriter",
      "ready",
      "write:4",
      "ready",
      "write:4",
      "ready",
      "write:2",
      "releaseLock",
    ]);

    await transport.close();
    expect(transport.isOpen).toBe(false);
    expect(port.closeCalls).toBe(1);
    await transport.close();
    expect(port.closeCalls).toBe(1);
    await expect(transport.write(payload)).rejects.toThrow("closed");
    await expect(transport.open()).rejects.toThrow("closed");
  });

  test("WebUsbTransport prefers printer class 7 bulk OUT and writes chunks then releases and closes", async () => {
    const configuration: UsbConfigurationLike = {
      interfaces: [
        {
          interfaceNumber: 0,
          alternates: [
            {
              interfaceClass: 0xff,
              endpoints: [{ endpointNumber: 1, direction: "out", type: "bulk" }],
            },
          ],
        },
        {
          interfaceNumber: 1,
          alternates: [
            {
              interfaceClass: 0x07,
              endpoints: [
                { endpointNumber: 0x81, direction: "in", type: "bulk" },
                { endpointNumber: 0x02, direction: "out", type: "bulk" },
                { endpointNumber: 0x83, direction: "out", type: "interrupt" },
              ],
            },
          ],
        },
      ],
    };
    const device = new FakeUsbDevice(configuration, { selectOnOpen: true });
    const transport = new WebUsbTransport(device, 4);
    expect(transport.kind).toBe("usb");
    expect(transport.label).toBe("JADENS Fake Printer");
    expect(transport.isOpen).toBe(false);
    await expect(transport.write(new Uint8Array([1]))).rejects.toThrow("not open");

    await transport.open();
    expect(device.openCalls).toBe(1);
    expect(device.selectCalls).toEqual([1]);
    expect(device.claimCalls).toEqual([1]);
    expect(transport.isOpen).toBe(true);
    expect(device.events).toEqual(["open", "selectConfiguration:1", "claimInterface:1"]);

    const progress: [number, number][] = [];
    await transport.write(
      Uint8Array.from({ length: 5 }, (_, index) => index + 1),
      (sent, total) => progress.push([sent, total]),
    );
    expect(device.transfers.map((transfer) => transfer.endpointNumber)).toEqual([2, 2]);
    expect(device.transfers.map((transfer) => Array.from(transfer.bytes))).toEqual([
      [1, 2, 3, 4],
      [5],
    ]);
    expect(progress).toEqual([
      [4, 5],
      [5, 5],
    ]);

    await transport.close();
    expect(device.releaseCalls).toEqual([1]);
    expect(device.closeCalls).toBe(1);
    expect(device.opened).toBe(false);
    expect(transport.isOpen).toBe(false);
    await transport.close();
    expect(device.releaseCalls).toEqual([1]);
    expect(device.closeCalls).toBe(1);
    await expect(transport.write(new Uint8Array([1]))).rejects.toThrow("closed");
  });

  test("WebUsbTransport falls back to the first bulk OUT interface when no printer class exists", async () => {
    const configuration: UsbConfigurationLike = {
      interfaces: [
        {
          interfaceNumber: 3,
          alternate: {
            interfaceClass: 0xff,
            endpoints: [{ endpointNumber: 4, direction: "out", type: "bulk" }],
          },
        },
        {
          interfaceNumber: 5,
          alternates: [
            {
              interfaceClass: 0x02,
              endpoints: [{ endpointNumber: 6, direction: "out", type: "bulk" }],
            },
          ],
        },
      ],
    };
    const device = new FakeUsbDevice(configuration, { opened: true });
    const transport = new WebUsbTransport(device);
    await transport.open();
    expect(device.openCalls).toBe(0);
    expect(device.claimCalls).toEqual([3]);
    await transport.write(Uint8Array.of(7));
    expect(device.transfers[0].endpointNumber).toBe(4);
    await transport.close();
    expect(device.closeCalls).toBe(1);
  });

  test("WebUsbTransport rejects incomplete transfers and stops sending remaining chunks", async () => {
    const configuration: UsbConfigurationLike = {
      interfaces: [
        {
          interfaceNumber: 0,
          alternates: [
            {
              interfaceClass: 0x07,
              endpoints: [{ endpointNumber: 1, direction: "out", type: "bulk" }],
            },
          ],
        },
      ],
    };

    const shortDevice = new FakeUsbDevice(configuration, {
      opened: true,
      transfer: (_endpoint, bytes) => ({ status: "ok", bytesWritten: bytes.length - 1 }),
    });
    const shortTransport = new WebUsbTransport(shortDevice, 4);
    await shortTransport.open();
    await expect(shortTransport.write(Uint8Array.from({ length: 9 }, (_, i) => i))).rejects.toThrow(
      /USB write failed \(status ok, wrote 3 of 4 bytes\)/,
    );
    expect(shortDevice.transfers.length).toBe(1);
    expect(shortDevice.transfers[0].bytes.length).toBe(4);
    await shortTransport.close();

    const stalledDevice = new FakeUsbDevice(configuration, {
      opened: true,
      transfer: () => ({ status: "stall", bytesWritten: 0 }),
    });
    const stalledTransport = new WebUsbTransport(stalledDevice, 4);
    await stalledTransport.open();
    await expect(
      stalledTransport.write(Uint8Array.from({ length: 5 }, (_, i) => i)),
    ).rejects.toThrow(/USB write failed \(status stall, wrote 0 of 4 bytes\)/);
    await stalledTransport.close();
  });

  test("sendPageJobs sends jobs in order and reports progress", async () => {
    const writes: Uint8Array[] = [];
    const transport: PrinterTransport = {
      kind: "usb",
      label: "Fake transport",
      get isOpen() {
        return true;
      },
      async write(bytes) {
        writes.push(new Uint8Array(bytes));
      },
      async close() {},
    };
    const jobs = [
      { page: 2, bytes: Uint8Array.of(1, 2) },
      { page: 5, bytes: Uint8Array.of(3) },
      { page: 7, bytes: Uint8Array.of(4, 5, 6) },
    ];
    const seen: [number, number, number][] = [];
    const sent = await sendPageJobs(transport, jobs, (index, job, total) => {
      seen.push([index, job.page, total]);
    });
    expect(sent).toEqual([2, 5, 7]);
    expect(writes.map((bytes) => Array.from(bytes))).toEqual([[1, 2], [3], [4, 5, 6]]);
    expect(seen).toEqual([
      [0, 2, 3],
      [1, 5, 3],
      [2, 7, 3],
    ]);
  });

  test("sendPageJobs throws PageSendError with sent and failed pages and stops on mid-job failure", async () => {
    const jobs = [
      { page: 1, bytes: Uint8Array.of(1) },
      { page: 3, bytes: Uint8Array.of(3) },
      { page: 4, bytes: Uint8Array.of(4) },
      { page: 9, bytes: Uint8Array.of(9) },
    ];
    const writes: Uint8Array[] = [];
    const transport: PrinterTransport = {
      kind: "usb",
      label: "Failing transport",
      get isOpen() {
        return true;
      },
      async write(bytes) {
        writes.push(new Uint8Array(bytes));
        if (writes.length === 3) throw new Error("cable unplugged");
      },
      async close() {},
    };

    let caught: unknown;
    try {
      await sendPageJobs(transport, jobs);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PageSendError);
    const pageError = caught as PageSendError;
    expect(pageError.name).toBe("PageSendError");
    expect(pageError.sentPages).toEqual([1, 3]);
    expect(pageError.failedPage).toBe(4);
    expect(pageError.totalJobs).toBe(4);
    expect(pageError.message).toContain("Failed to send page 4 (3 of 4).");
    expect(pageError.message).toContain("Pages already sent: 1, 3.");
    expect(pageError.message).toContain("Do not resend those pages.");
    expect(pageError.message).toContain("Page 4 may be incomplete");
    expect((pageError.cause as Error).message).toBe("cable unplugged");
    expect(writes.map((bytes) => Array.from(bytes))).toEqual([[1], [3], [4]]);
    expect(writes.length).toBe(3);
  });

  test("formatTransportError gives distinct helpful messages for standard errors", () => {
    const notFound = formatTransportError(new DOMException("No device", "NotFoundError"), "usb");
    const securityUsb = formatTransportError(new DOMException("denied", "SecurityError"), "usb");
    const securityBluetooth = formatTransportError(
      new DOMException("denied", "SecurityError"),
      "bluetooth",
    );
    const networkUsb = formatTransportError(new DOMException("lost", "NetworkError"), "usb");
    const networkBluetooth = formatTransportError(
      new DOMException("lost", "NetworkError"),
      "bluetooth",
    );
    const unsupportedUsb = formatTransportError(
      new DOMException("nope", "NotSupportedError"),
      "usb",
    );
    const unsupportedBluetooth = formatTransportError(
      new DOMException("nope", "NotSupportedError"),
      "bluetooth",
    );

    expect(notFound).toBe("No printer selected.");
    expect(securityUsb).toContain("USB printer");
    expect(securityUsb).toContain("driver");
    expect(securityBluetooth).toContain("Bluetooth printer");
    expect(securityBluetooth).toContain("permission");
    expect(securityBluetooth).not.toBe(securityUsb);
    expect(networkUsb).toContain("disconnected");
    expect(networkBluetooth).toContain("busy");
    expect(networkBluetooth).not.toBe(networkUsb);
    expect(unsupportedUsb).toContain("Web USB");
    expect(unsupportedBluetooth).toContain("Web Serial");
    expect(unsupportedUsb).toContain("Chrome or Edge");
    expect(new Set([notFound, securityUsb, networkUsb, unsupportedUsb]).size).toBe(4);
    expect(
      new Set([notFound, securityBluetooth, networkBluetooth, unsupportedBluetooth]).size,
    ).toBe(4);
    expect(formatTransportError(new Error("custom failure"), "usb")).toBe("custom failure");
  });
});
