// TTP-247 stake printer WebUSB / storage / DOM host bridge for blood-web.
// Compiled to dist/bridge.js and loaded by the page before any bridge call is made.
// No runtime dependencies: only browser APIs (with minimal local type declarations).

export const TTP_VENDOR_ID = 0x1203;
export const TTP_PRODUCT_ID = 0x0126;

export const USB_DISCONNECT_EVENT_KEY = "16:usb-disconnected";

// Minimal WebUSB API types (no extra @types package required).

interface USBEndpointLike {
  readonly endpointNumber: number;
  readonly direction: "in" | "out";
  readonly type: "bulk" | "interrupt" | "isochronous" | "control";
  readonly packetSize: number;
}

interface USBAlternateInterfaceLike {
  readonly alternateSetting: number;
  readonly endpoints: readonly USBEndpointLike[];
}

interface USBInterfaceLike {
  readonly interfaceNumber: number;
  readonly alternate: USBAlternateInterfaceLike;
  readonly alternates: readonly USBAlternateInterfaceLike[];
}

interface USBConfigurationLike {
  readonly interfaces: readonly USBInterfaceLike[];
}

interface USBOutTransferResultLike {
  readonly status: string;
  readonly bytesWritten?: number;
}

interface USBDeviceLike {
  readonly vendorId: number;
  readonly productId: number;
  readonly opened: boolean;
  readonly configuration: USBConfigurationLike | null;
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<USBOutTransferResultLike>;
}

interface USBConnectionEventLike {
  readonly device: USBDeviceLike;
}

interface USBLike {
  requestDevice(options: {
    filters?: { vendorId?: number; productId?: number }[];
  }): Promise<USBDeviceLike>;
  getDevices(): Promise<USBDeviceLike[]>;
  addEventListener?(type: "disconnect", listener: (event: USBConnectionEventLike) => void): void;
}

interface NavigatorWithUsb extends Navigator {
  usb?: USBLike;
}

interface ServiceWorkerContainerLike {
  register(url: string): Promise<unknown>;
}

interface NavigatorWithServiceWorker {
  serviceWorker?: ServiceWorkerContainerLike;
}

// Host bridge state.

interface ActiveConnection {
  readonly device: USBDeviceLike;
  readonly endpoint: number;
}

type HostSend = (key: string, payload?: Uint8Array) => void;
interface HostBridge {
  call(method: string, payload: Uint8Array): Promise<Uint8Array> | Uint8Array;
}
interface BridgeGlobal {
  __bwHostBridge?: HostBridge;
  __bwHostAttach?: (send: HostSend) => void;
  __bwHostSend?: HostSend;
}

const EMPTY = new Uint8Array(0);
const te = new TextEncoder();
const td = new TextDecoder();

let active: ActiveConnection | null = null;
let sendFn: HostSend | null = null;
let boundUsbObjects = new WeakSet<object>();

export function resetBridgeStateForTests(): void {
  active = null;
  sendFn = null;
  boundUsbObjects = new WeakSet<object>();
}

export function hasWebUsb(): boolean {
  return typeof navigator !== "undefined" && Boolean((navigator as NavigatorWithUsb).usb);
}

function getUsb(): USBLike | null {
  if (typeof navigator === "undefined") return null;
  return (navigator as NavigatorWithUsb).usb ?? null;
}

function handleUsbDisconnect(event: USBConnectionEventLike): void {
  const conn = active;
  if (!conn || event.device !== conn.device) return;
  active = null;
  sendFn?.(USB_DISCONNECT_EVENT_KEY, EMPTY);
}

function installDisconnectListener(): void {
  const usb = getUsb();
  if (!usb || typeof usb.addEventListener !== "function") return;
  if (boundUsbObjects.has(usb)) return;
  usb.addEventListener("disconnect", handleUsbDisconnect);
  boundUsbObjects.add(usb);
}

async function attachDevice(device: USBDeviceLike): Promise<void> {
  await device.open();
  if (!device.configuration) await device.selectConfiguration(1);
  const config = device.configuration;
  if (!config) throw new Error("no USB configuration");
  const iface = config.interfaces.find((iface) =>
    iface.alternates.some((alt) =>
      alt.endpoints.some((ep) => ep.direction === "out" && ep.type === "bulk"),
    ),
  );
  const alt = iface?.alternates.find((alt) =>
    alt.endpoints.some((ep) => ep.direction === "out" && ep.type === "bulk"),
  );
  const endpoint = alt?.endpoints.find((ep) => ep.direction === "out" && ep.type === "bulk");
  if (!iface || !alt || !endpoint) throw new Error("no bulk OUT endpoint");
  await device.claimInterface(iface.interfaceNumber);
  if (iface.alternate.alternateSetting !== alt.alternateSetting) {
    await device.selectAlternateInterface(iface.interfaceNumber, alt.alternateSetting);
  }
  active = { device, endpoint: endpoint.endpointNumber };
}

// Payload helpers.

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

function ensureRange(
  method: string,
  payload: Uint8Array,
  offset: number,
  length: number,
  field: string,
): void {
  if (offset < 0 || length < 0 || offset + length > payload.byteLength) {
    throw new Error(`Invalid payload for ${method}: ${field} extends past end of payload`);
  }
}

// DOM helpers.

function resetElementValue(element: Element | null): void {
  if (!element || !("value" in element)) return;
  const target = element as Element & { value?: unknown };
  if (typeof target.value === "string") target.value = "";
}

// Bridge dispatch.

export async function handleBridgeCall(method: string, payload: Uint8Array): Promise<Uint8Array> {
  switch (method) {
    case "usb.probe": {
      expectPayload(method, payload, 0);
      installDisconnectListener();
      return new Uint8Array([hasWebUsb() ? 1 : 0]);
    }

    case "usb.auto_connect": {
      expectPayload(method, payload, 0);
      installDisconnectListener();
      const usb = getUsb();
      if (!usb) return new Uint8Array([0]);
      try {
        const devices = await usb.getDevices();
        const device = devices.find(
          (device) => device.vendorId === TTP_VENDOR_ID && device.productId === TTP_PRODUCT_ID,
        );
        if (!device) return new Uint8Array([0]);
        await attachDevice(device);
        return new Uint8Array([1]);
      } catch {
        // Previously granted printers may be unplugged or busy.
        return new Uint8Array([0]);
      }
    }

    case "usb.connect": {
      expectPayload(method, payload, 0);
      installDisconnectListener();
      const usb = getUsb();
      if (!usb) {
        throw new Error(
          "WebUSB is not available here. Open this in Chrome or Edge, over https or localhost.",
        );
      }
      // Start requestDevice synchronously before any await so click activation is preserved.
      const requested = usb.requestDevice({
        filters: [{ vendorId: TTP_VENDOR_ID, productId: TTP_PRODUCT_ID }],
      });
      const device = await requested;
      await attachDevice(device);
      return EMPTY;
    }

    case "usb.disconnect": {
      expectPayload(method, payload, 0);
      const conn = active;
      active = null;
      if (conn) await conn.device.close();
      return EMPTY;
    }

    case "usb.transfer_out": {
      const conn = active;
      if (!conn) throw new Error("Printer is not connected.");
      const buf = payload.buffer.slice(
        payload.byteOffset,
        payload.byteOffset + payload.byteLength,
      ) as ArrayBuffer;
      const result = await conn.device.transferOut(conn.endpoint, buf);
      if (result.status !== "ok" || result.bytesWritten !== payload.byteLength) {
        throw new Error("USB transfer incomplete");
      }
      return EMPTY;
    }

    case "storage.get": {
      const key = td.decode(payload);
      const value = localStorage.getItem(key);
      if (value === null) return new Uint8Array([0]);
      const bytes = te.encode(value);
      const out = new Uint8Array(1 + bytes.byteLength);
      out[0] = 1;
      out.set(bytes, 1);
      return out;
    }

    case "storage.set": {
      const keyLen = readU32LE(method, payload, 0);
      ensureRange(method, payload, 4, keyLen, "key");
      const key = td.decode(payload.subarray(4, 4 + keyLen));
      const value = td.decode(payload.subarray(4 + keyLen));
      localStorage.setItem(key, value);
      return EMPTY;
    }

    case "dom.open_file_picker": {
      const selector = td.decode(payload);
      const element = document.querySelector(selector);
      resetElementValue(element);
      const clickable = element as (Element & { click?: () => void }) | null;
      clickable?.click?.();
      return EMPTY;
    }

    case "dom.clear_input": {
      const selector = td.decode(payload);
      resetElementValue(document.querySelector(selector));
      return EMPTY;
    }

    case "dom.register_sw": {
      const url = td.decode(payload);
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        const container = (navigator as unknown as NavigatorWithServiceWorker).serviceWorker;
        if (container && typeof container.register === "function") {
          try {
            void container.register(url).catch(() => {});
          } catch {
            // Service worker registration is best-effort.
          }
        }
      }
      return EMPTY;
    }

    default:
      throw new Error(`Unknown bridge method: ${method}`);
  }
}

// Host bridge registration.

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
