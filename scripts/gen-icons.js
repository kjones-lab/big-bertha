'use strict';
/* Generate PWA icons: red Rider-Back style motif drawn pixel-by-pixel, PNG via zlib. */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = new Int32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; table[n] = c; }
  }
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}
function encodePNG(w, h, pixels) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    pixels.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function drawIcon(size, maskable) {
  const px = Buffer.alloc(size * size * 4);
  const cx = size / 2, cy = size / 2;
  const pad = maskable ? size * 0.14 : size * 0.045;
  const cardW = size - pad * 2, cardH = size - pad * 2;
  const rx = pad, ry = pad;
  const corner = size * 0.07;
  function set(x, y, r, g, b) {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    const i = (y * size + x) * 4;
    px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255;
  }
  function inRoundedRect(x, y, x0, y0, w, h, r) {
    if (x < x0 || y < y0 || x >= x0 + w || y >= y0 + h) return false;
    const dx = Math.max(x0 + r - x, 0, x - (x0 + w - r - 1));
    const dy = Math.max(y0 + r - y, 0, y - (y0 + h - r - 1));
    return dx * dx + dy * dy <= r * r;
  }
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // background: deep table green-brown for maskable bleed, else transparent-ish dark
      set(x, y, 43, 30, 20);
      if (inRoundedRect(x, y, rx, ry, cardW, cardH, corner)) {
        // card back: classic red with subtle radial shading
        const d = Math.hypot(x - cx, y - cy) / (size * 0.7);
        const rC = Math.max(120, 178 - d * 60), gC = 16, bC = 32;
        set(x, y, rC, gC, bC);
        // white border ring
        const inset = size * 0.028;
        if (!inRoundedRect(x, y, rx + inset, ry + inset, cardW - inset * 2, cardH - inset * 2, corner * 0.8)) set(x, y, 245, 240, 230);
        else {
          // inner oval medallion
          const ex = (x - cx) / (cardW * 0.30), ey = (y - cy) / (cardH * 0.36);
          const e = ex * ex + ey * ey;
          if (e < 1.05 && e > 0.78) set(x, y, 245, 240, 230);
          else if (e <= 0.78) {
            // cherub-ish twin circles + wheel spokes motif
            const lx = (x - (cx - cardW * 0.11)) / (cardW * 0.075), ly = (y - (cy - cardH * 0.10)) / (cardW * 0.075);
            const rxv = (x - (cx + cardW * 0.11)) / (cardW * 0.075), ryv = (y - (cy - cardH * 0.10)) / (cardW * 0.075);
            if (lx * lx + ly * ly < 1 || rxv * rxv + ryv * ryv < 1) set(x, y, 245, 240, 230);
            else {
              const ang = Math.atan2(y - cy, x - cx);
              const spoke = Math.abs(Math.sin(ang * 6)) < 0.25 && Math.hypot(x - cx, y - cy) < cardW * 0.20;
              if (spoke) set(x, y, 230, 200, 170);
            }
          }
          // diamond lattice dots
          const cell = size * 0.055;
          const gx = Math.round((x - rx) / cell), gy = Math.round((y - ry) / cell);
          if (Math.abs((x - rx) - gx * cell) < 1.4 && Math.abs((y - ry) - gy * cell) < 1.4 && (gx + gy) % 2 === 0) set(x, y, 215, 90, 95);
        }
      }
    }
  }
  return encodePNG(size, size, px);
}
const outDir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), drawIcon(192, false));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512, false));
fs.writeFileSync(path.join(outDir, 'icon-maskable-512.png'), drawIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), drawIcon(180, false));
console.log('icons written to', outDir);
