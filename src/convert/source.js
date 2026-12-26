// Reads a picture once: finds a pixel-art grid or shrinks it, and works out what kind of picture it is.

import { LINEAR_LUT } from '../color.js';
import { dropGlow, findBackground } from './background.js';
import { findBlurredGrid, findPixelGrid, readLattice } from './grid.js';
import { fillLab, labDist, pixelGap } from './util.js';

const WORK_AREA = 1.2e6; // pixels kept from a big photo before the real work starts

// Kept per image object, so moving a slider doesn't redo it.
const sourceCache = new WeakMap();

export function getSource(image) {
  if (!image || !(image.width >= 1) || !(image.height >= 1) || !image.data || image.data.length < image.width * image.height * 4) {
    throw new Error('Not a usable image');
  }
  const cached = sourceCache.get(image);
  if (cached && cached.data === image.data) return cached.src;

  const { width: W, height: H, data } = image;
  let clear = 0;
  for (let i = 3; i < W * H * 4; i += 4) if (data[i] < 128) clear++;
  const hasTransparency = clear > 0 && clear >= W * H * 0.0005;

  const lattice = findPixelGrid(image) || findBlurredGrid(image);
  const plane = !lattice ? shrink(image) : lattice.plane || readLattice(image, lattice);
  const src = {
    plane,
    hasTransparency,
    grid: lattice ? { cell: Math.round(lattice.cell * 100) / 100, width: plane.w, height: plane.h } : null,
    noise: lattice ? lattice.noise : 0,
    mixed: lattice?.mixed && lattice.cell >= 6 ? lattice.mixed : null,
  };
  if (hasTransparency && !lattice) dropGlow(plane);
  src.autoBackground = findBackground(plane, hasTransparency, src.noise);
  src.kind = lattice ? 'pixel-art' : classify(plane, src.autoBackground);
  sourceCache.set(image, { data, src });
  return src;
}

function shrink({ width: W, height: H, data }) {
  const f = Math.max(1, Math.ceil(Math.sqrt((W * H) / WORK_AREA)));
  const w = Math.ceil(W / f);
  const h = Math.ceil(H / f);
  const lin = new Float32Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y1 = Math.min(H, (y + 1) * f);
    for (let x = 0; x < w; x++) {
      const x1 = Math.min(W, (x + 1) * f);
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let yy = y * f; yy < y1; yy++) {
        for (let xx = x * f, p = (yy * W + xx) * 4; xx < x1; xx++, p += 4) {
          const al = data[p + 3];
          r += LINEAR_LUT[data[p]] * al;
          g += LINEAR_LUT[data[p + 1]] * al;
          b += LINEAR_LUT[data[p + 2]] * al;
          a += al;
        }
      }
      const n = 255 * (y1 - y * f) * (x1 - x * f);
      const o = (y * w + x) * 4;
      lin[o] = r / n;
      lin[o + 1] = g / n;
      lin[o + 2] = b / n;
      lin[o + 3] = a / n;
    }
  }
  return fillLab({ w, h, lin });
}

function classify(plane, bg) {
  const { w, h, lin, lab } = plane;
  const bins = new Map();
  const D = Math.max(1, Math.round(Math.min(Math.max(w, h) / 150, Math.min(w, h) / 20)));
  let n = 0;
  let flat = 0;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (lin[i * 4 + 3] < 0.5) continue;
      if (bg.flat && bg.seeds.some((c) => labDist(lab, i * 3, c) < bg.tolerance)) continue;
      n++;
      const q = i * 3;
      const key = Math.round(lab[q] * 16) * 1e4 + Math.round(lab[q + 1] * 25) * 100 + Math.round(lab[q + 2] * 25);
      bins.set(key, (bins.get(key) || 0) + 1);
      if (x + D < w && y + D < h && pixelGap(lab, i, i + D) < 0.006 && pixelGap(lab, i, i + D * w) < 0.006) flat++;
    }
  }
  if (!n) return 'graphic';
  const top = [...bins.values()].sort((a, b) => b - a);
  const share = top.slice(0, 8).reduce((s, v) => s + v, 0) / n;
  const flatShare = flat / n;
  return share + 0.5 * flatShare > 1 || fewFlatColours(plane, bg) ? 'graphic' : 'photo';
}

// Small or JPEG drawings have so many blurred and noisy edge pixels that the test above takes them for photos.
// So look away from the edges: a drawing has a few colours there, and little between "calm" and "hard edge".
function fewFlatColours({ w, h, lin, lab }, bg) {
  const near = Math.max(bg.tolerance, 0.02);
  const inside = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inside[i] = lin[i * 4 + 3] >= 0.5 && !(bg.flat && bg.seeds.some((c) => labDist(lab, i * 3, c) < near)) ? 1 : 0;
  const R = 2;
  let n = 0;
  let calm = 0;
  let soft = 0;
  const bins = new Map();
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!inside[i]) continue;
      n++;
      const q = i * 3;
      let step = 0;
      for (let dy = -R; dy <= R; dy += R) {
        for (let dx = -R; dx <= R; dx += R) {
          if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
          const p = q + (dy * w + dx) * 3;
          const d = (lab[q] - lab[p]) ** 2 + (lab[q + 1] - lab[p + 1]) ** 2 + (lab[q + 2] - lab[p + 2]) ** 2;
          if (d > step) step = d;
        }
      }
      if (step >= 0.05 ** 2) {
        if (step < 0.12 ** 2) soft++;
        continue;
      }
      calm++;
      const key = (Math.round(lab[q] * 66) * 256 + Math.round(lab[q + 1] * 66) + 128) * 256 + Math.round(lab[q + 2] * 66) + 128;
      let b = bins.get(key);
      if (!b) bins.set(key, (b = { c: [0, 0, 0], n: 0 }));
      for (let k = 0; k < 3; k++) b.c[k] += lab[q + k];
      b.n++;
    }
  }
  if (!calm || soft > 0.25 * n || n - calm - soft < soft) return false;
  let left = [...bins.values()].map((b) => ({ c: b.c.map((v) => v / b.n), n: b.n })).sort((a, b) => b.n - a.n);
  let covered = 0;
  for (let k = 0; k < 6 && left.length; k++) {
    let best = null;
    for (const p of left.slice(0, 12)) {
      const size = left.reduce((s, o) => s + (labDist(p.c, 0, o.c) < 0.03 ? o.n : 0), 0);
      if (!best || size > best.size) best = { c: p.c, size };
    }
    covered += best.size;
    left = left.filter((o) => labDist(best.c, 0, o.c) >= 0.03);
  }
  return covered > 0.945 * calm;
}
