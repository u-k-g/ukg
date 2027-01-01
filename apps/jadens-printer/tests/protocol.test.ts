import { describe, expect, test } from "bun:test";
import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { parsePageSelection } from "../src/pdf.ts";
import {
  buildTestPatternBitmap,
  buildTestPrintJob,
  buildTsplJob,
  ditherToBitmap,
  formatTsplNumber,
  inToMm,
  mmToDots,
  pack1bpp,
  thresholdToBitmap,
  unpack1bpp,
} from "../src/protocol.ts";
import { computePlacement, rotateRgba } from "../src/raster.ts";
import { defaults, normalizeOptions } from "../src/settings.ts";
import type { Bitmap, PrintOptions, RgbaImage } from "../src/types.ts";

function copyBytes(source: ArrayLike<number>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(source.length);
  out.set(source);
  return out;
}

function indexOfBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

const inkGen = gen
  .tuple(gen.int(1, 33), gen.int(1, 10))
  .flatMap(([width, height]) =>
    gen.tuple(
      gen.constant(width),
      gen.constant(height),
      gen.array(gen.int(0, 1), { minLength: width * height, maxLength: width * height }),
    ),
  )
  .map(([width, height, bits]) => ({
    width,
    height,
    ink: Uint8Array.from(bits),
  }));

const rgbaGen = gen
  .tuple(gen.int(1, 10), gen.int(1, 8))
  .flatMap(([width, height]) =>
    gen.tuple(
      gen.constant(width),
      gen.constant(height),
      gen.bytes({ minLength: width * height * 4, maxLength: width * height * 4 }),
    ),
  )
  .map(([width, height, bytes]): RgbaImage => ({
    width,
    height,
    data: new Uint8ClampedArray(bytes),
  }));

const dimensionsGen = gen.record({
  width: gen.int(1, 18),
  height: gen.int(1, 6),
});

const placementGen = gen.record({
  srcW: gen.int(1, 200),
  srcH: gen.int(1, 200),
  dstW: gen.int(1, 500),
  dstH: gen.int(1, 500),
  fit: gen.constantFrom("contain", "cover", "stretch"),
  rotation: gen.constantFrom(0, 90, 180, 270),
});

const printOptionsGen: Gen<PrintOptions> = gen.record({
  widthMm: gen.int(10, 108),
  heightMm: gen.int(10, 300),
  widthDots: gen.int(1, 2000),
  heightDots: gen.int(1, 3000),
  reg: gen.constantFrom("gap", "bline", "continuous", "current"),
  gapMm: gen.int(0, 25),
  speed: gen.constantFrom(2, 3, 4, 5, 6),
  density: gen.int(0, 15),
  direction: gen.constantFrom(0, 1),
  rotation: gen.constantFrom(0, 90, 180, 270),
  fit: gen.constantFrom("contain", "cover", "stretch"),
  mono: gen.constantFrom("threshold", "dither"),
  threshold: gen.int(0, 255),
  offsetX: gen.int(0, 4096),
  offsetY: gen.int(0, 4096),
  copies: gen.int(1, 999),
});

const placedBitmapGen = gen
  .tuple(gen.int(1, 20), gen.int(1, 10), gen.int(0, 4096), gen.int(0, 4096))
  .flatMap(([width, height, x, y]) => {
    const stride = Math.ceil(width / 8);
    return gen.tuple(
      gen.constant(width),
      gen.constant(height),
      gen.constant(stride),
      gen.constant(x),
      gen.constant(y),
      gen.bytes({ minLength: stride * height, maxLength: stride * height }),
    );
  })
  .map(([width, height, stride, x, y, bytes]) => ({
    width,
    height,
    stride,
    x,
    y,
    bytes: copyBytes(bytes),
  }));

function solidRgba(width: number, height: number, value: number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const offset = i * 4;
    data[offset] = value;
    data[offset + 1] = value;
    data[offset + 2] = value;
    data[offset + 3] = 255;
  }
  return { width, height, data };
}

describe("protocol property tests", () => {
  propTest(
    "pack1bpp layout, padding bits and unpack1bpp round-trip",
    property(inkGen, ({ width, height, ink }) => {
      const bitmap = pack1bpp(ink, width, height);
      const stride = Math.ceil(width / 8);
      expect(bitmap.width).toBe(width);
      expect(bitmap.height).toBe(height);
      expect(bitmap.stride).toBe(stride);
      expect(bitmap.bytes.length).toBe(stride * height);

      for (let y = 0; y < height; y++) {
        for (let x = width; x < stride * 8; x++) {
          const bit = (bitmap.bytes[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
          expect(bit).toBe(1);
        }
      }

      const unpacked = unpack1bpp(bitmap);
      const unpackedWidth = stride * 8;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const offset = (y * unpackedWidth + x) * 4;
          const expected = ink[y * width + x] ? 0 : 255;
          expect(unpacked[offset]).toBe(expected);
          expect(unpacked[offset + 1]).toBe(expected);
          expect(unpacked[offset + 2]).toBe(expected);
          expect(unpacked[offset + 3]).toBe(255);
        }
      }
    }),
  );

  propTest(
    "ditherToBitmap and thresholdToBitmap are deterministic on identical RGBA input",
    property(rgbaGen, (image) => {
      const ditherA = ditherToBitmap(image, 128);
      const ditherB = ditherToBitmap(image, 128);
      expect(ditherA.stride).toBe(ditherB.stride);
      expect(ditherA.width).toBe(ditherB.width);
      expect(ditherA.height).toBe(ditherB.height);
      expect(Array.from(ditherA.bytes)).toEqual(Array.from(ditherB.bytes));

      const thresholdA = thresholdToBitmap(image, 160);
      const thresholdB = thresholdToBitmap(image, 160);
      expect(thresholdA.stride).toBe(thresholdB.stride);
      expect(thresholdA.width).toBe(thresholdB.width);
      expect(thresholdA.height).toBe(thresholdB.height);
      expect(Array.from(thresholdA.bytes)).toEqual(Array.from(thresholdB.bytes));
    }),
  );

  propTest(
    "solid white and black RGBA produce expected 1bpp active and padding bits",
    property(dimensionsGen, ({ width, height }) => {
      const stride = Math.ceil(width / 8);
      const white = solidRgba(width, height, 255);
      const black = solidRgba(width, height, 0);
      const whiteBitmaps: Bitmap[] = [thresholdToBitmap(white, 160), ditherToBitmap(white, 128)];
      const blackBitmaps: Bitmap[] = [thresholdToBitmap(black, 160), ditherToBitmap(black, 128)];

      for (const bitmap of whiteBitmaps) {
        expect(bitmap.stride).toBe(stride);
        expect(bitmap.bytes.length).toBe(stride * height);
        expect(Array.from(bitmap.bytes)).toEqual(
          Array.from({ length: stride * height }, () => 0xff),
        );
      }

      for (const bitmap of blackBitmaps) {
        expect(bitmap.stride).toBe(stride);
        expect(bitmap.bytes.length).toBe(stride * height);
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const bit = (bitmap.bytes[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
            expect(bit).toBe(0);
          }
          for (let x = width; x < stride * 8; x++) {
            const bit = (bitmap.bytes[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
            expect(bit).toBe(1);
          }
        }
      }
    }),
  );

  propTest(
    "buildTsplJob has the TSPL header, exact bitmap payload and print trailer",
    property(printOptionsGen, placedBitmapGen, (options, bitmap) => {
      const job = buildTsplJob(options, bitmap);
      const decoder = new TextDecoder();
      const text = decoder.decode(job);
      expect(/^SIZE .+ mm,.+ mm\r\n/.test(text)).toBe(true);
      expect(
        text.startsWith(
          `SIZE ${formatTsplNumber(options.widthMm)} mm,${formatTsplNumber(options.heightMm)} mm\r\n`,
        ),
      ).toBe(true);
      expect(text).toContain("SPEED");
      expect(text).toContain("DENSITY");
      expect(text).toContain("DIRECTION");
      expect(text).toContain("CLS\r\n");
      expect(text.endsWith(`PRINT ${options.copies},1\r\n`)).toBe(true);

      const payloadPrefix = new TextEncoder().encode(
        `BITMAP ${bitmap.x},${bitmap.y},${bitmap.stride},${bitmap.height},0,`,
      );
      const prefixIndex = indexOfBytes(job, payloadPrefix);
      expect(prefixIndex).toBeGreaterThanOrEqual(0);
      const payloadStart = prefixIndex + payloadPrefix.length;
      const payload = job.slice(payloadStart, payloadStart + bitmap.bytes.length);
      expect(Array.from(payload)).toEqual(Array.from(bitmap.bytes));
      expect(decoder.decode(job.slice(payloadStart + bitmap.bytes.length))).toBe(
        `\r\nPRINT ${options.copies},1\r\n`,
      );
    }),
  );

  propTest(
    "computePlacement returns finite positive draws obeying contain, cover and stretch",
    property(placementGen, ({ srcW, srcH, dstW, dstH, fit, rotation }) => {
      const placement = computePlacement(srcW, srcH, dstW, dstH, fit, rotation);
      for (const value of [
        placement.rotatedW,
        placement.rotatedH,
        placement.drawX,
        placement.drawY,
        placement.drawW,
        placement.drawH,
      ]) {
        expect(Number.isFinite(value)).toBe(true);
      }
      expect(placement.rotatedW).toBeGreaterThan(0);
      expect(placement.rotatedH).toBeGreaterThan(0);
      expect(placement.drawW).toBeGreaterThan(0);
      expect(placement.drawH).toBeGreaterThan(0);

      const swapped = rotation === 90 || rotation === 270;
      expect(placement.rotatedW).toBe(swapped ? srcH : srcW);
      expect(placement.rotatedH).toBe(swapped ? srcW : srcH);

      if (fit === "contain") {
        expect(placement.drawW).toBeLessThanOrEqual(dstW + 1e-6);
        expect(placement.drawH).toBeLessThanOrEqual(dstH + 1e-6);
      } else if (fit === "cover") {
        expect(placement.drawW).toBeGreaterThanOrEqual(dstW - 1e-6);
        expect(placement.drawH).toBeGreaterThanOrEqual(dstH - 1e-6);
      } else {
        expect(placement.drawX).toBe(0);
        expect(placement.drawY).toBe(0);
        expect(placement.drawW).toBe(dstW);
        expect(placement.drawH).toBe(dstH);
      }
    }),
  );

  propTest(
    "rotateRgba restores exact pixels and dimensions after four 90 degree turns or two 180 degree turns",
    property(rgbaGen, (image) => {
      let rotated90 = image;
      for (let i = 0; i < 4; i++) rotated90 = rotateRgba(rotated90, 90);
      expect(rotated90.width).toBe(image.width);
      expect(rotated90.height).toBe(image.height);
      expect(Array.from(rotated90.data)).toEqual(Array.from(image.data));

      let rotated180 = image;
      for (let i = 0; i < 2; i++) rotated180 = rotateRgba(rotated180, 180);
      expect(rotated180.width).toBe(image.width);
      expect(rotated180.height).toBe(image.height);
      expect(Array.from(rotated180.data)).toEqual(Array.from(image.data));
    }),
  );
});

describe("protocol unit tests", () => {
  test("4x6 inch label at 203 dpi equals 812x1218 dots", () => {
    expect(mmToDots(inToMm(4))).toBe(812);
    expect(mmToDots(inToMm(6))).toBe(1218);
    const options = normalizeOptions(defaults);
    expect(options.widthDots).toBe(812);
    expect(options.heightDots).toBe(1218);
  });

  test("buildTestPatternBitmap and buildTestPrintJob produce a valid non-blank 1bpp TSPL job", () => {
    const options = normalizeOptions(defaults);
    const pattern = buildTestPatternBitmap(options.widthDots, options.heightDots);
    const stride = Math.ceil(options.widthDots / 8);
    expect(pattern.width).toBe(812);
    expect(pattern.height).toBe(1218);
    expect(pattern.stride).toBe(stride);
    expect(pattern.bytes.length).toBe(stride * 1218);

    let blackPixels = 0;
    let whitePixels = 0;
    for (let y = 0; y < pattern.height; y++) {
      for (let x = 0; x < pattern.width; x++) {
        const bit = (pattern.bytes[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
        if (bit === 1) whitePixels++;
        else blackPixels++;
      }
    }
    expect(blackPixels).toBeGreaterThan(0);
    expect(whitePixels).toBeGreaterThan(0);
    expect(pattern.bytes.some((byte) => byte !== 0xff)).toBe(true);

    const job = buildTestPrintJob(options);
    const decoder = new TextDecoder();
    const text = decoder.decode(job);
    expect(/^SIZE .+ mm,.+ mm\r\n/.test(text)).toBe(true);
    expect(text).toContain("SPEED");
    expect(text).toContain("DENSITY");
    expect(text).toContain("DIRECTION");
    expect(text).toContain("CLS\r\n");
    expect(text.endsWith("PRINT 1,1\r\n")).toBe(true);

    const prefix = new TextEncoder().encode(`BITMAP 0,0,${pattern.stride},${pattern.height},0,`);
    const prefixIndex = indexOfBytes(job, prefix);
    expect(prefixIndex).toBeGreaterThanOrEqual(0);
    const payloadStart = prefixIndex + prefix.length;
    expect(Array.from(job.slice(payloadStart, payloadStart + pattern.bytes.length))).toEqual(
      Array.from(pattern.bytes),
    );
    expect(decoder.decode(job.slice(payloadStart + pattern.bytes.length))).toBe(
      "\r\nPRINT 1,1\r\n",
    );
  });

  test("parsePageSelection handles all, singles, ranges, ordering and deduplication", () => {
    expect(parsePageSelection("", 5)).toEqual({ pages: [1, 2, 3, 4, 5], error: null });
    expect(parsePageSelection("   ", 5)).toEqual({ pages: [1, 2, 3, 4, 5], error: null });
    expect(parsePageSelection("all", 5)).toEqual({ pages: [1, 2, 3, 4, 5], error: null });
    expect(parsePageSelection("ALL", 5)).toEqual({ pages: [1, 2, 3, 4, 5], error: null });
    expect(parsePageSelection("1", 5)).toEqual({ pages: [1], error: null });
    expect(parsePageSelection("5", 5)).toEqual({ pages: [5], error: null });
    expect(parsePageSelection("1, 3-5, 2", 5)).toEqual({
      pages: [1, 3, 4, 5, 2],
      error: null,
    });
    expect(parsePageSelection("2, 2, 1-3, 3, 1", 5)).toEqual({
      pages: [2, 1, 3],
      error: null,
    });
    expect(parsePageSelection(" 2 - 4 ", 5)).toEqual({ pages: [2, 3, 4], error: null });
  });

  test("parsePageSelection rejects out-of-range, reversed, invalid tokens and empty documents", () => {
    const zero = parsePageSelection("all", 0);
    expect(zero.pages).toEqual([]);
    expect(zero.error).toBe("PDF has no pages.");

    const outOfRangePage = parsePageSelection("4", 3);
    expect(outOfRangePage.pages).toEqual([]);
    expect(outOfRangePage.error).toContain("Page 4 is out of range");
    expect(outOfRangePage.error).toContain("3 pages");

    const outOfRangeRange = parsePageSelection("2-4", 3);
    expect(outOfRangeRange.pages).toEqual([]);
    expect(outOfRangeRange.error).toContain('Page range "2-4" is out of range');

    const reversed = parsePageSelection("3-5, 5-3", 6);
    expect(reversed.pages).toEqual([]);
    expect(reversed.error).toContain("reversed");

    const emptyEntry = parsePageSelection("1,,2", 5);
    expect(emptyEntry.pages).toEqual([]);
    expect(emptyEntry.error).toContain("empty entry");

    const invalid = parsePageSelection("1, abc", 5);
    expect(invalid.pages).toEqual([]);
    expect(invalid.error).toContain('Invalid page "abc"');

    const zeroPage = parsePageSelection("0", 5);
    expect(zeroPage.pages).toEqual([]);
    expect(zeroPage.error).toContain("Page numbers start at 1");

    const negative = parsePageSelection("-2", 5);
    expect(negative.pages).toEqual([]);
    expect(negative.error).toContain("Page numbers start at 1");
  });
});
