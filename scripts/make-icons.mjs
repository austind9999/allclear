#!/usr/bin/env node
/**
 * Rasterises the Allclear PWA icons (icon-192.png and icon-512.png) from the
 * same geometry as apps/mobile/public/icons/icon.svg, using nothing but Node:
 * a minimal PNG encoder (RGBA, filter 0, zlib via node:zlib, CRC32) and 3x3
 * supersampling for anti-aliasing.
 *
 *   node scripts/make-icons.mjs             # writes icon-192.png and icon-512.png
 *   node scripts/make-icons.mjs 180 1024    # any sizes you like (16..4096)
 *
 * Geometry, as fractions of the icon size (icon.svg draws the same on a 512 grid):
 *   background  #161826, corner radius 112/512
 *   dot         #9184d9, radius 14 % of the size, centred
 *   rings       r 120/512 (stroke 16/512, 35 % alpha) and r 168/512 (stroke 12/512, 15 % alpha)
 *
 * The corners outside the rounded square are transparent.
 */
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = join(REPO_ROOT, 'apps', 'mobile', 'public', 'icons');
const DEFAULT_SIZES = [192, 512];

const BG = [0x16, 0x18, 0x26];
const ACCENT = [0x91, 0x84, 0xd9];
const CORNER_RADIUS = 112 / 512;
const DOT_RADIUS = 0.14;
const RINGS = [
  { radius: 120 / 512, stroke: 16 / 512, alpha: 0.35 },
  { radius: 168 / 512, stroke: 12 / 512, alpha: 0.15 },
];
const SUPERSAMPLE = 3;

// ───────────────────────────── geometry ─────────────────────────────

/** True when (x, y) lies inside a size x size square with rounded corners of `radius`. */
function insideRoundedSquare(x, y, size, radius) {
  const nearestX = Math.min(Math.max(x, radius), size - radius);
  const nearestY = Math.min(Math.max(y, radius), size - radius);
  const dx = x - nearestX;
  const dy = y - nearestY;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * Colour at one sample point: [r, g, b] in 0..255 and alpha in 0..1 (straight,
 * not premultiplied). Rings and dot are composited over the background.
 */
function shade(x, y, size) {
  if (!insideRoundedSquare(x, y, size, CORNER_RADIUS * size)) return [0, 0, 0, 0];

  let [r, g, b] = BG;
  const distance = Math.hypot(x - size / 2, y - size / 2);

  for (const ring of RINGS) {
    if (Math.abs(distance - ring.radius * size) <= (ring.stroke * size) / 2) {
      r += (ACCENT[0] - r) * ring.alpha;
      g += (ACCENT[1] - g) * ring.alpha;
      b += (ACCENT[2] - b) * ring.alpha;
    }
  }

  if (distance <= DOT_RADIUS * size) [r, g, b] = ACCENT;

  return [r, g, b, 1];
}

/** Renders size x size RGBA pixels, averaging SUPERSAMPLE^2 samples per pixel. */
function rasterise(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const n = SUPERSAMPLE;
  const samplesPerPixel = n * n;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Accumulate premultiplied colour so transparent samples do not darken edges.
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < n; sy++) {
        for (let sx = 0; sx < n; sx++) {
          const s = shade(x + (sx + 0.5) / n, y + (sy + 0.5) / n, size);
          r += s[0] * s[3];
          g += s[1] * s[3];
          b += s[2] * s[3];
          a += s[3];
        }
      }
      const offset = (y * size + x) * 4;
      if (a > 0) {
        pixels[offset] = Math.round(r / a);
        pixels[offset + 1] = Math.round(g / a);
        pixels[offset + 2] = Math.round(b / a);
      }
      pixels[offset + 3] = Math.round((a / samplesPerPixel) * 255);
    }
  }
  return pixels;
}

// ───────────────────────────── PNG encoder ─────────────────────────────

const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(...buffers) {
  let c = 0xffffffff;
  for (const buf of buffers) {
    for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeBytes, data), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

/** 8-bit RGBA, no interlace, filter type 0 on every scanline. */
function encodePng(size, rgba) {
  const stride = size * 4;
  const raw = Buffer.alloc((stride + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); // width
  ihdr.writeUInt32BE(size, 4); // height
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ───────────────────────────── main ─────────────────────────────

function parseSizes(args) {
  if (args.length === 0) return DEFAULT_SIZES;
  return args.map((arg) => {
    const n = Number.parseInt(arg, 10);
    if (!Number.isInteger(n) || n < 16 || n > 4096) {
      throw new Error(`Invalid size "${arg}" - expected an integer between 16 and 4096`);
    }
    return n;
  });
}

function main() {
  const sizes = parseSizes(process.argv.slice(2));
  mkdirSync(OUT_DIR, { recursive: true });
  for (const size of sizes) {
    const png = encodePng(size, rasterise(size));
    const file = join(OUT_DIR, `icon-${size}.png`);
    writeFileSync(file, png);
    console.log(`wrote ${relative(REPO_ROOT, file)} (${size}x${size}, ${png.length} bytes)`);
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
