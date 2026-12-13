import { getModelMeta } from "./models.ts";
import type { SerialTransport } from "./transport";
import { FW_KIND, type FirmwareBlock, oldModelDecode, xorChecksum } from "./wasm";

const enc = new TextEncoder();
const dec = new TextDecoder();

const ACK = new Uint8Array([0x06]);
const BEACON_BYTE = 0xfd;
const BEACON_ACK = new Uint8Array([0xfe, 0xfe, 0xfe, 0xfe]);
const USBC_MAGIC = new Uint8Array([0xbb, 0x45, 0x76]);

const CMD_SYN = enc.encode("SYN");
const CMD_DAT = "DAT";
const CMD_RDY = "RDY";
const CMD_RDA = "RDA";
const CMD_END = enc.encode("END");
const CMD_CLR = enc.encode("CLR");

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(" ");
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export interface DeviceInfo {
  modelId: number;
  modelName: string;
  fwSlug: string;
  supportsBt: boolean;
  supportsWifi: boolean;
  oldGpsDbKey: number;
  versionUi: number;
  versionDsp: number | null;
  versionGps: number | null;
  versionSound: number | null;
  voiceIc: "Nu" | "La1" | "La2" | null;
  versionGpsDb: number | null;
  versionBle: number | null;
}

export interface FlashProgress {
  stage: string;
  currentBlock: number;
  totalBlocks: number;
  percent: number;
}

export class UnidenProtocol {
  private inSession = false;

  constructor(private readonly transport: SerialTransport) {}

  async enterDownloadMode(timeoutMs = 3000): Promise<void> {
    if (this.transport.isUsbC) {
      await this.enterUsbCDownloadMode(timeoutMs);
      this.inSession = true;
      return;
    }
    await this.beaconHandshake(timeoutMs);
    this.inSession = true;
  }

  async beaconHandshake(timeoutMs = 3000): Promise<void> {
    if (this.transport.isOpen) {
      await this.transport.setBaudRate(4800);
    } else {
      await this.transport.open(4800);
    }
    this.transport.flush();
    const deadline = performance.now() + timeoutMs;
    // Bytes left over from the previous exchange at 115200 can read as 0xFD at
    // 4800, so only answer two beacons in a row.
    let beacons = 0;
    while (performance.now() < deadline) {
      try {
        const b = await this.transport.readExact(1, Math.min(500, deadline - performance.now()));
        beacons = b[0] === BEACON_BYTE ? beacons + 1 : 0;
        if (beacons >= 2) {
          await this.transport.write(BEACON_ACK);
          await sleep(10);
          await this.transport.setBaudRate(115200);
          this.transport.flush();
          return;
        }
      } catch {
        // Keep waiting until deadline
      }
    }
    throw new Error("Timed out waiting for detector beacon (0xFD at 4800 baud)");
  }

  async enterUsbCDownloadMode(timeoutMs = 3000): Promise<void> {
    await this.transport.open(230400);
    this.transport.flush();
    const deadline = performance.now() + timeoutMs;
    while (performance.now() < deadline) {
      await this.transport.write(USBC_MAGIC);
      try {
        const echo = await this.transport.readExact(3, 200);
        if (bytesEqual(echo, USBC_MAGIC)) {
          this.transport.flush();
          return;
        }
      } catch {
        // Retry until timeout
      }
    }
    throw new Error("Timed out entering USB-C download mode (230400 baud)");
  }

  private async expectAck(timeoutMs = 500): Promise<void> {
    const b = await this.transport.readExact(1, timeoutMs);
    if (b[0] !== 0x06) {
      const rest = this.transport.drain();
      throw new Error(`Expected ACK (06), got ${hex(b)}${rest.length ? ` then ${hex(rest)}` : ""}`);
    }
  }

  private async expectToken(expected: string, timeoutMs = 500): Promise<void> {
    const raw = await this.transport.readExact(3, timeoutMs);
    if (dec.decode(raw) !== expected) {
      const rest = this.transport.drain();
      throw new Error(
        `Expected ${expected}, got ${hex(raw)}${rest.length ? ` then ${hex(rest)}` : ""}`,
      );
    }
  }

  private async beginSession(): Promise<void> {
    if (!this.inSession && !this.transport.isUsbC) {
      await this.beaconHandshake(2500);
      this.inSession = true;
    }
  }

  private async sync(timeoutMs = 500): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      await this.beginSession();
      this.transport.flush();
      await this.transport.write(CMD_SYN);
      try {
        await this.expectToken("SYN", timeoutMs);
        return;
      } catch (err) {
        // The detector missed the handshake; wait for its next beacon.
        this.inSession = false;
        if (attempt >= 1 || this.transport.isUsbC) throw err;
      }
    }
  }

  private async readVersionField(cmd: string, len: 2 | 4, datTimeoutMs: number): Promise<number> {
    try {
      await this.sync(500);
      await this.transport.write(enc.encode(cmd));
      await this.expectToken(CMD_DAT, datTimeoutMs);
      await this.transport.write(ACK);
      const data = await this.transport.readExact(len, 500);
      await this.transport.write(data);
      await this.expectAck(500);
      await this.transport.write(CMD_END);
      await this.expectAck(500);
      const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
      return len === 4 ? dv.getUint32(0, true) : dv.getUint16(0, true);
    } finally {
      this.inSession = false;
    }
  }

  async readDeviceInfo(
    onProgress?: (partial: DeviceInfo) => void,
    log?: (msg: string) => void,
  ): Promise<DeviceInfo> {
    const swv = await this.readVersionField("SWV", 2, 300);
    const modelId = (swv >> 10) & 0x3f;
    const versionUi = swv & 0x3ff;
    const meta = getModelMeta(modelId);

    const info: DeviceInfo = {
      modelId,
      modelName: meta?.name ?? `Model 0x${modelId.toString(16)}`,
      fwSlug: meta?.fwSlug ?? "",
      supportsBt: meta?.bt ?? false,
      supportsWifi: meta?.wifi ?? false,
      oldGpsDbKey: meta?.oldGpsDbKey ?? 0,
      versionUi,
      versionDsp: null,
      versionGps: null,
      versionSound: null,
      voiceIc: null,
      versionGpsDb: null,
      versionBle: null,
    };
    onProgress?.({ ...info });

    const tryRead = async (cmd: string, len: 2 | 4, t: number): Promise<number | null> => {
      try {
        return await this.readVersionField(cmd, len, t);
      } catch (err) {
        log?.(`${cmd} failed: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
    };

    const dspRaw = await tryRead("VDF", 2, 300);
    if (dspRaw !== null) {
      info.versionDsp = dspRaw & 0x3ff;
      onProgress?.({ ...info });
    }

    if (modelId !== 0x01) {
      const gpsRaw = await tryRead("VSF", 2, 300);
      if (gpsRaw !== null) {
        info.versionGps = gpsRaw & 0x3ff;
        onProgress?.({ ...info });
      }

      const vbdRaw = await tryRead("VBD", 4, 300);
      if (vbdRaw !== null && vbdRaw <= 99991231) {
        info.versionGpsDb = vbdRaw;
        onProgress?.({ ...info });
      }
    }

    const vvrRaw = await tryRead("VVR", 2, 1000);
    if (vvrRaw !== null) {
      const icBits = vvrRaw & 0xfc00;
      info.voiceIc = icBits === 0x5400 ? "La1" : icBits === 0xa800 ? "La2" : "Nu";
      info.versionSound = vvrRaw & 0x3ff;
      onProgress?.({ ...info });
    }

    if (meta?.bt) {
      const bleRaw = await tryRead("VLE", 2, 300);
      if (bleRaw !== null) {
        info.versionBle = bleRaw & 0x3ff;
        onProgress?.({ ...info });
      }
    }

    return info;
  }

  async readUserSettings(): Promise<Uint8Array> {
    try {
      await this.sync(500);
      await this.transport.write(enc.encode("USR"));
      await this.expectToken(CMD_DAT, 3000);
      await this.transport.write(ACK);

      const lenBytes = await this.transport.readExact(2, 500);
      const len = new DataView(lenBytes.buffer).getUint16(0, true);
      await this.transport.write(ACK);

      const payloadAndCs = await this.transport.readExact(len + 1, 2000);
      const payload = payloadAndCs.subarray(0, len);
      const rxCs = payloadAndCs[len];
      const calcCs = xorChecksum(payload);
      if (rxCs !== calcCs) {
        throw new Error(
          `USR checksum mismatch (got 0x${rxCs.toString(16)}, expected 0x${calcCs.toString(16)})`,
        );
      }

      await this.transport.write(ACK);
      await this.transport.write(CMD_END);
      await this.expectToken("END", 500);
      await this.transport.write(CMD_END);
      return payload.slice();
    } finally {
      this.inSession = false;
    }
  }

  async writeUserSettings(nvData: Uint8Array): Promise<void> {
    try {
      await this.sync(500);
      await this.transport.write(enc.encode("USW"));
      await this.expectToken(CMD_DAT, 500);

      const lenBuf = new Uint8Array(2);
      new DataView(lenBuf.buffer).setUint16(0, nvData.length, true);
      await this.transport.write(lenBuf);
      await this.expectAck(500);

      const packet = new Uint8Array(nvData.length + 1);
      packet.set(nvData, 0);
      packet[nvData.length] = xorChecksum(nvData);
      await this.transport.write(packet);
      await this.expectAck(1000);

      await this.transport.write(CMD_END);
      await this.expectAck(500);
    } finally {
      this.inSession = false;
    }
  }

  async readWifiInfo(): Promise<string> {
    try {
      await this.sync(500);
      await this.transport.write(enc.encode("LEG"));
      await this.expectToken(CMD_DAT, 3000);
      await this.transport.write(ACK);

      const lenBytes = await this.transport.readExact(2, 500);
      const len = new DataView(lenBytes.buffer).getUint16(0, true);
      await this.transport.write(ACK);

      const payloadAndCs = await this.transport.readExact(len + 1, 2000);
      const payload = payloadAndCs.subarray(0, len);
      if (payloadAndCs[len] !== xorChecksum(payload)) {
        throw new Error("LEG checksum mismatch");
      }

      await this.transport.write(ACK);
      await this.transport.write(CMD_END);
      await this.expectToken("END", 500);
      await this.transport.write(CMD_END);
      return dec.decode(payload).replace(/\0+$/, "");
    } finally {
      this.inSession = false;
    }
  }

  async writeWifiInfo(ssid: string, password: string): Promise<void> {
    try {
      await this.sync(500);
      await this.transport.write(enc.encode("LES"));
      await this.expectToken(CMD_DAT, 3000);

      for (const str of [ssid, password]) {
        const raw = enc.encode(str);
        const withNull = new Uint8Array(raw.length + 1);
        withNull.set(raw, 0);
        withNull[raw.length] = 0;

        const lenBuf = new Uint8Array(2);
        new DataView(lenBuf.buffer).setUint16(0, withNull.length, true);
        await this.transport.write(lenBuf);
        await this.expectAck(500);

        const pkt = new Uint8Array(withNull.length + 1);
        pkt.set(withNull, 0);
        pkt[withNull.length] = xorChecksum(withNull);
        await this.transport.write(pkt);
        await this.expectAck(1000);
      }

      await this.transport.write(CMD_END);
      await this.expectAck(500);
    } finally {
      this.inSession = false;
    }
  }

  async flashFirmwareBlock(
    fullBin: Uint8Array,
    block: FirmwareBlock,
    device: DeviceInfo,
    onProgress: (p: FlashProgress) => void,
  ): Promise<void> {
    const payload = fullBin.subarray(block.offset, block.offset + block.length);

    if (
      block.kind === FW_KIND.SOUND_LEGACY ||
      block.kind === FW_KIND.ST_SOUND ||
      block.kind === FW_KIND.SU_SOUND
    ) {
      await this.updateSoundDb(payload, block.label, onProgress);
      return;
    }

    if (block.kind === FW_KIND.GPSDB_LEGACY || block.kind === FW_KIND.GPSDB_AES) {
      await this.updateGpsDb(
        payload,
        block.kind === FW_KIND.GPSDB_AES,
        block.extra & 0xffff,
        block.version,
        device.oldGpsDbKey,
        block.label,
        onProgress,
      );
      return;
    }

    let target: "ui" | "dsp" | "gps" | "ble";
    if (
      block.kind === FW_KIND.UI_LEGACY ||
      block.kind === FW_KIND.ST_UI ||
      block.kind === FW_KIND.N2_UI
    ) {
      target = "ui";
    } else if (
      block.kind === FW_KIND.DSP_LEGACY ||
      block.kind === FW_KIND.ST_DSP ||
      block.kind === FW_KIND.N2_DSP ||
      block.kind === FW_KIND.N3_DSP
    ) {
      target = "dsp";
    } else if (
      block.kind === FW_KIND.GPS_LEGACY ||
      block.kind === FW_KIND.ST_GPS ||
      block.kind === FW_KIND.N2_GPS ||
      block.kind === FW_KIND.N3_GPS
    ) {
      target = "gps";
    } else if (block.kind === FW_KIND.BLE) {
      target = "ble";
    } else {
      throw new Error(`Unsupported firmware block kind: ${block.label}`);
    }

    await this.updateMcuSw(target, payload, block.label, onProgress);
  }

  private async updateMcuSw(
    target: "ui" | "dsp" | "gps" | "ble",
    payload: Uint8Array,
    stage: string,
    onProgress: (p: FlashProgress) => void,
  ): Promise<void> {
    const blockSize = target === "ble" ? 1024 : 512;
    const totalBlocks = Math.ceil(payload.length / blockSize);

    await this.sync(500);
    if (target === "ui") {
      await this.transport.write(enc.encode("UWS"));
    } else if (target === "dsp") {
      await this.transport.write(enc.encode("DSW"));
    } else if (target === "gps") {
      await this.transport.write(enc.encode("FSW"));
      await this.transport.write(enc.encode("DSW"));
    } else {
      await this.transport.write(enc.encode("LEW"));
    }

    const hdr = new Uint8Array([0, 0, totalBlocks & 0xff, (totalBlocks >> 8) & 0xff]);
    await this.transport.write(hdr);
    const echo = await this.transport.readExact(4, 1500);
    if (!bytesEqual(hdr, echo)) {
      throw new Error(`${stage} block count echo mismatch`);
    }
    await this.transport.write(ACK);

    if (target === "ble") {
      await this.transport.write(CMD_CLR);
      await this.expectAck(15000);
      await this.transport.write(ACK);
    }
    await this.expectAck(5000);

    const idxBuf = new Uint8Array(2);
    const chunkBuf = new Uint8Array(blockSize + 1);

    for (let i = 0; i < totalBlocks; i++) {
      const slice = payload.subarray(i * blockSize, Math.min((i + 1) * blockSize, payload.length));
      chunkBuf.fill(0xff, 0, blockSize);
      chunkBuf.set(slice, 0);
      chunkBuf[blockSize] = xorChecksum(chunkBuf.subarray(0, blockSize));
      idxBuf[0] = i & 0xff;
      idxBuf[1] = (i >> 8) & 0xff;

      let ok = false;
      for (let retry = 0; retry < 4; retry++) {
        try {
          await this.transport.write(idxBuf);
          await this.expectAck(1000);
          await this.transport.write(chunkBuf);
          await this.expectAck(2000);
          ok = true;
          break;
        } catch {
          if (retry === 3) throw new Error(`${stage} failed on block ${i}/${totalBlocks}`);
        }
      }
      if (ok && (i % 4 === 0 || i + 1 === totalBlocks)) {
        onProgress({
          stage,
          currentBlock: i + 1,
          totalBlocks,
          percent: Math.round(((i + 1) / totalBlocks) * 100),
        });
      }
    }

    await this.transport.write(CMD_END);
    await this.expectAck(2000);
    this.inSession = false;
    await sleep(500);
  }

  private async updateSoundDb(
    payload: Uint8Array,
    stage: string,
    onProgress: (p: FlashProgress) => void,
  ): Promise<void> {
    const blockSize = 1024;
    const totalBlocks = Math.floor(payload.length / blockSize);

    await this.beginSession();
    await this.transport.write(enc.encode("VWU"));
    await this.expectToken("SYN", 1000);
    await this.transport.write(CMD_SYN);
    await this.expectToken(CMD_RDY, 2000);

    const cntBuf = new Uint8Array([totalBlocks & 0xff, (totalBlocks >> 8) & 0xff]);
    await this.transport.write(cntBuf);
    const echo = await this.transport.readExact(2, 1000);
    if (!bytesEqual(cntBuf, echo)) throw new Error("Sound DB count echo mismatch");
    await this.transport.write(ACK);
    await this.expectAck(10000);

    const pkt = new Uint8Array(blockSize + 1);
    for (let i = 0; i < totalBlocks; i++) {
      const decoded = oldModelDecode(0xe1, payload.subarray(i * blockSize, (i + 1) * blockSize));
      pkt.set(decoded, 0);
      pkt[blockSize] = xorChecksum(decoded);
      await this.transport.write(pkt);
      await this.expectAck(2000);
      if (i % 8 === 0 || i + 1 === totalBlocks) {
        onProgress({
          stage,
          currentBlock: i + 1,
          totalBlocks,
          percent: Math.round(((i + 1) / totalBlocks) * 100),
        });
      }
    }

    await this.transport.write(CMD_END);
    await this.expectAck(2000);
    this.inSession = false;
  }

  private async updateGpsDb(
    payload: Uint8Array,
    isAes: boolean,
    poiCount: number,
    versionDate: number,
    oldKey: number,
    stage: string,
    onProgress: (p: FlashProgress) => void,
  ): Promise<void> {
    const blockSize = 128;
    const totalBlocks = Math.floor(payload.length / blockSize);

    await this.beginSession();
    await this.transport.write(enc.encode("DBW"));
    const readyTok = dec.decode(await this.transport.readExact(3, 2000));
    if (readyTok !== CMD_RDY && readyTok !== CMD_RDA) {
      throw new Error(`Unexpected GPS DB ready token: ${readyTok}`);
    }

    const poiBuf = new Uint8Array(2);
    new DataView(poiBuf.buffer).setUint16(0, poiCount, true);
    await this.transport.write(poiBuf);
    if (!bytesEqual(poiBuf, await this.transport.readExact(2, 1000))) {
      throw new Error("GPS DB POI count echo mismatch");
    }
    await this.transport.write(ACK);

    const verBuf = new Uint8Array(4);
    new DataView(verBuf.buffer).setUint32(0, versionDate, true);
    await this.transport.write(verBuf);
    if (!bytesEqual(verBuf, await this.transport.readExact(4, 1000))) {
      throw new Error("GPS DB version echo mismatch");
    }
    await this.transport.write(ACK);

    const cntBuf = new Uint8Array(2);
    new DataView(cntBuf.buffer).setUint16(0, totalBlocks, true);
    await this.transport.write(cntBuf);
    if (!bytesEqual(cntBuf, await this.transport.readExact(2, 1000))) {
      throw new Error("GPS DB block count echo mismatch");
    }
    await this.transport.write(ACK);

    await this.transport.write(CMD_CLR);
    await this.expectAck(30000);
    await this.transport.write(CMD_END);
    await this.expectToken(CMD_RDY, 2000);

    const pkt = new Uint8Array(blockSize + 1);
    for (let i = 0; i < totalBlocks; i++) {
      const slice = payload.subarray(i * blockSize, (i + 1) * blockSize);
      const data = isAes || oldKey === 0 ? slice : oldModelDecode(oldKey, slice);
      pkt.set(data, 0);
      pkt[blockSize] = xorChecksum(data);
      await this.transport.write(pkt);
      await this.expectAck(2000);
      if (i % 32 === 0 || i + 1 === totalBlocks) {
        onProgress({
          stage,
          currentBlock: i + 1,
          totalBlocks,
          percent: Math.round(((i + 1) / totalBlocks) * 100),
        });
      }
    }

    await this.transport.write(CMD_END);
    await this.expectAck(2000);
  }
}
