import test from "node:test";
import assert from "node:assert/strict";

// Load the compiled adapter. It registers globalThis.__bwHostBridge.
const bridgeModule = await import("./dist/bridge.js");
const bridge = globalThis.__bwHostBridge;

function u32(n) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, n, true);
  return b;
}

function setNavigator(value) {
  Object.defineProperty(globalThis, "navigator", {
    value,
    configurable: true,
    writable: true,
  });
}

test("registers globals and bridge methods", async () => {
  assert.equal(typeof bridge?.call, "function");
  assert.equal(typeof globalThis.__bwHostAttach, "function");
  const fakeSend = () => {};
  globalThis.__bwHostAttach(fakeSend);
  assert.equal(bridgeModule.sendFn, fakeSend);
});

test("device.probe reports API availability", async () => {
  setNavigator({});
  assert.deepEqual(
    (await bridge.call("device.probe", new Uint8Array())).subarray(0, 2),
    new Uint8Array([0, 0]),
  );
  setNavigator({ usb: {}, serial: {}, userAgent: "TestUA/1.0" });
  const probe = await bridge.call("device.probe", new Uint8Array());
  assert.deepEqual(probe.subarray(0, 2), new Uint8Array([1, 1]));
  assert.equal(new TextDecoder().decode(probe.subarray(2)), "TestUA/1.0");
  setNavigator({});
});

test("intl.timezone matches detectBrowserTimezone", async () => {
  const out = await bridge.call("intl.timezone", new Uint8Array());
  const tz = bridgeModule.detectBrowserTimezone();
  let gmt = out[0];
  if (gmt > 127) gmt -= 256;
  assert.equal(gmt, tz.gmt);
  assert.equal(out[1], tz.dstOn ? 1 : 0);
  assert.equal(new TextDecoder().decode(out.subarray(2)), tz.label);
  assert.match(tz.label, /^GMT[+-]\d+, DST (On|Off)$/);
});

test("time.monotonic returns little-endian u64 milliseconds", async () => {
  const a = await bridge.call("time.monotonic", new Uint8Array());
  const b = await bridge.call("time.monotonic", new Uint8Array());
  assert.equal(a.length, 8);
  const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  assert.ok(view(b) >= view(a));
});

test("payload and method errors are clear", async () => {
  await assert.rejects(bridge.call("nope", new Uint8Array()), /Unknown bridge method: nope/);
  await assert.rejects(
    bridge.call("device.open", new Uint8Array(2)),
    /Invalid payload for device\.open: expected 4 bytes, got 2/,
  );
  await assert.rejects(
    bridge.call("device.probe", new Uint8Array(1)),
    /Invalid payload for device\.probe: expected 0 bytes, got 1/,
  );
  await assert.rejects(bridge.call("device.pick", new Uint8Array([2])), /Unknown device kind: 2/);
  await assert.rejects(bridge.call("device.set_baud", u32(9600)), /No device selected/);
});

test("device.pick calls WebUSB requestDevice synchronously", async () => {
  let requestedSync = false;
  const fakeUsb = {
    vendorId: 0x07ad,
    productId: 0x1234,
    productName: "Uniden Test",
    opened: false,
    configuration: null,
  };
  setNavigator({
    usb: {
      requestDevice(options) {
        requestedSync = true;
        assert.ok(options.filters.some((f) => f.vendorId === 0x07ad));
        return Promise.resolve(fakeUsb);
      },
    },
  });
  const pending = bridge.call("device.pick", new Uint8Array([0]));
  assert.equal(requestedSync, true, "requestDevice must be called before awaiting");
  const out = await pending;
  assert.equal(out[0], 1);
  assert.equal(new TextDecoder().decode(out.subarray(1)), "Uniden Test (07ad:1234)");
  await bridge.call("device.close", new Uint8Array());
  setNavigator({});
});

test("device.pick calls Web Serial requestPort synchronously and transport works", async () => {
  const writes = [];
  const opens = [];
  let closes = 0;
  let controller = null;
  const port = {
    readable: new ReadableStream({
      start(c) {
        controller = c;
      },
      cancel() {},
    }),
    writable: new WritableStream({
      write(chunk) {
        writes.push(Array.from(chunk));
      },
    }),
    async open(options) {
      opens.push(options);
    },
    async setSignals() {},
    async close() {
      closes += 1;
    },
    getInfo() {
      return { usbVendorId: 0x07ad, usbProductId: 0xea60 };
    },
  };
  let requestedSync = false;
  setNavigator({
    serial: {
      requestPort(options) {
        requestedSync = true;
        assert.ok(options.filters.some((f) => f.usbVendorId === 0x07ad));
        return Promise.resolve(port);
      },
    },
  });
  const pending = bridge.call("device.pick", new Uint8Array([1]));
  assert.equal(requestedSync, true, "requestPort must be called before awaiting");
  const picked = await pending;
  assert.equal(picked[0], 1);
  assert.equal(new TextDecoder().decode(picked.subarray(1)), "Serial Port (07ad:ea60)");

  await bridge.call("device.open", u32(115200));
  assert.equal(opens.length, 1);
  assert.deepEqual(opens[0], {
    baudRate: 115200,
    dataBits: 8,
    stopBits: 1,
    parity: "none",
    flowControl: "none",
  });

  const data = new Uint8Array([1, 2, 3, 4, 5]);
  controller.enqueue(data);
  const exact = await bridge.call(
    "device.read_exact",
    (() => {
      const b = new Uint8Array(8);
      new DataView(b.buffer).setUint32(0, 3, true);
      new DataView(b.buffer).setUint32(4, 1000, true);
      return b;
    })(),
  );
  assert.deepEqual(Array.from(exact), [1, 2, 3]);
  assert.deepEqual(Array.from(await bridge.call("device.drain", new Uint8Array())), [4, 5]);

  await bridge.call("device.write", new Uint8Array([9, 8]));
  assert.deepEqual(writes, [[9, 8]]);

  await assert.rejects(
    bridge.call(
      "device.read_exact",
      (() => {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setUint32(0, 1, true);
        new DataView(b.buffer).setUint32(4, 10, true);
        return b;
      })(),
    ),
    /Timeout waiting for 1 bytes \(received 0\)/,
  );

  await bridge.call("device.close", new Uint8Array());
  assert.equal(closes, 1);
  setNavigator({});
});
