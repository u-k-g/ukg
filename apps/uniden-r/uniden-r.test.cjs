const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

require('./uniden-boot.js');
const wasm = globalThis.UNIDEN_EXPORTS;

function withBytes(bytes, fn) {
  const ptr = wasm.alloc(bytes.length || 1);
  try {
    new Uint8Array(wasm.memory.buffer, ptr, bytes.length).set(bytes);
    return fn(ptr, bytes.length);
  } finally {
    wasm.dealloc(ptr, bytes.length || 1);
  }
}

// 1. Checksum test
{
  const cs = withBytes(new Uint8Array([0x12, 0x34, 0x56]), (p, l) => wasm.xor_checksum(p, l));
  assert.equal(cs, 0x12 ^ 0x34 ^ 0x56);
}

// 2. old_model_decode test
{
  const input = new Uint8Array([0x00, 0x00, 0x00, 0x00]);
  const out = withBytes(input, (p, l) => {
    wasm.old_model_decode(0xe1, p, 0, l);
    return new Uint8Array(wasm.memory.buffer, p, l).slice();
  });
  assert.deepEqual(Array.from(out), [0x1f, 0x1f, 0x1f, 0x1f]);
}

// 3. Speed conversion test
{
  assert.equal(wasm.mph_to_kmph(0), 0);
  assert.equal(wasm.mph_to_kmph(50), 80);
  assert.equal(wasm.kmph_to_mph(80), 50);
}

// 4. USET build + parse roundtrip
{
  const nv = new Uint8Array([0x10, 0x20, 0x30, 0x40, 0x55, 0xaa, 0x01, 0xff]);
  const nvPtr = wasm.alloc(nv.length);
  const outLen = nv.length + 21;
  const outPtr = wasm.alloc(outLen);
  const metaPtr = wasm.alloc(16);
  try {
    new Uint8Array(wasm.memory.buffer, nvPtr, nv.length).set(nv);
    const written = wasm.build_uset(0x12, 144, nvPtr, nv.length, outPtr);
    assert.equal(written, outLen);
    const rc = wasm.parse_uset(outPtr, written, metaPtr);
    assert.equal(rc, 0);
    const meta = Array.from(new Uint32Array(wasm.memory.buffer, metaPtr, 4));
    assert.deepEqual(meta, [0x12, 144, 12, nv.length]);
  } finally {
    wasm.dealloc(nvPtr, nv.length);
    wasm.dealloc(outPtr, outLen);
    wasm.dealloc(metaPtr, 16);
  }
}

// 5. parse_firmware_bin standalone AES GPS DB test
{
  const buf = new Uint8Array(128 + 12);
  buf.fill(0x5a, 0, 128);
  const dv = new DataView(buf.buffer);
  dv.setUint32(128, 4321, true);
  dv.setUint32(132, 20260412, true);
  buf.set(Buffer.from('AEUS'), 136);

  const outPtr = wasm.alloc(32 * 6 * 4);
  try {
    const count = withBytes(buf, (p, l) => wasm.parse_firmware_bin(p, l, outPtr, 32));
    assert.equal(count, 1);
    const entry = Array.from(new Uint32Array(wasm.memory.buffer, outPtr, 6));
    assert.deepEqual(entry, [6, 0, 128, 0xee, 20260412, 4321]);
  } finally {
    wasm.dealloc(outPtr, 32 * 6 * 4);
  }
}

// 6. Verify all 26 model schemas are present and well-formed
{
  const db = JSON.parse(fs.readFileSync(path.join(__dirname, 'src/schemas.json'), 'utf8'));
  const schemaNames = Object.keys(db.schemas);
  assert.equal(schemaNames.length, 26, `Expected 26 schemas, got ${schemaNames.length}`);
  assert.ok(db.schemas.R1_v160.nvLen === 28);
  assert.ok(db.schemas.R8_v144.nvLen === 257);
  assert.ok(db.schemas.R8W_v142.nvLen === 257);
}

console.log('uniden-r tests passed');
