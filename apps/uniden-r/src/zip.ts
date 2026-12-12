export interface ZipEntry {
  name: string;
  data: Uint8Array;
}

/**
 * Minimal zero-dependency ZIP reader using browser DecompressionStream("deflate-raw").
 * Extracts `.bin` entries from Uniden release archives (`<MODEL>_<YYYYMMDD>.zip`).
 */
export async function extractBinFromZip(zipBytes: Uint8Array): Promise<ZipEntry> {
  const view = new DataView(zipBytes.buffer, zipBytes.byteOffset, zipBytes.byteLength);

  // Locate End of Central Directory (0x06054b50)
  let eocd = -1;
  for (let i = zipBytes.length - 22; i >= Math.max(0, zipBytes.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error("Invalid ZIP archive (missing EOCD)");
  }

  const entryCount = view.getUint16(eocd + 10, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();

  for (let idx = 0; idx < entryCount; idx++) {
    if (view.getUint32(cdOffset, true) !== 0x02014b50) {
      throw new Error("Invalid ZIP central directory entry");
    }
    const method = view.getUint16(cdOffset + 10, true);
    const compSize = view.getUint32(cdOffset + 20, true);
    const nameLen = view.getUint16(cdOffset + 28, true);
    const extraLen = view.getUint16(cdOffset + 30, true);
    const commentLen = view.getUint16(cdOffset + 32, true);
    const localHeaderOff = view.getUint32(cdOffset + 42, true);
    const name = decoder.decode(zipBytes.subarray(cdOffset + 46, cdOffset + 46 + nameLen));
    cdOffset += 46 + nameLen + extraLen + commentLen;

    if (!name.toLowerCase().endsWith(".bin") || name.startsWith("__MACOSX/")) {
      continue;
    }

    if (view.getUint32(localHeaderOff, true) !== 0x04034b50) {
      throw new Error("Invalid ZIP local file header");
    }
    const localNameLen = view.getUint16(localHeaderOff + 26, true);
    const localExtraLen = view.getUint16(localHeaderOff + 28, true);
    const dataStart = localHeaderOff + 30 + localNameLen + localExtraLen;
    const compressed = zipBytes.subarray(dataStart, dataStart + compSize);

    if (method === 0) {
      return { name, data: compressed.slice() };
    }
    if (method === 8) {
      const ds = new DecompressionStream("deflate-raw");
      const writer = ds.writable.getWriter();
      const writePromise = writer
        .write(
          compressed.buffer.slice(
            compressed.byteOffset,
            compressed.byteOffset + compressed.byteLength,
          ) as ArrayBuffer,
        )
        .then(() => writer.close());

      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = ds.readable.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          total += value.length;
        }
      }
      await writePromise;

      const out = new Uint8Array(total);
      let pos = 0;
      for (const c of chunks) {
        out.set(c, pos);
        pos += c.length;
      }
      return { name, data: out };
    }
    throw new Error(`Unsupported ZIP compression method ${method}`);
  }

  throw new Error("No .bin file found inside ZIP archive");
}
