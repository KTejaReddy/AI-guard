/**
 * Icon generator.
 *
 * Renders AI Guard's mark (gradient rounded square + shield + check) into PNG files
 * using nothing but Node's built-in zlib. No image libraries, no binary assets in the
 * repository — the icons are reproducible from this file.
 */

import { deflateSync } from "node:zlib";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function encodePng(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([signature, chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

/** Signed distance to a rounded rectangle (negative inside). */
function sdRoundRect(px, py, halfW, halfH, radius) {
  const dx = Math.abs(px) - (halfW - radius);
  const dy = Math.abs(py) - (halfH - radius);
  const ax = Math.max(dx, 0);
  const ay = Math.max(dy, 0);
  return Math.hypot(ax, ay) + Math.min(Math.max(dx, dy), 0) - radius;
}

/** Distance from a point to a line segment (used to draw the check mark). */
function sdSegment(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / (vx * vx + vy * vy)));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function renderIcon(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const center = size / 2;
  const cornerRadius = size * 0.24;
  const shieldHalf = size * 0.3;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x + 0.5 - center;
      const py = y + 0.5 - center;
      const i = (y * size + x) * 4;

      // Background: gradient rounded square (#5b8cff → #7c5bff).
      const bgDist = sdRoundRect(px, py, center - 0.5, center - 0.5, cornerRadius);
      const bgAlpha = Math.max(0, Math.min(1, 0.5 - bgDist));
      const t = Math.max(0, Math.min(1, (px + center) / size + (py + center) / size / 2));
      const bgR = Math.round(0x5b + (0x7c - 0x5b) * t);
      const bgG = Math.round(0x8c + (0x5b - 0x8c) * t);
      const bgB = Math.round(0xff + (0xff - 0xff) * t);

      // Shield outline (thick stroked rounded shape) using a rounded-rect distance.
      const shieldDist = Math.abs(sdRoundRect(px, py + size * 0.02, shieldHalf, shieldHalf * 1.12, size * 0.1)) - size * 0.045;
      const shieldAlpha = Math.max(0, Math.min(1, 0.5 - shieldDist));

      // Check mark inside the shield.
      const checkDist = Math.min(
        sdSegment(px, py, -shieldHalf * 0.42, shieldHalf * 0.02, -shieldHalf * 0.1, shieldHalf * 0.36),
        sdSegment(px, py, -shieldHalf * 0.1, shieldHalf * 0.36, shieldHalf * 0.48, -shieldHalf * 0.34),
      );
      const checkAlpha = Math.max(0, Math.min(1, size * 0.032 - checkDist));

      const white = Math.max(shieldAlpha, checkAlpha);
      const alpha = Math.max(bgAlpha, white * bgAlpha);
      const r = Math.round(bgR * (1 - white) + 255 * white);
      const g = Math.round(bgG * (1 - white) + 255 * white);
      const b = Math.round(bgB * (1 - white) + 255 * white);

      rgba[i] = r;
      rgba[i + 1] = g;
      rgba[i + 2] = b;
      rgba[i + 3] = Math.round(alpha * 255);
    }
  }
  return encodePng(size, size, rgba);
}

const target = process.argv[2] ?? "dist/icons";
const sizes = [16, 32, 48, 128];
mkdirSync(target, { recursive: true });
for (const size of sizes) {
  const file = join(target, `icon${size}.png`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, renderIcon(size));
  console.log(`wrote ${file}`);
}
