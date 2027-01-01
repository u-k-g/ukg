// Uniden R Series WebUSB / Web Serial host bridge for blood-web.
// Compiled to dist/bridge.js and loaded by the page before any bridge call is made.
// No runtime dependencies: only browser APIs (with minimal local type declarations).

export const VID_SILABS = 0x10c4;
export const PID_CP210X = 0xea60;
export const VID_ATTOWAVE = 0x07ad;

export type TransportKind = "webusb" | "webserial";

export interface SerialTransport {
  readonly kind: TransportKind;
  readonly label: string;
  readonly isUsbC: boolean;
  readonly isOpen: boolean;
  open(baudRate: number): Promise<void>;
  setBaudRate(baudRate: number): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  readExact(length: number, timeoutMs: number): Promise<Uint8Array>;
  flush(): void;
  /** Remove and return whatever bytes have already arrived. */
  drain(): Uint8Array;
  close(): Promise<void>;
}

// ── Minimal WebUSB / Web Serial API types (no extra @types package required) ──

interface USBEndpointLike {
  readonly endpointNumber: number;
  readonly direction: "in" | "out";
  readonly type: "bulk" | "interrupt" | "isochronous" | "control";
  readonly packetSize: number;
}

interface USBAlternateInterfaceLike {
  readonly interfaceClass: number;
  readonly endpoints: readonly USBEndpointLike[];
}

interface USBInterfaceLike {
  readonly interfaceNumber: number;
  readonly alternate: USBAlternateInterfaceLike;
}

interface USBConfigurationLike {
  readonly interfaces: readonly USBInterfaceLike[];
}

interface USBControlTransferParametersLike {
  requestType: "standard" | "class" | "vendor";
  recipient: "device" | "interface" | "endpoint" | "other";
  request: number;
  value: number;
  index: number;
}

interface USBInTransferResultLike {
  readonly data?: DataView | null;
  readonly status?: string;
}

interface USBOutTransferResultLike {
  readonly status: string;
  readonly bytesWritten?: number;
}

interface USBDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string;
  readonly opened: boolean;
  readonly configuration: USBConfigurationLike | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  transferIn(endpointNumber: number, length: number): Promise<USBInTransferResultLike>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResultLike>;
  controlTransferOut(
    setup: USBControlTransferParametersLike,
    data?: BufferSource,
  ): Promise<USBOutTransferResultLike>;
}

interface USBLike {
  requestDevice(options: {
    filters?: { vendorId?: number; productId?: number }[];
  }): Promise<USBDeviceLike>;
}

interface NavigatorWithUsb extends Navigator {
  usb?: USBLike;
}

interface SerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialPortLike {
  readonly readable: ReadableStream<Uint8Array> | null;
  readonly writable: WritableStream<Uint8Array> | null;
  open(options: {
    baudRate: number;
    dataBits?: number;
    stopBits?: number;
    parity?: string;
    flowControl?: string;
  }): Promise<void>;
  close(): Promise<void>;
  setSignals?(signals: { dataTerminalReady?: boolean; requestToSend?: boolean }): Promise<void>;
  getInfo?(): SerialPortInfo;
}

interface SerialLike {
  requestPort(options?: {
    filters?: { usbVendorId?: number; usbProductId?: number }[];
  }): Promise<SerialPortLike>;
}

interface NavigatorWithSerial extends Navigator {
  serial?: SerialLike;
}

// ── Byte queue ───────────────────────────────────────────────────────────────

class ByteQueue {
  private chunks: Uint8Array[] = [];
  private total = 0;
  private waiters: (() => void)[] = [];

  push(data: Uint8Array): void {
    if (data.length === 0) return;
    this.chunks.push(data);
    this.total += data.length;
    const list = this.waiters.splice(0);
    for (const w of list) w();
  }

  clear(): void {
    this.chunks = [];
    this.total = 0;
  }

  drain(): Uint8Array {
    const out = new Uint8Array(this.total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    this.clear();
    return out;
  }

  async readExact(length: number, timeoutMs: number): Promise<Uint8Array> {
    if (length === 0) return new Uint8Array(0);
    const deadline = performance.now() + timeoutMs;
    while (this.total < length) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        throw new Error(`Timeout waiting for ${length} bytes (received ${this.total})`);
      }
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          const idx = this.waiters.indexOf(onData);
          if (idx >= 0) this.waiters.splice(idx, 1);
          resolve();
        }, remaining);
        const onData = () => {
          clearTimeout(timer);
          resolve();
        };
        this.waiters.push(onData);
      });
    }

    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const head = this.chunks[0];
      const need = length - offset;
      if (head.length <= need) {
        out.set(head, offset);
        offset += head.length;
        this.chunks.shift();
      } else {
        out.set(head.subarray(0, need), offset);
        this.chunks[0] = head.subarray(need);
        offset += need;
      }
    }
    this.total -= length;
    return out;
  }
}

// ── WebUSB transport ─────────────────────────────────────────────────────────

export class WebUsbTransport implements SerialTransport {
  readonly kind: TransportKind = "webusb";
  readonly label: string;
  readonly isUsbC: boolean;
  private readonly device: USBDeviceLike;
  private ifaceNum = 0;
  private commIfaceNum = 0;
  private inEp = 1;
  private outEp = 1;
  private inPacketSize = 64;
  private isCp210x = true;
  private readonly queue = new ByteQueue();
  private reading = false;
  private closed = false;

  get isOpen(): boolean {
    return !this.closed && this.device.opened;
  }

  constructor(device: USBDeviceLike) {
    this.device = device;
    this.isUsbC = device.vendorId === VID_ATTOWAVE;
    this.isCp210x = device.vendorId === VID_SILABS;
    const vid = device.vendorId.toString(16).padStart(4, "0");
    const pid = device.productId.toString(16).padStart(4, "0");
    this.label = `${device.productName || "Uniden USB"} (${vid}:${pid})`;
  }

  async open(baudRate: number): Promise<void> {
    if (!this.device.opened) {
      await this.device.open();
    }
    if (this.device.configuration === null) {
      await this.device.selectConfiguration(1);
    }

    const config = this.device.configuration;
    if (!config) throw new Error("No active USB configuration");

    let foundData = false;
    for (const iface of config.interfaces) {
      const alt = iface.alternate;
      if (alt.interfaceClass === 0x02) {
        this.commIfaceNum = iface.interfaceNumber;
      }
      const inEp = alt.endpoints.find((e) => e.direction === "in" && e.type === "bulk");
      const outEp = alt.endpoints.find((e) => e.direction === "out" && e.type === "bulk");
      if (inEp && outEp) {
        this.ifaceNum = iface.interfaceNumber;
        this.inEp = inEp.endpointNumber;
        this.outEp = outEp.endpointNumber;
        this.inPacketSize = Math.max(inEp.packetSize || 64, 64);
        foundData = true;
        break;
      }
    }
    if (!foundData) {
      throw new Error("Could not locate bulk IN/OUT endpoints on USB device");
    }

    try {
      await this.device.claimInterface(this.ifaceNum);
      if (!this.isCp210x && this.commIfaceNum !== this.ifaceNum) {
        try {
          await this.device.claimInterface(this.commIfaceNum);
        } catch {
          // Comm interface may not be separate
        }
      }
    } catch (err) {
      throw new Error(
        `WebUSB could not claim interface ${this.ifaceNum}. If the OS serial driver claimed this device, use Connect (Web Serial). (${err instanceof Error ? err.message : String(err)})`,
      );
    }

    if (this.isCp210x) {
      // CP210x: enable UART, 8N1, assert DTR+RTS, purge FIFOs
      await this.cp210xCtrl(0x00, 0x0001); // IFC_ENABLE
      await this.cp210xCtrl(0x03, 0x0800); // SET_LINE_CTL (8N1)
      await this.cp210xCtrl(0x07, 0x0303); // SET_MHS (DTR+RTS high)
      await this.cp210xCtrl(0x12, 0x000f); // PURGE TX+RX
    } else {
      // CDC-ACM: assert DTR+RTS
      await this.device.controlTransferOut({
        requestType: "class",
        recipient: "interface",
        request: 0x22,
        value: 0x0003,
        index: this.commIfaceNum,
      });
    }

    await this.setBaudRate(baudRate);
    this.closed = false;
    this.startReadLoop();
  }

  private async cp210xCtrl(request: number, value: number, data?: Uint8Array): Promise<void> {
    await this.device.controlTransferOut(
      {
        requestType: "vendor",
        recipient: "interface",
        request,
        value,
        index: this.ifaceNum,
      },
      data
        ? (data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
        : undefined,
    );
  }

  async setBaudRate(baudRate: number): Promise<void> {
    if (this.isCp210x) {
      const buf = new Uint8Array(4);
      new DataView(buf.buffer).setUint32(0, baudRate, true);
      await this.cp210xCtrl(0x1e, 0, buf); // SET_BAUDRATE
    } else {
      const buf = new Uint8Array(7);
      new DataView(buf.buffer).setUint32(0, baudRate, true);
      buf[4] = 0; // 1 stop bit
      buf[5] = 0; // no parity
      buf[6] = 8; // 8 data bits
      await this.device.controlTransferOut(
        {
          requestType: "class",
          recipient: "interface",
          request: 0x20, // SET_LINE_CODING
          value: 0,
          index: this.commIfaceNum,
        },
        buf.buffer,
      );
    }
  }

  private startReadLoop(): void {
    if (this.reading) return;
    this.reading = true;
    const loop = async () => {
      while (!this.closed && this.device.opened) {
        try {
          const res = await this.device.transferIn(this.inEp, this.inPacketSize);
          if (res.data && res.data.byteLength > 0) {
            const copy = new Uint8Array(res.data.byteLength);
            copy.set(new Uint8Array(res.data.buffer, res.data.byteOffset, res.data.byteLength));
            this.queue.push(copy);
          }
        } catch {
          if (this.closed) break;
          await new Promise((r) => setTimeout(r, 20));
        }
      }
      this.reading = false;
    };
    void loop();
  }

  async write(data: Uint8Array): Promise<void> {
    const buf = data.buffer.slice(
      data.byteOffset,
      data.byteOffset + data.byteLength,
    ) as ArrayBuffer;
    const res = await this.device.transferOut(this.outEp, buf);
    if (res.status !== "ok") {
      throw new Error(`USB transferOut failed: ${res.status}`);
    }
  }

  readExact(length: number, timeoutMs: number): Promise<Uint8Array> {
    return this.queue.readExact(length, timeoutMs);
  }

  flush(): void {
    this.queue.clear();
  }

  drain(): Uint8Array {
    return this.queue.drain();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.clear();
    if (this.device.opened) {
      try {
        if (this.isCp210x) {
          await this.cp210xCtrl(0x00, 0x0000);
        }
      } catch {
        // Ignore teardown errors
      }
      try {
        await this.device.releaseInterface(this.ifaceNum);
      } catch {
        // Ignore
      }
      try {
        await this.device.close();
      } catch {
        // Ignore
      }
    }
  }
}

// ── Web Serial transport ─────────────────────────────────────────────────────

export class WebSerialTransport implements SerialTransport {
  readonly kind: TransportKind = "webserial";
  readonly label: string;
  readonly isUsbC: boolean;
  private readonly port: SerialPortLike;
  private readonly queue = new ByteQueue();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private closed = false;
  private opened = false;

  get isOpen(): boolean {
    return this.opened && !this.closed;
  }

  constructor(port: SerialPortLike) {
    this.port = port;
    const info = port.getInfo?.();
    this.isUsbC = info?.usbVendorId === VID_ATTOWAVE;
    const vid = info?.usbVendorId?.toString(16).padStart(4, "0") ?? "????";
    const pid = info?.usbProductId?.toString(16).padStart(4, "0") ?? "????";
    this.label = `Serial Port (${vid}:${pid})`;
  }

  async open(baudRate: number): Promise<void> {
    await this.port.open({
      baudRate,
      dataBits: 8,
      stopBits: 1,
      parity: "none",
      flowControl: "none",
    });
    if (this.port.setSignals) {
      try {
        await this.port.setSignals({ dataTerminalReady: true, requestToSend: true });
      } catch {
        // Some drivers ignore manual signal assertion
      }
    }
    this.closed = false;
    this.opened = true;
    this.startReadLoop();
  }

  async setBaudRate(baudRate: number): Promise<void> {
    await this.stopReadLoop();
    await this.port.close();
    await this.open(baudRate);
  }

  private startReadLoop(): void {
    if (!this.port.readable) return;
    const reader = this.port.readable.getReader();
    this.reader = reader;
    const loop = async () => {
      try {
        while (!this.closed) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && value.length > 0) {
            this.queue.push(value.slice());
          }
        }
      } catch {
        // Port closed or cancelled
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // Ignore
        }
        if (this.reader === reader) this.reader = null;
      }
    };
    void loop();
  }

  private async stopReadLoop(): Promise<void> {
    this.closed = true;
    if (this.reader) {
      try {
        await this.reader.cancel();
      } catch {
        // Ignore
      }
      this.reader = null;
    }
  }

  async write(data: Uint8Array): Promise<void> {
    if (!this.port.writable) throw new Error("Serial port is not writable");
    const writer = this.port.writable.getWriter();
    try {
      await writer.write(data);
    } finally {
      writer.releaseLock();
    }
  }

  readExact(length: number, timeoutMs: number): Promise<Uint8Array> {
    return this.queue.readExact(length, timeoutMs);
  }

  flush(): void {
    this.queue.clear();
  }

  drain(): Uint8Array {
    return this.queue.drain();
  }

  async close(): Promise<void> {
    await this.stopReadLoop();
    this.opened = false;
    this.queue.clear();
    try {
      await this.port.close();
    } catch {
      // Ignore
    }
  }
}

// ── Feature detection / pickers ──────────────────────────────────────────────

export function hasWebUsb(): boolean {
  return typeof navigator !== "undefined" && "usb" in navigator;
}

export function hasWebSerial(): boolean {
  return typeof navigator !== "undefined" && "serial" in (navigator as NavigatorWithSerial);
}

// ── Timezone detection (exact logic from src/App.tsx) ────────────────────────

export function detectBrowserTimezone(): { gmt: number; dstOn: boolean; label: string } {
  const now = new Date();
  const jan = new Date(now.getFullYear(), 0, 1).getTimezoneOffset();
  const jul = new Date(now.getFullYear(), 6, 1).getTimezoneOffset();
  const stdOffsetMin = Math.max(jan, jul);
  const dstOn = now.getTimezoneOffset() < stdOffsetMin;
  const gmtRaw = Math.max(-12, Math.min(12, Math.round(-stdOffsetMin / 60)));
  const gmt = gmtRaw === 0 ? 0 : gmtRaw;
  const sign = gmt >= 0 ? `+${gmt}` : String(gmt);
  return { gmt, dstOn, label: `GMT${sign}, DST ${dstOn ? "On" : "Off"}` };
}

// ── Bridge dispatch ──────────────────────────────────────────────────────────

let active: SerialTransport | null = null;
let sendFn: HostSend | null = null;

const te = new TextEncoder();

function expectPayload(method: string, payload: Uint8Array, expected: number): void {
  if (!(payload instanceof Uint8Array)) {
    throw new Error(`Invalid payload for ${method}: expected Uint8Array`);
  }
  if (payload.byteLength !== expected) {
    throw new Error(
      `Invalid payload for ${method}: expected ${expected} bytes, got ${payload.byteLength}`,
    );
  }
}

function readU32LE(method: string, payload: Uint8Array, offset: number): number {
  if (payload.byteLength < offset + 4) {
    throw new Error(
      `Invalid payload for ${method}: expected at least ${offset + 4} bytes, got ${payload.byteLength}`,
    );
  }
  return new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint32(
    offset,
    true,
  );
}

function requireTransport(method: string): SerialTransport {
  if (!active) {
    throw new Error(`No device selected for ${method}. Call device.pick first.`);
  }
  return active;
}

function encodePick(transport: SerialTransport): Uint8Array {
  const label = te.encode(transport.label);
  const out = new Uint8Array(1 + label.byteLength);
  out[0] = transport.isUsbC ? 1 : 0;
  out.set(label, 1);
  return out;
}

function encodeTimezone(): Uint8Array {
  const tz = detectBrowserTimezone();
  const label = te.encode(tz.label);
  const out = new Uint8Array(2 + label.byteLength);
  out[0] = tz.gmt & 0xff;
  out[1] = tz.dstOn ? 1 : 0;
  out.set(label, 2);
  return out;
}

const EMPTY = new Uint8Array(0);

export async function handleBridgeCall(method: string, payload: Uint8Array): Promise<Uint8Array> {
  switch (method) {
    case "time.monotonic": {
      expectPayload(method, payload, 0);
      const now = Math.floor(performance.now());
      const out = new Uint8Array(8);
      new DataView(out.buffer).setBigUint64(0, BigInt(now), true);
      return out;
    }

    case "device.probe": {
      expectPayload(method, payload, 0);
      const ua =
        typeof navigator !== "undefined" && typeof navigator.userAgent === "string"
          ? te.encode(navigator.userAgent)
          : EMPTY;
      const out = new Uint8Array(2 + ua.length);
      out[0] = hasWebUsb() ? 1 : 0;
      out[1] = hasWebSerial() ? 1 : 0;
      out.set(ua, 2);
      return out;
    }

    case "device.pick": {
      expectPayload(method, payload, 1);
      const kind = payload[0];
      if (kind !== 0 && kind !== 1) {
        throw new Error(`Unknown device kind: ${kind}`);
      }

      // Close the previous transport without awaiting, then invoke the browser
      // picker synchronously before any await so user activation is preserved.
      const old = active;
      active = null;
      if (old) {
        try {
          void old.close().catch(() => {});
        } catch {
          // Ignore teardown errors
        }
      }

      if (kind === 0) {
        if (!hasWebUsb()) {
          throw new Error("WebUSB is not supported in this browser. Use Chrome or Edge.");
        }
        const nav = globalThis.navigator as NavigatorWithUsb;
        if (!nav.usb) {
          throw new Error("WebUSB is not supported in this browser. Use Chrome or Edge.");
        }
        const device = await nav.usb.requestDevice({
          filters: [{ vendorId: VID_SILABS, productId: PID_CP210X }, { vendorId: VID_ATTOWAVE }],
        });
        const transport = new WebUsbTransport(device);
        active = transport;
        return encodePick(transport);
      }

      if (!hasWebSerial()) {
        throw new Error("Web Serial is not supported in this browser. Use Chrome or Edge.");
      }
      const nav = globalThis.navigator as NavigatorWithSerial;
      if (!nav.serial) {
        throw new Error("Web Serial is not supported in this browser. Use Chrome or Edge.");
      }
      const port = await nav.serial.requestPort({
        filters: [{ usbVendorId: VID_SILABS }, { usbVendorId: VID_ATTOWAVE }],
      });
      const transport = new WebSerialTransport(port);
      active = transport;
      return encodePick(transport);
    }

    case "device.open": {
      expectPayload(method, payload, 4);
      const baud = readU32LE(method, payload, 0);
      const transport = requireTransport(method);
      await transport.open(baud);
      return EMPTY;
    }

    case "device.set_baud": {
      expectPayload(method, payload, 4);
      const baud = readU32LE(method, payload, 0);
      const transport = requireTransport(method);
      await transport.setBaudRate(baud);
      return EMPTY;
    }

    case "device.write": {
      const transport = requireTransport(method);
      await transport.write(payload);
      return EMPTY;
    }

    case "device.read_exact": {
      expectPayload(method, payload, 8);
      const length = readU32LE(method, payload, 0);
      const timeoutMs = readU32LE(method, payload, 4);
      const transport = requireTransport(method);
      return transport.readExact(length, timeoutMs);
    }

    case "device.flush": {
      expectPayload(method, payload, 0);
      requireTransport(method).flush();
      return EMPTY;
    }

    case "device.drain": {
      expectPayload(method, payload, 0);
      return requireTransport(method).drain();
    }

    case "device.close": {
      expectPayload(method, payload, 0);
      const transport = active;
      active = null;
      if (transport) await transport.close();
      return EMPTY;
    }

    case "intl.timezone": {
      expectPayload(method, payload, 0);
      return encodeTimezone();
    }

    default:
      throw new Error(`Unknown bridge method: ${method}`);
  }
}

// ── Host bridge registration ─────────────────────────────────────────────────

type HostSend = (key: string, payload?: Uint8Array) => void;
interface HostBridge {
  call(method: string, payload: Uint8Array): Promise<Uint8Array> | Uint8Array;
}
interface BridgeGlobal {
  __bwHostBridge?: HostBridge;
  __bwHostAttach?: (send: HostSend) => void;
  __bwHostSend?: HostSend;
}

const bridgeGlobal = globalThis as typeof globalThis & BridgeGlobal;

bridgeGlobal.__bwHostBridge = {
  call(method: string, payload: Uint8Array) {
    return handleBridgeCall(method, payload);
  },
};

bridgeGlobal.__bwHostAttach = (send: HostSend) => {
  sendFn = send;
};

if (typeof bridgeGlobal.__bwHostSend === "function") {
  bridgeGlobal.__bwHostAttach(bridgeGlobal.__bwHostSend);
}

export { sendFn };
