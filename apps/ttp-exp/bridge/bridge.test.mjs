import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as bridgeModule from "./dist/bridge.js";

const bridge = globalThis.__bwHostBridge;
const EMPTY = new Uint8Array(0);
const te = new TextEncoder();
const td = new TextDecoder();

const originalDescriptors = {
  navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
  document: Object.getOwnPropertyDescriptor(globalThis, "document"),
  localStorage: Object.getOwnPropertyDescriptor(globalThis, "localStorage"),
};

function restoreGlobal(name) {
  const descriptor = originalDescriptors[name];
  if (descriptor) Object.defineProperty(globalThis, name, descriptor);
  else delete globalThis[name];
}

function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, {
    value,
    configurable: true,
    writable: true,
  });
}

function setNavigator(value) {
  setGlobal("navigator", value);
}

function restoreGlobals() {
  restoreGlobal("navigator");
  restoreGlobal("document");
  restoreGlobal("localStorage");
}

beforeEach(() => {
  bridgeModule.resetBridgeStateForTests();
});

afterEach(() => {
  restoreGlobals();
  bridgeModule.resetBridgeStateForTests();
});

function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makeConfig({
  interfaceNumber = 0,
  endpointNumber = 3,
  alternateSetting = 1,
  currentAlternateSetting = 0,
  includeBulk = true,
} = {}) {
  const bulkAlt = includeBulk
    ? {
        alternateSetting,
        endpoints: [{ endpointNumber, direction: "out", type: "bulk", packetSize: 64 }],
      }
    : null;
  const idleAlt = { alternateSetting: currentAlternateSetting, endpoints: [] };
  let alternates;
  let current;
  if (bulkAlt && currentAlternateSetting === alternateSetting) {
    alternates = [bulkAlt];
    current = bulkAlt;
  } else if (bulkAlt) {
    alternates = [idleAlt, bulkAlt];
    current = idleAlt;
  } else {
    alternates = [idleAlt];
    current = idleAlt;
  }
  const iface = {
    interfaceNumber,
    alternate: current,
    alternates,
  };
  return { config: { interfaces: [iface] }, iface, bulkAlt, idleAlt, endpointNumber };
}

function makeDevice(options = {}) {
  const {
    vendorId = 0x1203,
    productId = 0x0126,
    includeBulk = true,
    interfaceNumber = 0,
    endpointNumber = 3,
    alternateSetting = 1,
    currentAlternateSetting = 0,
    openThrows = false,
    claimThrows = false,
    transferOut: transferOutOverride = null,
    close: closeOverride = null,
  } = options;
  const built = makeConfig({
    interfaceNumber,
    endpointNumber,
    alternateSetting,
    currentAlternateSetting,
    includeBulk,
  });
  const calls = [];
  const transferred = [];
  const device = {
    vendorId,
    productId,
    opened: false,
    configuration: null,
    calls,
    transferred,
    async open() {
      calls.push("open");
      if (openThrows) throw new Error("open failed");
      this.opened = true;
    },
    async close() {
      calls.push("close");
      this.opened = false;
      if (closeOverride) await closeOverride(this);
    },
    async selectConfiguration(value) {
      calls.push(`selectConfiguration:${value}`);
      this.configuration = built.config;
    },
    async claimInterface(ifaceNumber) {
      calls.push(`claimInterface:${ifaceNumber}`);
      if (claimThrows) throw new Error("claim failed");
    },
    async selectAlternateInterface(ifaceNumber, altSetting) {
      calls.push(`selectAlternateInterface:${ifaceNumber}:${altSetting}`);
      const iface = built.config.interfaces.find((item) => item.interfaceNumber === ifaceNumber);
      if (iface) {
        const alt = iface.alternates.find((item) => item.alternateSetting === altSetting);
        if (alt) iface.alternate = alt;
      }
    },
    async transferOut(endpoint, data) {
      const bytes = Array.from(new Uint8Array(data));
      transferred.push({ endpoint, bytes, buffer: data, byteLength: data.byteLength });
      calls.push(`transferOut:${endpoint}`);
      if (transferOutOverride) return transferOutOverride(endpoint, data);
      return { status: "ok", bytesWritten: data.byteLength };
    },
  };
  return { device, built };
}

function makeUsb({ requestDevice, getDevices, onAddEventListener } = {}) {
  const listeners = [];
  const addedEvents = [];
  const usb = {
    listeners,
    addedEvents,
    requestDevice(options) {
      if (requestDevice) return requestDevice(options);
      throw new Error("requestDevice not configured");
    },
    getDevices() {
      if (getDevices) return getDevices();
      return Promise.resolve([]);
    },
    addEventListener(type, listener) {
      addedEvents.push(type);
      if (type === "disconnect") {
        listeners.push(listener);
        if (onAddEventListener) onAddEventListener(listener);
      }
    },
  };
  return usb;
}

function installDocumentFake(querySelector) {
  const documentFake = {
    querySelector(selector) {
      return querySelector(selector);
    },
    createElement() {
      throw new Error("createElement is not expected in this test");
    },
  };
  setGlobal("document", documentFake);
  return documentFake;
}

function installStorage(initial = new Map()) {
  const map = new Map(initial);
  const sets = [];
  const gets = [];
  const storage = {
    getItem(key) {
      gets.push(key);
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      sets.push([key, value]);
      map.set(key, String(value));
    },
  };
  setGlobal("localStorage", storage);
  return { map, sets, gets, storage };
}

describe("host bridge registration", () => {
  test("registers globals, constants, and host send attachment", () => {
    expect(typeof bridge?.call).toBe("function");
    expect(typeof globalThis.__bwHostAttach).toBe("function");
    const fakeSend = () => {};
    globalThis.__bwHostAttach(fakeSend);
    expect(bridgeModule.sendFn).toBe(fakeSend);
    expect(bridgeModule.TTP_VENDOR_ID).toBe(0x1203);
    expect(bridgeModule.TTP_PRODUCT_ID).toBe(0x0126);
    expect(bridgeModule.USB_DISCONNECT_EVENT_KEY).toBe("16:usb-disconnected");
  });

  test("reports clear errors for unknown methods and bad payload sizes", async () => {
    await expect(bridge.call("nope", EMPTY)).rejects.toThrow(/Unknown bridge method: nope/);
    await expect(bridge.call("raster.render_label", EMPTY)).rejects.toThrow(
      /Unknown bridge method: raster\.render_label/,
    );
    await expect(bridge.call("usb.probe", new Uint8Array([1]))).rejects.toThrow(
      /Invalid payload for usb\.probe: expected 0 bytes, got 1/,
    );
    await expect(bridge.call("usb.auto_connect", new Uint8Array([1]))).rejects.toThrow(
      /Invalid payload for usb\.auto_connect: expected 0 bytes, got 1/,
    );
    await expect(bridge.call("usb.connect", new Uint8Array([1]))).rejects.toThrow(
      /Invalid payload for usb\.connect: expected 0 bytes, got 1/,
    );
    await expect(bridge.call("usb.disconnect", new Uint8Array([1]))).rejects.toThrow(
      /Invalid payload for usb\.disconnect: expected 0 bytes, got 1/,
    );
  });
});

describe("usb.probe", () => {
  test("reports WebUSB availability", async () => {
    setNavigator({});
    expect(Array.from(await bridge.call("usb.probe", EMPTY))).toEqual([0]);

    const usb = makeUsb();
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.probe", EMPTY))).toEqual([1]);
    expect(Array.from(await bridge.call("usb.probe", EMPTY))).toEqual([1]);
    expect(usb.addedEvents).toEqual(["disconnect"]);
    expect(usb.listeners.length).toBe(1);
  });

  test("installs the disconnect listener only once per WebUSB instance", async () => {
    const usb = makeUsb();
    setNavigator({ usb });
    await bridge.call("usb.probe", EMPTY);
    await bridge.call("usb.probe", EMPTY);
    await bridge.call("usb.auto_connect", EMPTY);
    expect(usb.listeners.length).toBe(1);
  });
});

describe("usb.connect", () => {
  test("calls requestDevice synchronously before awaiting and attaches the device", async () => {
    const { device, built } = makeDevice({
      endpointNumber: 5,
      alternateSetting: 1,
      currentAlternateSetting: 0,
    });
    let requestedSync = false;
    let requestOptions = null;
    const usb = makeUsb({
      requestDevice(options) {
        requestedSync = true;
        requestOptions = options;
        return Promise.resolve(device);
      },
    });
    setNavigator({ usb });

    const pending = bridge.call("usb.connect", EMPTY);
    expect(requestedSync).toBe(true);
    const reply = await pending;
    expect(reply.length).toBe(0);
    expect(requestOptions).toEqual({
      filters: [{ vendorId: 0x1203, productId: 0x0126 }],
    });
    expect(device.calls).toEqual([
      "open",
      "selectConfiguration:1",
      "claimInterface:0",
      "selectAlternateInterface:0:1",
    ]);
    expect(built.iface.alternate.alternateSetting).toBe(1);
    expect(usb.addedEvents).toEqual(["disconnect"]);

    await bridge.call("usb.transfer_out", new Uint8Array([1, 2]));
    expect(device.transferred[0].endpoint).toBe(5);
  });

  test("skips selectConfiguration and alternate selection when already configured", async () => {
    const { device, built } = makeDevice({
      alternateSetting: 1,
      currentAlternateSetting: 1,
    });
    device.configuration = built.config;
    const usb = makeUsb({ requestDevice: () => Promise.resolve(device) });
    setNavigator({ usb });

    await bridge.call("usb.connect", EMPTY);
    expect(device.calls).toEqual(["open", "claimInterface:0"]);
  });

  test("rejects when no bulk OUT endpoint exists", async () => {
    const { device } = makeDevice({ includeBulk: false });
    const usb = makeUsb({ requestDevice: () => Promise.resolve(device) });
    setNavigator({ usb });

    await expect(bridge.call("usb.connect", EMPTY)).rejects.toThrow("no bulk OUT endpoint");
    expect(device.calls).toEqual(["open", "selectConfiguration:1"]);
  });

  test("rejects with the WebUSB guidance message when unavailable", async () => {
    setNavigator({});
    await expect(bridge.call("usb.connect", EMPTY)).rejects.toThrow(
      "WebUSB is not available here. Open this in Chrome or Edge, over https or localhost.",
    );
  });

  test("propagates requestDevice rejection", async () => {
    const usb = makeUsb({
      requestDevice: () => Promise.reject(new Error("No device selected.")),
    });
    setNavigator({ usb });
    await expect(bridge.call("usb.connect", EMPTY)).rejects.toThrow("No device selected.");
  });
});

describe("usb.auto_connect", () => {
  test("returns 0 without WebUSB or without a matching granted device", async () => {
    setNavigator({});
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([0]);

    const { device: other } = makeDevice({ vendorId: 0x1111, productId: 0x2222 });
    const usb = makeUsb({ getDevices: () => Promise.resolve([other]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([0]);
    expect(other.calls).toEqual([]);
    expect(usb.addedEvents).toEqual(["disconnect"]);
  });

  test("attaches the matching TTP device and ignores others", async () => {
    const { device, built } = makeDevice({
      endpointNumber: 2,
      alternateSetting: 1,
      currentAlternateSetting: 0,
    });
    device.configuration = built.config;
    const { device: other } = makeDevice({ vendorId: 0x1234, productId: 0x5678 });
    const usb = makeUsb({ getDevices: () => Promise.resolve([other, device]) });
    setNavigator({ usb });

    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);
    expect(other.calls).toEqual([]);
    expect(device.calls).toEqual(["open", "claimInterface:0", "selectAlternateInterface:0:1"]);
    await bridge.call("usb.transfer_out", new Uint8Array([9]));
    expect(device.transferred[0].endpoint).toBe(2);
  });

  test("swallows getDevices and attach failures and returns 0", async () => {
    const failingUsb = makeUsb({
      getDevices: () => Promise.reject(new Error("unplugged")),
    });
    setNavigator({ usb: failingUsb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([0]);

    bridgeModule.resetBridgeStateForTests();
    const { device } = makeDevice({ claimThrows: true });
    const busyUsb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb: busyUsb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([0]);
    expect(device.calls).toContain("claimInterface:0");
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1]))).rejects.toThrow(
      "Printer is not connected.",
    );
  });
});

describe("usb.transfer_out", () => {
  test("rejects when no printer is connected", async () => {
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1]))).rejects.toThrow(
      "Printer is not connected.",
    );
  });

  test("sends a standalone ArrayBuffer copy to the bulk OUT endpoint", async () => {
    const { device, built } = makeDevice({
      endpointNumber: 4,
      alternateSetting: 1,
      currentAlternateSetting: 1,
    });
    device.configuration = built.config;
    const usb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);

    const backing = new Uint8Array([10, 20, 30, 40, 50]);
    const payload = backing.subarray(1, 4);
    const reply = await bridge.call("usb.transfer_out", payload);
    expect(reply.length).toBe(0);
    expect(device.transferred.length).toBe(1);
    const sent = device.transferred[0];
    expect(sent.endpoint).toBe(4);
    expect(sent.bytes).toEqual([20, 30, 40]);
    expect(sent.buffer.byteLength).toBe(3);
    expect(sent.buffer).not.toBe(backing.buffer);
  });

  test("rejects when status is not ok", async () => {
    const { device } = makeDevice({
      transferOut: () => Promise.resolve({ status: "stall", bytesWritten: 2 }),
    });
    const usb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1, 2]))).rejects.toThrow(
      "USB transfer incomplete",
    );
  });

  test("rejects when bytesWritten is short", async () => {
    const { device } = makeDevice({
      transferOut: () => Promise.resolve({ status: "ok", bytesWritten: 1 }),
    });
    const usb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1, 2]))).rejects.toThrow(
      "USB transfer incomplete",
    );
  });
});

describe("usb.disconnect", () => {
  test("clears the active connection before closing the device", async () => {
    let closeCalled = false;
    let sawDisconnectedDuringClose = false;
    const { device, built } = makeDevice({
      alternateSetting: 1,
      currentAlternateSetting: 1,
      close: async () => {
        closeCalled = true;
        try {
          await bridge.call("usb.transfer_out", new Uint8Array([1]));
        } catch (error) {
          sawDisconnectedDuringClose = /Printer is not connected/.test(error.message);
        }
      },
    });
    device.configuration = built.config;
    const usb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);

    const reply = await bridge.call("usb.disconnect", EMPTY);
    expect(reply.length).toBe(0);
    expect(closeCalled).toBe(true);
    expect(sawDisconnectedDuringClose).toBe(true);
    expect(device.calls).toContain("close");
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1]))).rejects.toThrow(
      "Printer is not connected.",
    );
  });

  test("is a no-op when no printer is connected", async () => {
    const reply = await bridge.call("usb.disconnect", EMPTY);
    expect(reply.length).toBe(0);
  });

  test("propagates close errors after clearing state", async () => {
    const { device, built } = makeDevice({
      alternateSetting: 1,
      currentAlternateSetting: 1,
      close: async () => {
        throw new Error("close boom");
      },
    });
    device.configuration = built.config;
    const usb = makeUsb({ getDevices: () => Promise.resolve([device]) });
    setNavigator({ usb });
    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);

    await expect(bridge.call("usb.disconnect", EMPTY)).rejects.toThrow("close boom");
    await expect(bridge.call("usb.transfer_out", new Uint8Array([1]))).rejects.toThrow(
      "Printer is not connected.",
    );
  });
});

describe("usb disconnect event", () => {
  test("fires 16:usb-disconnected only for the active device", async () => {
    const events = [];
    globalThis.__bwHostAttach((key, payload) => {
      events.push({ key, payload });
    });
    const { device: activeDevice, built } = makeDevice({
      alternateSetting: 1,
      currentAlternateSetting: 1,
    });
    activeDevice.configuration = built.config;
    const { device: otherDevice } = makeDevice();
    let listener = null;
    const usb = makeUsb({
      getDevices: () => Promise.resolve([activeDevice]),
      onAddEventListener(fn) {
        listener = fn;
      },
    });
    setNavigator({ usb });

    await bridge.call("usb.probe", EMPTY);
    expect(typeof listener).toBe("function");
    listener({ device: activeDevice });
    expect(events.length).toBe(0);

    expect(Array.from(await bridge.call("usb.auto_connect", EMPTY))).toEqual([1]);
    expect(usb.listeners.length).toBe(1);

    listener({ device: otherDevice });
    expect(events.length).toBe(0);
    await bridge.call("usb.transfer_out", new Uint8Array([7]));
    expect(activeDevice.transferred.length).toBe(1);

    listener({ device: activeDevice });
    expect(events.length).toBe(1);
    expect(events[0].key).toBe("16:usb-disconnected");
    expect(events[0].payload).toEqual(new Uint8Array(0));

    listener({ device: activeDevice });
    expect(events.length).toBe(1);
    await expect(bridge.call("usb.transfer_out", new Uint8Array([8]))).rejects.toThrow(
      "Printer is not connected.",
    );
  });
});

describe("raster methods removed", () => {
  test("raster.render_label throws Unknown bridge method", async () => {
    await expect(bridge.call("raster.render_label", EMPTY)).rejects.toThrow(
      /Unknown bridge method: raster\.render_label/,
    );
  });
});

describe("storage", () => {
  test("storage.set and storage.get roundtrip UTF-8 values", async () => {
    const { sets, gets } = installStorage();
    const key = "ttp:settings";
    const value = JSON.stringify({ name: "Pépère", offsetX: "12" });
    const keyBytes = te.encode(key);
    const setReply = await bridge.call(
      "storage.set",
      concat(u32(keyBytes.byteLength), keyBytes, te.encode(value)),
    );
    expect(setReply.length).toBe(0);
    expect(sets).toEqual([[key, value]]);

    const getReply = await bridge.call("storage.get", keyBytes);
    expect(gets).toEqual([key]);
    expect(getReply[0]).toBe(1);
    expect(td.decode(getReply.subarray(1))).toBe(value);
  });

  test("storage.get reports missing and empty values", async () => {
    const { map } = installStorage();
    const missing = await bridge.call("storage.get", te.encode("missing"));
    expect(Array.from(missing)).toEqual([0]);

    map.set("empty", "");
    const empty = await bridge.call("storage.get", te.encode("empty"));
    expect(Array.from(empty)).toEqual([1]);
  });

  test("storage errors propagate", async () => {
    setGlobal("localStorage", {
      getItem() {
        throw new Error("storage read blocked");
      },
      setItem() {
        throw new Error("storage write blocked");
      },
    });
    await expect(bridge.call("storage.get", te.encode("k"))).rejects.toThrow(
      "storage read blocked",
    );
    await expect(
      bridge.call("storage.set", concat(u32(1), te.encode("k"), te.encode("v"))),
    ).rejects.toThrow("storage write blocked");

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage access blocked");
      },
    });
    await expect(bridge.call("storage.get", te.encode("k"))).rejects.toThrow(
      "storage access blocked",
    );
    await expect(
      bridge.call("storage.set", concat(u32(1), te.encode("k"), te.encode("v"))),
    ).rejects.toThrow("storage access blocked");
  });
});

describe("dom", () => {
  test("dom.open_file_picker resets value and clicks synchronously", async () => {
    const calls = [];
    let clickedSync = false;
    const element = {
      value: "previous.tspl",
      click() {
        clickedSync = true;
        calls.push({ valueAtClick: this.value });
      },
    };
    const selectors = [];
    installDocumentFake((selector) => {
      selectors.push(selector);
      return selector === "#file" ? element : null;
    });

    const pending = bridge.call("dom.open_file_picker", te.encode("#file"));
    expect(clickedSync).toBe(true);
    expect(element.value).toBe("");
    expect(calls).toEqual([{ valueAtClick: "" }]);
    expect(selectors).toEqual(["#file"]);
    const reply = await pending;
    expect(reply.length).toBe(0);

    const missing = await bridge.call("dom.open_file_picker", te.encode("#missing"));
    expect(missing.length).toBe(0);
    expect(selectors).toEqual(["#file", "#missing"]);
  });

  test("dom.clear_input clears the matching input value", async () => {
    const element = { value: "imported.tspl" };
    installDocumentFake((selector) => (selector === "#importFile" ? element : null));
    const reply = await bridge.call("dom.clear_input", te.encode("#importFile"));
    expect(reply.length).toBe(0);
    expect(element.value).toBe("");

    const missing = await bridge.call("dom.clear_input", te.encode("#missing"));
    expect(missing.length).toBe(0);
  });

  test("dom.register_sw registers when available and swallows failures", async () => {
    const registered = [];
    setNavigator({
      serviceWorker: {
        register(url) {
          registered.push(url);
          return Promise.resolve();
        },
      },
    });
    const reply = await bridge.call("dom.register_sw", te.encode("/sw.js"));
    expect(reply.length).toBe(0);
    expect(registered).toEqual(["/sw.js"]);

    setNavigator({});
    const withoutSw = await bridge.call("dom.register_sw", te.encode("/sw.js"));
    expect(withoutSw.length).toBe(0);

    let rejected = false;
    setNavigator({
      serviceWorker: {
        register() {
          rejected = true;
          return Promise.reject(new Error("sw failed"));
        },
      },
    });
    await bridge.call("dom.register_sw", te.encode("/sw.js"));
    await Promise.resolve();
    expect(rejected).toBe(true);
  });
});
