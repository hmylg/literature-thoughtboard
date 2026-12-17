// Builds the app icons from the hand-drawn sources in
// apps/desktop/src-tauri/icons/source/. Small sizes use simpler drawings so
// the icon stays legible in a taskbar or Dock:
//   tiny.svg   16-24 px     small.svg  32-48 px
//   medium.svg 64 px        large.svg  128 px and up
// Usage: node scripts/make-icons.mjs [preview.png]
// Uses the Chromium that Playwright already installs for the e2e tests; no
// extra dependency. Run it again after editing any source SVG.
/* global Image, document -- used inside page.evaluate, which runs in the browser */
import { chromium } from '@playwright/test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const dir = 'apps/desktop/src-tauri/icons';
const variant = (size) =>
  size <= 24 ? 'tiny' : size <= 48 ? 'small' : size <= 64 ? 'medium' : 'large';
const sizes = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

const sources = {};
for (const name of ['tiny', 'small', 'medium', 'large'])
  sources[name] = (await readFile(join(dir, 'source', `${name}.svg`))).toString(
    'base64',
  );

const browser = await chromium.launch();
const page = await browser.newPage();
// Rasterise each size straight from the vector, so edges are fitted to that
// pixel grid instead of being scaled down from a large bitmap.
const rendered = await page.evaluate(
  async ({ sources, jobs }) => {
    const out = {};
    for (const { size, name } of jobs) {
      const image = new Image();
      image.src = `data:image/svg+xml;base64,${sources[name]}`;
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0, size, size);
      out[size] = {
        png: canvas.toDataURL('image/png').split(',')[1],
        rgba:
          size <= 32 ? [...context.getImageData(0, 0, size, size).data] : [],
      };
    }
    return out;
  },
  { sources, jobs: sizes.map((size) => ({ size, name: variant(size) })) },
);
const png = (size) => Buffer.from(rendered[size].png, 'base64');

// Tauri's window and tray icon.
await writeFile(join(dir, 'icon.png'), png(512));

// Windows .ico: a directory followed by one PNG per size.
const icoSizes = [16, 24, 32, 48, 64, 256];
const header = Buffer.alloc(6 + 16 * icoSizes.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(icoSizes.length, 4);
let offset = header.length;
icoSizes.forEach((size, i) => {
  const at = 6 + 16 * i,
    data = png(size);
  header[at] = header[at + 1] = size === 256 ? 0 : size;
  header.writeUInt16LE(1, at + 4);
  header.writeUInt16LE(32, at + 6);
  header.writeUInt32LE(data.length, at + 8);
  header.writeUInt32LE(offset, at + 12);
  offset += data.length;
});
await writeFile(
  join(dir, 'icon.ico'),
  Buffer.concat([header, ...icoSizes.map(png)]),
);

// macOS .icns. 16 and 32 px also get the classic RGB + mask pair (written as
// literal runs) that older Finder views read; everything else is PNG.
function channels(size) {
  const { rgba } = rendered[size],
    pixels = size * size,
    packed = [];
  for (let channel = 0; channel < 3; channel++)
    for (let start = 0; start < pixels; start += 128) {
      const count = Math.min(128, pixels - start);
      packed.push(count - 1);
      for (let i = 0; i < count; i++)
        packed.push(rgba[(start + i) * 4 + channel]);
    }
  const mask = Buffer.alloc(pixels);
  for (let i = 0; i < pixels; i++) mask[i] = rgba[i * 4 + 3];
  return { rgb: Buffer.from(packed), mask };
}
const small = channels(16),
  large = channels(32);
const entries = [
  ['is32', small.rgb],
  ['s8mk', small.mask],
  ['il32', large.rgb],
  ['l8mk', large.mask],
  ['ic11', png(32)],
  ['ic12', png(64)],
  ['ic07', png(128)],
  ['ic13', png(256)],
  ['ic08', png(256)],
  ['ic14', png(512)],
  ['ic09', png(512)],
  ['ic10', png(1024)],
].map(([type, data]) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'latin1');
  head.writeUInt32BE(data.length + 8, 4);
  return Buffer.concat([head, data]);
});
const body = Buffer.concat(entries),
  icns = Buffer.alloc(8);
icns.write('icns', 0, 'latin1');
icns.writeUInt32BE(body.length + 8, 4);
await writeFile(join(dir, 'icon.icns'), Buffer.concat([icns, body]));

// Optional contact sheet: every size at 1:1 on a light and a dark surface.
if (process.argv[2]) {
  const row = sizes
    .filter((size) => size <= 256)
    .map(
      (size) =>
        `<img width="${size}" height="${size}" src="data:image/png;base64,${rendered[size].png}">`,
    )
    .join('');
  // The small sizes again at 4x, pixel for pixel, to judge legibility.
  const zoomed = sizes
    .filter((size) => size <= 48)
    .map(
      (size) =>
        `<img width="${size * 4}" height="${size * 4}" style="image-rendering:pixelated" src="data:image/png;base64,${rendered[size].png}">`,
    )
    .join('');
  await page.setViewportSize({ width: 800, height: 1076 });
  await page.setContent(
    `<body style="margin:0">${['#e9edf2', '#22262b']
      .map(
        (background) =>
          `<div style="display:flex;gap:18px;align-items:center;padding:22px;background:${background}">${row}</div><div style="display:flex;gap:18px;align-items:center;padding:22px;background:${background}">${zoomed}</div>`,
      )
      .join('')}</body>`,
  );
  await page.screenshot({ path: process.argv[2] });
}
await browser.close();
console.log(`icons written to ${dir}`);
