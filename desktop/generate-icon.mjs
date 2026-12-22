/**
 * Zero-dependency multi-resolution Windows .ico & 256px .png generator for 方块工坊
 * Draws an isometric crystal-jade + champagne-gold voxel cube matching the app's brand mark.
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, makeChunk('IHDR', ihdr), makeChunk('IDAT', idat), makeChunk('IEND', Buffer.alloc(0))]);
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSeg(px, py, ax, ay, bx, by) {
  const vx = bx - ax, vy = by - ay;
  const wx = px - ax, wy = py - ay;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return Math.hypot(px - ax, py - ay);
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return Math.hypot(px - bx, py - by);
  const t = c1 / c2;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function blendPixel(buf, idx, r, g, b, a) {
  if (a <= 0) return;
  const srcA = a / 255;
  const dstA = buf[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  buf[idx] = Math.round((r * srcA + buf[idx] * dstA * (1 - srcA)) / outA);
  buf[idx + 1] = Math.round((g * srcA + buf[idx + 1] * dstA * (1 - srcA)) / outA);
  buf[idx + 2] = Math.round((b * srcA + buf[idx + 2] * dstA * (1 - srcA)) / outA);
  buf[idx + 3] = Math.round(outA * 255);
}

export function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = size <= 48 ? 4 : 2; // Supersampling for crisp anti-aliased edges
  const rad = size * 0.21;

  // Isometric hexagon vertices normalized to [0..1]
  const topPoly = [[0.50, 0.16], [0.81, 0.33], [0.50, 0.50], [0.19, 0.33]];
  const leftPoly = [[0.19, 0.33], [0.50, 0.50], [0.50, 0.85], [0.19, 0.68]];
  const rightPoly = [[0.81, 0.33], [0.50, 0.50], [0.50, 0.85], [0.81, 0.68]];
  const innerFacet = [[0.50, 0.23], [0.69, 0.33], [0.50, 0.43], [0.31, 0.33]];

  const edges = [
    [0.50, 0.16, 0.81, 0.33],
    [0.81, 0.33, 0.81, 0.68],
    [0.81, 0.68, 0.50, 0.85],
    [0.50, 0.85, 0.19, 0.68],
    [0.19, 0.68, 0.19, 0.33],
    [0.19, 0.33, 0.50, 0.16],
    [0.19, 0.33, 0.50, 0.50],
    [0.81, 0.33, 0.50, 0.50],
    [0.50, 0.50, 0.50, 0.85],
  ];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let accR = 0, accG = 0, accB = 0, accA = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const px = x + (sx + 0.5) / ss;
          const py = y + (sy + 0.5) / ss;
          const nx = px / size;
          const ny = py / size;

          // Rounded square glass badge SDF
          const pad = size * 0.04;
          const bx = Math.max(0, Math.abs(px - size / 2) - (size / 2 - pad - rad));
          const by = Math.max(0, Math.abs(py - size / 2) - (size / 2 - pad - rad));
          const sd = Math.hypot(bx, by) - rad;
          if (sd > 0.6) continue;

          const cov = Math.max(0, Math.min(1, 0.6 - sd));
          // Deep frosted glacier glass background gradient
          let r = 18 + nx * 16 + (1 - ny) * 18;
          let g = 46 + (1 - ny) * 32 + nx * 14;
          let b = 76 + (1 - nx) * 24 + (1 - ny) * 20;

          // Top frosted specular sheen inside badge
          const sheen = Math.max(0, 1 - ny * 2.2) * 0.24;
          r += 255 * sheen;
          g += 255 * sheen;
          b += 255 * sheen;

          // Subtle luminous glass border
          if (sd > -Math.max(1.4, size * 0.028)) {
            const rim = Math.max(0.14, 0.44 - ny * 0.28);
            r = r * (1 - rim) + 225 * rim;
            g = g * (1 - rim) + 246 * rim;
            b = b * (1 - rim) + 255 * rim;
          }

          // Isometric cube faces
          if (pointInPoly(nx, ny, topPoly)) {
            // Champagne gold top face
            const grad = (nx - 0.19) / 0.62;
            r = 248 - grad * 22;
            g = 216 - grad * 28;
            b = 142 - grad * 26;
            if (pointInPoly(nx, ny, innerFacet)) {
              r = Math.min(255, r + 14);
              g = Math.min(255, g + 14);
              b = Math.min(255, b + 18);
            }
          } else if (pointInPoly(nx, ny, leftPoly)) {
            // Ice-jade left face
            const grad = (ny - 0.33) / 0.52;
            r = 98 - grad * 28;
            g = 224 - grad * 42;
            b = 212 - grad * 30;
          } else if (pointInPoly(nx, ny, rightPoly)) {
            // Deep cerulean-jade shaded right face
            const grad = (ny - 0.33) / 0.52;
            r = 46 - grad * 16;
            g = 138 - grad * 32;
            b = 158 - grad * 26;
          }

          // Crisp highlight lines along cube edges
          let minD = 999;
          for (const [ax, ay, ex, ey] of edges) {
            const d = distToSeg(nx, ny, ax, ay, ex, ey);
            if (d < minD) minD = d;
          }
          const lineW = size <= 24 ? 0.024 : 0.015;
          if (minD < lineW) {
            const k = (1 - minD / lineW) * 0.58;
            r = r * (1 - k) + 255 * k;
            g = g * (1 - k) + 255 * k;
            b = b * (1 - k) + 255 * k;
          }

          accR += Math.min(255, Math.max(0, r)) * cov;
          accG += Math.min(255, Math.max(0, g)) * cov;
          accB += Math.min(255, Math.max(0, b)) * cov;
          accA += cov;
        }
      }
      const samples = ss * ss;
      if (accA > 0) {
        const idx = (y * size + x) * 4;
        blendPixel(
          buf,
          idx,
          Math.round(accR / accA),
          Math.round(accG / accA),
          Math.round(accB / accA),
          Math.round((accA / samples) * 255),
        );
      }
    }
  }
  return buf;
}

export function buildIcoBuffer(sizes = [16, 32, 48, 256]) {
  const images = sizes.map((sz) => ({
    size: sz,
    png: encodePng(sz, sz, renderIconRgba(sz)),
  }));
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: ICO
  header.writeUInt16LE(images.length, 4);

  const dirSize = images.length * 16;
  const entries = Buffer.alloc(dirSize);
  let offset = 6 + dirSize;

  for (let i = 0; i < images.length; i++) {
    const { size, png } = images[i];
    const base = i * 16;
    entries[base + 0] = size >= 256 ? 0 : size;
    entries[base + 1] = size >= 256 ? 0 : size;
    entries[base + 2] = 0; // palette
    entries[base + 3] = 0; // reserved
    entries.writeUInt16LE(1, base + 4); // planes
    entries.writeUInt16LE(32, base + 6); // bpp
    entries.writeUInt32LE(png.length, base + 8);
    entries.writeUInt32LE(offset, base + 12);
    offset += png.length;
  }

  return {
    ico: Buffer.concat([header, entries, ...images.map((i) => i.png)]),
    png256: images.find((i) => i.size === 256)?.png || images[images.length - 1].png,
  };
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || '')) {
  const outDir = resolve(dirname(fileURLToPath(import.meta.url)), 'assets');
  mkdirSync(outDir, { recursive: true });
  const { ico, png256 } = buildIcoBuffer([16, 32, 48, 256]);
  writeFileSync(resolve(outDir, 'icon.ico'), ico);
  writeFileSync(resolve(outDir, 'icon.png'), png256);
  console.log(`Generated icon.ico (${ico.length} bytes) & icon.png (${png256.length} bytes) in ${outDir}`);
}
