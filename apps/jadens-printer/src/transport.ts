import type { PrinterTransport, TransportKind } from "./types.ts";

export const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";
export const JADENS_VID = 0x09c6;
export const JADENS_PID_268 = 0x0426;
export const USB_PRINTER_CLASS = 0x07;
export const DEFAULT_SERIAL_CHUNK = 1024;
export const DEFAULT_USB_CHUNK = 16384;

export interface SerialPortInfo {
  usbVendorId?: number;
  usbProductId?: number;
  bluetoothServiceClassId?: string;
}

export interface SerialPortLike {
  writable: WritableStream<Uint8Array> | null;
  open(options: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
  getInfo?(): SerialPortInfo;
  addEventListener?(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): void;
  removeEventListener?(
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ): void;
}

interface SerialPortFilter {
  bluetoothServiceClassId?: string;
  usbVendorId?: number;
  usbProductId?: number;
}

interface SerialPortRequestOptions {
  filters?: SerialPortFilter[];
  allowedBluetoothServiceClassIds?: string[];
}

interface SerialLike {
  requestPort(options?: SerialPortRequestOptions): Promise<SerialPortLike>;
}

export interface UsbEndpointLike {
  readonly endpointNumber: number;
  readonly direction: "in" | "out";
  readonly type: "bulk" | "interrupt" | "isochronous";
}

export interface UsbAlternateInterfaceLike {
  readonly interfaceClass: number;
  readonly endpoints: readonly UsbEndpointLike[];
}

export interface UsbInterfaceLike {
  readonly interfaceNumber: number;
  readonly alternates?: readonly UsbAlternateInterfaceLike[];
  readonly alternate?: UsbAlternateInterfaceLike;
}

export interface UsbConfigurationLike {
  readonly interfaces: readonly UsbInterfaceLike[];
}

export interface UsbOutTransferResultLike {
  readonly status: "ok" | "stall" | "babble";
  readonly bytesWritten: number;
}

export interface UsbDeviceLike {
  readonly opened: boolean;
  readonly productName: string | null;
  readonly manufacturerName: string | null;
  readonly vendorId: number;
  readonly productId: number;
  readonly configuration: UsbConfigurationLike | null;
  open(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  releaseInterface(interfaceNumber: number): Promise<void>;
  close(): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<UsbOutTransferResultLike>;
}

export function chunkBytes(bytes: Uint8Array, chunkSize: number): Uint8Array[] {
  if (!Number.isInteger(chunkSize) || chunkSize < 1) {
    throw new RangeError(`chunkSize must be a positive integer (got ${chunkSize}).`);
  }
  if (bytes.length === 0) return [];
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(bytes.subarray(offset, Math.min(offset + chunkSize, bytes.length)));
  }
  return chunks;
}

function getSerial(): SerialLike | undefined {
  const nav = globalThis.navigator as (Navigator & { serial?: SerialLike }) | undefined;
  return nav?.serial;
}

export function hasWebSerial(): boolean {
  return typeof getSerial()?.requestPort === "function";
}

export function hasWebUsb(): boolean {
  const nav = globalThis.navigator as (Navigator & { usb?: USB }) | undefined;
  return typeof nav?.usb?.requestDevice === "function";
}

export class WebSerialTransport implements PrinterTransport {
  readonly kind = "bluetooth" as const;
  readonly label: string;
  readonly chunkSize: number;
  private readonly port: SerialPortLike;
  private openState = false;
  private closed = false;

  constructor(port: SerialPortLike, label = "Bluetooth serial", chunkSize = DEFAULT_SERIAL_CHUNK) {
    this.port = port;
    this.label = label;
    this.chunkSize = chunkSize;
  }

  get isOpen(): boolean {
    return this.openState && !this.closed;
  }

  async open(baudRate = 9600): Promise<void> {
    if (this.closed) throw new Error("Bluetooth transport is closed.");
    if (this.openState) return;
    await this.port.open({ baudRate });
    this.openState = true;
  }

  async write(
    bytes: Uint8Array,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<void> {
    if (this.closed) throw new Error("Bluetooth transport is closed.");
    if (!this.openState) throw new Error("Bluetooth transport is not open.");
    const writable = this.port.writable;
    if (!writable) throw new Error("Serial port is not writable.");
    const writer = writable.getWriter();
    let sent = 0;
    try {
      for (const chunk of chunkBytes(bytes, this.chunkSize)) {
        await writer.ready;
        await writer.write(chunk);
        sent += chunk.length;
        onProgress?.(sent, bytes.length);
      }
    } finally {
      try {
        writer.releaseLock();
      } catch {
        /* the stream errored while writing */
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.openState = false;
    try {
      await this.port.close();
    } catch {
      /* the port is already disconnected */
    }
  }
}

type EndpointChoice = {
  interfaceNumber: number;
  outEndpointNumber: number;
};

function findBulkOutEndpoint(configuration: UsbConfigurationLike): EndpointChoice | null {
  let printerChoice: EndpointChoice | null = null;
  let fallbackChoice: EndpointChoice | null = null;
  for (const iface of configuration.interfaces) {
    const alternates =
      iface.alternates && iface.alternates.length > 0
        ? iface.alternates
        : iface.alternate
          ? [iface.alternate]
          : [];
    for (const alternate of alternates) {
      const endpoint = alternate.endpoints.find(
        (ep) => ep.type === "bulk" && ep.direction === "out",
      );
      if (!endpoint) continue;
      const choice: EndpointChoice = {
        interfaceNumber: iface.interfaceNumber,
        outEndpointNumber: endpoint.endpointNumber,
      };
      if (alternate.interfaceClass === USB_PRINTER_CLASS) {
        printerChoice ??= choice;
        break;
      }
      fallbackChoice ??= choice;
    }
    if (printerChoice) break;
  }
  return printerChoice ?? fallbackChoice;
}

export class WebUsbTransport implements PrinterTransport {
  readonly kind = "usb" as const;
  readonly label: string;
  readonly chunkSize: number;
  private readonly device: UsbDeviceLike;
  private interfaceNumber: number | null = null;
  private outEndpointNumber: number | null = null;
  private openState = false;
  private closed = false;

  constructor(device: UsbDeviceLike, chunkSize = DEFAULT_USB_CHUNK) {
    this.device = device;
    this.label = device.productName?.trim() || "USB printer";
    this.chunkSize = chunkSize;
  }

  get isOpen(): boolean {
    return this.openState && !this.closed;
  }

  async open(): Promise<void> {
    if (this.closed) throw new Error("USB transport is closed.");
    if (this.openState) return;
    let claimedInterface: number | null = null;
    try {
      if (!this.device.opened) await this.device.open();
      if (this.device.configuration === null) await this.device.selectConfiguration(1);
      const configuration = this.device.configuration;
      if (!configuration) throw new Error("USB device has no configuration.");
      const choice = findBulkOutEndpoint(configuration);
      if (!choice) {
        throw new Error(`No bulk OUT endpoint found on USB device "${this.label}".`);
      }
      await this.device.claimInterface(choice.interfaceNumber);
      claimedInterface = choice.interfaceNumber;
      this.interfaceNumber = choice.interfaceNumber;
      this.outEndpointNumber = choice.outEndpointNumber;
      this.openState = true;
    } catch (error) {
      this.interfaceNumber = null;
      this.outEndpointNumber = null;
      this.openState = false;
      if (claimedInterface !== null && this.device.opened) {
        try {
          await this.device.releaseInterface(claimedInterface);
        } catch {
          /* ignore cleanup failure */
        }
      }
      if (this.device.opened) {
        try {
          await this.device.close();
        } catch {
          /* ignore cleanup failure */
        }
      }
      throw error;
    }
  }

  async write(
    bytes: Uint8Array,
    onProgress?: (sent: number, total: number) => void,
  ): Promise<void> {
    if (this.closed) throw new Error("USB transport is closed.");
    if (!this.openState || this.outEndpointNumber === null) {
      throw new Error("USB transport is not open.");
    }
    const endpoint = this.outEndpointNumber;
    let sent = 0;
    for (const slice of chunkBytes(bytes, this.chunkSize)) {
      const chunk: Uint8Array<ArrayBuffer> = new Uint8Array(slice);
      const result = await this.device.transferOut(endpoint, chunk);
      if (!result || result.status !== "ok" || result.bytesWritten !== slice.length) {
        throw new Error(
          `USB write failed (status ${result?.status ?? "unknown"}, wrote ${result?.bytesWritten ?? 0} of ${slice.length} bytes).`,
        );
      }
      sent += slice.length;
      onProgress?.(sent, bytes.length);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    const interfaceNumber = this.interfaceNumber;
    this.interfaceNumber = null;
    this.outEndpointNumber = null;
    this.openState = false;
    if (interfaceNumber !== null && this.device.opened) {
      try {
        await this.device.releaseInterface(interfaceNumber);
      } catch {
        /* the device is already disconnected */
      }
    }
    if (this.device.opened) {
      try {
        await this.device.close();
      } catch {
        /* the device is already disconnected */
      }
    }
  }
}

export async function requestBluetoothSerialTransport(options?: {
  allowAnySerial?: boolean;
  baudRate?: number;
}): Promise<WebSerialTransport> {
  if (!hasWebSerial()) {
    throw new DOMException("Web Serial is not available in this browser.", "NotSupportedError");
  }
  const serial = getSerial();
  if (!serial) {
    throw new DOMException("Web Serial is not available in this browser.", "NotSupportedError");
  }
  const requestOptions: SerialPortRequestOptions = options?.allowAnySerial
    ? { allowedBluetoothServiceClassIds: [SPP_UUID] }
    : {
        filters: [{ bluetoothServiceClassId: SPP_UUID }],
        allowedBluetoothServiceClassIds: [SPP_UUID],
      };
  const port = await serial.requestPort(requestOptions);
  const transport = new WebSerialTransport(port);
  await transport.open(options?.baudRate ?? 9600);
  return transport;
}

export async function requestUsbTransport(): Promise<WebUsbTransport> {
  if (!hasWebUsb()) {
    throw new DOMException("WebUSB is not available in this browser.", "NotSupportedError");
  }
  const nav = globalThis.navigator as Navigator & { usb?: USB };
  const usb = nav.usb;
  if (!usb) {
    throw new DOMException("WebUSB is not available in this browser.", "NotSupportedError");
  }
  const device = await usb.requestDevice({
    filters: [
      { vendorId: JADENS_VID, productId: JADENS_PID_268 },
      { vendorId: JADENS_VID },
      { classCode: USB_PRINTER_CLASS },
    ],
  });
  const transport = new WebUsbTransport(device);
  await transport.open();
  return transport;
}

export type PageJob = {
  page: number;
  bytes: Uint8Array;
};

export class PageSendError extends Error {
  readonly sentPages: number[];
  readonly failedPage: number;
  readonly totalJobs: number;

  constructor(
    sentPages: number[],
    failedPage: number,
    totalJobs: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PageSendError";
    this.sentPages = sentPages;
    this.failedPage = failedPage;
    this.totalJobs = totalJobs;
  }
}

export async function sendPageJobs(
  transport: PrinterTransport,
  jobs: readonly PageJob[],
  onPage?: (index: number, job: PageJob, total: number) => void,
): Promise<number[]> {
  const sentPages: number[] = [];
  for (let index = 0; index < jobs.length; index++) {
    const job = jobs[index];
    onPage?.(index, job, jobs.length);
    try {
      await transport.write(job.bytes);
    } catch (error) {
      const progress =
        sentPages.length > 0
          ? `Page${sentPages.length === 1 ? "" : "s"} already sent: ${sentPages.join(", ")}. Do not resend those pages.`
          : "No pages were sent successfully.";
      const message =
        `Failed to send page ${job.page} (${index + 1} of ${jobs.length}). ${progress} ` +
        `Page ${job.page} may be incomplete; fix the connection before sending the remaining pages.`;
      throw new PageSendError([...sentPages], job.page, jobs.length, message, { cause: error });
    }
    sentPages.push(job.page);
  }
  return sentPages;
}

function readErrorProperty(error: unknown, key: "name" | "message"): string {
  if (
    error !== null &&
    (typeof error === "object" || typeof error === "function") &&
    key in error
  ) {
    const value = (error as Record<string, unknown>)[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function errorMessage(error: unknown): string {
  const message = readErrorProperty(error, "message");
  if (message) return message;
  return typeof error === "string" ? error : "";
}

export function formatTransportError(error: unknown, kind: TransportKind): string {
  const name = readErrorProperty(error, "name");
  const message = errorMessage(error);
  const lower = message.toLowerCase();

  if (name === "NotFoundError") {
    return "No printer selected.";
  }

  if (
    name === "SecurityError" ||
    /access denied|permission denied|claiminterface|unable to claim|interface is busy/.test(lower)
  ) {
    return kind === "usb"
      ? "The USB printer could not be opened because another driver or permission rule holds the port. Close or uninstall any OS printer driver using the device, or add a udev rule for it on Linux."
      : "The Bluetooth printer could not be opened because access was denied. Allow Bluetooth permission for this browser in your OS and browser settings.";
  }

  if (
    name === "NetworkError" ||
    /\bsdp\b|timed?\s*out|timeout|busy|already open|disconnected|device was lost|network/.test(
      lower,
    )
  ) {
    return kind === "usb"
      ? "The USB printer is disconnected or busy. Reconnect the cable and close any other app using the printer."
      : "The Bluetooth printer is busy or disconnected. On macOS, connect the printer in System Settings → Bluetooth before printing.";
  }

  if (name === "NotSupportedError") {
    return `Web ${kind === "usb" ? "USB" : "Serial"} is not supported here. Use Chrome or Edge over HTTPS or localhost.`;
  }

  if (message.trim() !== "") return message;
  return `Could not use the ${kind === "usb" ? "USB" : "Bluetooth"} printer.`;
}
