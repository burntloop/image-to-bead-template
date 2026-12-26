// Pictures and measurements shared by the tests.
import { readFileSync } from 'node:fs';
import { decode } from 'fast-png';
import { ciede2000, hexToRgb, linearToCielab, srgbToLinear } from '../src/color.js';

export const url = (name) => new URL(`./fixtures/${name}`, import.meta.url);
export const manifest = JSON.parse(readFileSync(url('manifest.json'), 'utf8'));

export function fixture(name) {
  const png = decode(readFileSync(url(name)));
  if (png.channels === 4) return { width: png.width, height: png.height, data: new Uint8ClampedArray(png.data) };
  const n = png.width * png.height;
  const data = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) data[i * 4 + k] = png.palette ? png.palette[png.data[i]][k] : png.data[i * png.channels + (png.channels < 3 ? 0 : k)];
    data[i * 4 + 3] = png.palette?.[png.data[i]][3] ?? 255;
  }
  return { width: png.width, height: png.height, data };
}

// `at` gives a hex colour, { r, g, b }, or nothing for a see-through pixel.
export function paint(width, height, at) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = at(x, y);
      if (c) data.set([...Object.values(typeof c === 'string' ? hexToRgb(c) : c), 255], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

// Average of n x n sample points per pixel, for smooth edges.
export function paintSmooth(width, height, at, n = 3) {
  const big = paint(width * n, height * n, (x, y) => at((x + 0.5) / n, (y + 0.5) / n));
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const sum = [0, 0, 0, 0];
    for (let k = 0; k < n * n; k++) {
      const p = ((Math.floor(i / width) * n + Math.floor(k / n)) * width * n + (i % width) * n + (k % n)) * 4;
      const a = big.data[p + 3];
      for (let c = 0; c < 3; c++) sum[c] += big.data[p + c] * a;
      sum[3] += a;
    }
    for (let c = 0; c < 3; c++) data[i * 4 + c] = sum[3] ? sum[c] / sum[3] : 0;
    data[i * 4 + 3] = sum[3] / (n * n);
  }
  return { width, height, data };
}

export const lab = (hex) => {
  const { r, g, b } = hexToRgb(hex);
  return linearToCielab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
};
export const gap = (a, b) => ciede2000(lab(a), lab(b));
