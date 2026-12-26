// Picture -> bead pattern. Pure functions, no DOM.
//
// source image -> (pixel-art grid found? one sample per art pixel : shrink) -> cut out background -> crop
//   -> one target colour per bead (crisp or smooth sampling) -> pick the bead colours -> tidy up

import {
  LINEAR_LUT,
  ciede2000,
  hexToRgb,
  linearToOklab,
  linearToCielab,
  oklabToCielab,
  oklabToLinear,
  linearToSrgb,
  rgbToHex,
} from './color.js';
import { colourName, describeColours } from './describe.js';

export const MAX_BEADS = 400;
const WORK_AREA = 1.2e6; // pixels kept from a big photo before the real work starts
const EMPTY = -1;
// A line lying exactly between two beads covers half its width in each, so a claim needs a bit less than half.
const LINE_CLAIM = 0.4;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const num = (v, fallback) => (Number.isFinite(+v) && v !== null && v !== '' && v !== undefined ? +v : fallback);

// ---------------------------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------------------------

export function analyzeImage(image) {
  const src = getSource(image);
  const bg = src.autoBackground;
  const cut = cutOut(src, { mode: 'auto', tolerance: undefined, trim: true });
  return {
    hasTransparency: src.hasTransparency,
    background: bg.color,
    pixelGrid: src.grid,
    kind: src.kind,
    suggested: suggestSize(src, cut),
  };
}

export function convertImage(image, options = {}) {
  const src = getSource(image);
  const fromImage = options.colors === 'image';
  let palette = fromImage ? null : preparePalette(options.colors);
  const maxColors = clamp(Math.round(num(options.maxColors, 16)), 1, 60);
  const cleanup = clamp(Math.round(num(options.cleanup, 1)), 0, 3);
  // Colours not to use in 'image' mode: hex strings, or { hex, name } so that no other colour takes over the name.
  const exclude = (Array.isArray(options.exclude) ? options.exclude : []).map((c) => (typeof c === 'string' ? { hex: c } : c));
  const cut = cutOut(src, {
    mode: options.background || 'auto',
    tolerance: options.backgroundTolerance,
    trim: options.trim !== false,
  });
  const { width, height } = targetSize(src, cut, options);

  const wanted = options.sampling === 'crisp' || options.sampling === 'smooth' ? options.sampling : 'auto';
  const sampling = wanted === 'auto' ? (src.kind === 'photo' ? 'smooth' : 'crisp') : wanted;
  const native = !!src.grid && width === cut.crop.w && height === cut.crop.h;

  let beads;
  if (native) beads = sampleNative(cut, src.noise);
  else if (sampling === 'crisp') beads = sampleCrisp(cut, width, height, src.kind);
  else beads = sampleSmooth(cut, width, height);

  // Bead ranges are duller than photos, so photos start from a slight boost.
  const adjust = adjustColours(beads, options, src.kind === 'photo' && !fromImage ? 0.13 : 0);
  const dither = !!options.dither && !native;
  if (fromImage) palette = imagePalette(beads, maxColors, width);
  const chosen = fromImage ? palette.map((_, p) => p) : choosePalette(beads, palette, maxColors, width);
  let cells;
  if (dither) cells = ditherCells(beads, width, height, palette, chosen);
  else {
    cells = matchCells(beads, palette, chosen, width, fromImage ? 0 : maxColors);
    if (cleanup > 0) tidy(cells, beads, width, height, palette, chosen, native ? cleanup - 1 : cleanup);
  }
  if (fromImage) {
    if (sampling === 'crisp' && !native && !dither) trueColours(cells, palette, cut, width, height, adjust);
    mergeAlike(cells, palette, native ? 0 : 0.003, sampling === 'smooth' && !native, beads.noise);
    leaveOut(cells, palette, exclude);
  }
  return finish(cells, width, height, palette, {
    sampling,
    pixelGrid: src.grid,
    backgroundRemoved: cut.backgroundRemoved,
    background: cut.backdrop.length ? { names: [...new Set(cut.backdrop.map((c) => colourName(okToHex(c))))] } : null,
  }, { size: options.beadSize, taken: exclude });
}

function finish(cells, width, height, palette, info, naming) {
  const counts = new Map();
  for (const c of cells) if (c >= 0) counts.set(c, (counts.get(c) || 0) + 1);
  const order = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const remap = new Map(order.map(([p], i) => [p, i]));
  const out = new Int16Array(cells.length);
  let totalBeads = 0;
  for (let i = 0; i < cells.length; i++) {
    out[i] = cells[i] < 0 ? EMPTY : remap.get(cells[i]);
    if (cells[i] >= 0) totalBeads++;
  }
  const beads = palette.length && !palette[0].bead
    ? describeColours(order.map(([p]) => okToHex(palette[p].ok)), naming)
    : order.map(([p]) => palette[p].bead);
  const colors = order.map(([, count], i) => {
    const { code, name, hex, note } = beads[i];
    return note === undefined ? { code, name, hex, count } : { code, name, hex, count, note };
  });
  return { width, height, cells: out, colors, totalBeads, info };
}

function preparePalette(colors) {
  if (!Array.isArray(colors) || !colors.length) throw new Error('convertImage needs at least one bead colour');
  return colors.map((bead) => {
    const { r, g, b } = hexToRgb(bead.hex);
    const lin = [LINEAR_LUT[r], LINEAR_LUT[g], LINEAR_LUT[b]];
    return { bead, lin, cie: linearToCielab(...lin), ok: linearToOklab(...lin, [0, 0, 0]) };
  });
}

// ---------------------------------------------------------------------------------------------
// Source preparation (cached per image object, so moving a slider doesn't redo it)
// ---------------------------------------------------------------------------------------------

const sourceCache = new WeakMap();

// A "plane" is { w, h, lin: premultiplied linear RGBA (4 floats per pixel), lab: OKLab (3 floats per pixel) }.
function getSource(image) {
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

function fillLab(plane) {
  const { w, h, lin } = plane;
  const lab = new Float32Array(w * h * 3);
  let last = -1; // flat pictures repeat the previous colour a lot, and cube roots are slow
  for (let i = 0, p = 0, q = 0; i < w * h; i++, p += 4, q += 3) {
    const a = lin[p + 3];
    if (a <= 0) continue;
    const l = last * 4;
    if (last >= 0 && lin[p] === lin[l] && lin[p + 1] === lin[l + 1] && lin[p + 2] === lin[l + 2] && a === lin[l + 3]) {
      for (let k = 0; k < 3; k++) lab[q + k] = lab[last * 3 + k];
    } else {
      linearToOklab(lin[p] / a, lin[p + 1] / a, lin[p + 2] / a, lab, q);
    }
    last = i;
  }
  plane.lab = lab;
  return plane;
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

// ---------------------------------------------------------------------------------------------
// Pixel-art grid detection
// ---------------------------------------------------------------------------------------------

const EDGE = 24; // smaller steps than this are treated as JPEG noise

function edgeProfiles({ width: W, height: H, data }) {
  const ex = new Float64Array(W);
  const ey = new Float64Array(H);
  const step = (p, q) => {
    const a = data[p + 3];
    const b = data[q + 3];
    let d = Math.abs(a - b);
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(data[p + k] * a - data[q + k] * b) / 255);
    return d > EDGE ? Math.min(d, 96) : 0;
  };
  const sy = Math.max(1, Math.floor(H / 700));
  const sx = Math.max(1, Math.floor(W / 700));
  for (let y = 0; y < H; y += sy) for (let x = 1, p = (y * W + 1) * 4; x < W; x++, p += 4) ex[x] += step(p, p - 4);
  for (let y = 1; y < H; y++) for (let x = 0, p = y * W * 4; x < W; x += sx, p += 4 * sx) ey[y] += step(p, p - W * 4);
  return [ex, ey];
}

const sparse = (e) => {
  const at = [];
  for (let i = 0; i < e.length; i++) if (e[i] > 0) at.push(i, e[i]);
  return at;
};

// How well the edges line up with a comb of period c: 1 = all of them on it, 0 = spread evenly.
function comb(at, c) {
  let re = 0;
  let im = 0;
  let sum = 0;
  const k = (2 * Math.PI) / c;
  for (let i = 0; i < at.length; i += 2) {
    re += at[i + 1] * Math.cos(k * at[i]);
    im += at[i + 1] * Math.sin(k * at[i]);
    sum += at[i + 1];
  }
  return { mag: Math.hypot(re, im), sum, phase: ((Math.atan2(im, re) / k) % c + c) % c };
}

function findPixelGrid(image) {
  const { width: W, height: H } = image;
  const ones = nativeSprite(image);
  if (Math.min(W, H) < 16) return ones;
  const [ex, ey] = edgeProfiles(image).map(sparse);
  if (!ex.length || !ey.length) return ones;

  const cMax = Math.min(W, H) / 7;
  const L = Math.max(W, H);
  const tried = [];
  for (let c = 1.9; c <= cMax; c += (0.4 * c * c) / L) {
    const x = comb(ex, c);
    const y = comb(ey, c);
    const [fx, fy] = [x.mag / x.sum, y.mag / y.sum];
    tried.push({ c, both: fx > 0.5 && fy > 0.5 ? (x.mag + y.mag) / (x.sum + y.sum) : 0, fx, fy });
  }
  // Every divisor of the true cell size scores well too, so take the largest that does.
  const largest = (key, least) => {
    const best = tried.reduce((m, t) => Math.max(m, t[key]), 0);
    if (best < least) return 0;
    return tried.reduce((c, t) => (t[key] >= best * 0.9 ? t.c : c), 0);
  };
  let cx = largest('both', 0.6);
  let cy = cx;
  if (!cx) {
    // Stretched a little in one direction?
    cx = largest('fx', 0.8);
    cy = largest('fy', 0.8);
    if (!cx || !cy || Math.max(cx, cy) > 1.34 * Math.min(cx, cy)) return ones;
  }

  const refine = (at, size, start) => {
    let c0 = start;
    let top = comb(at, c0);
    const span = (0.5 * c0 * c0) / size;
    for (let k = -40; k <= 40; k++) {
      const c = start + (k / 40) * span;
      const t = comb(at, c);
      if (t.mag > top.mag) [top, c0] = [t, c];
    }
    if (Math.abs(c0 - Math.round(c0)) < (0.25 * c0) / size) c0 = Math.round(c0);
    return axisCells(size, c0, top.phase);
  };
  const xs = refine(ex, W, cx);
  const ys = refine(ey, H, cy);
  if (xs.length < 7 || ys.length < 7 || Math.max(xs.length, ys.length) > 256) return ones;
  // A few straight edges (a flag, a framed box) line up with some comb by luck. Real art uses many lines.
  if (linesUsed(ex, xs) < 5 || linesUsed(ey, ys) < 5) return ones;

  const pitch = (cells) => (cells.length > 3 ? (cells[cells.length - 2][0] - cells[1][0]) / (cells.length - 3) : cells[0][1] - cells[0][0]);
  const lattice = { cell: (pitch(xs) + pitch(ys)) / 2, xs, ys, noise: 0 };
  const { rough, noise, mixed } = latticeNoise(image, lattice);
  if (rough > 0.1) return ones;
  lattice.noise = noise;
  lattice.mixed = mixed;
  return lattice;
}

// Cell spans [start, end) along one axis; slivers cut off by the picture edge are ignored.
function axisCells(size, c, phase) {
  const cells = [];
  for (let s = phase - c; s < size; s += c) {
    const from = Math.max(0, s);
    const to = Math.min(size, s + c);
    if (to - from > 0.35 * c) cells.push([from, to]);
  }
  return cells;
}

function linesUsed(at, cells) {
  const used = new Set();
  let total = 0;
  for (let i = 0; i < at.length; i += 2) total += at[i + 1];
  for (let i = 0; i < at.length; i += 2) {
    if (at[i + 1] < total * 0.002) continue;
    let bestK = 0;
    let bestD = Infinity;
    cells.forEach(([s], k) => {
      const d = Math.abs(s - at[i]);
      if (d < bestD) [bestD, bestK] = [d, k];
    });
    used.add(bestK);
  }
  return used.size;
}

// A small sprite saved at its own size: few colours, hard edges, one pixel = one bead.
function nativeSprite({ width: W, height: H, data }) {
  if (Math.max(W, H) > 160 || W * H < 16) return null;
  const seen = new Set();
  let soft = 0;
  let edges = 0;
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    if (data[p + 3] > 8 && data[p + 3] < 247) soft++;
    if (data[p + 3] < 8) continue;
    seen.add((data[p] << 16) | (data[p + 1] << 8) | data[p + 2]);
    if (i % W && Math.abs(data[p] - data[p - 4]) + Math.abs(data[p + 1] - data[p - 3]) + Math.abs(data[p + 2] - data[p - 2]) > EDGE) edges++;
  }
  if (seen.size < 2 || seen.size > 64 || soft > W * H * 0.02 || edges < 4) return null;
  const span = (n) => Array.from({ length: n }, (_, i) => [i, i + 1]);
  return { cell: 1, xs: span(W), ys: span(H), noise: 0 };
}

// Pixel rows/columns well inside a cell, away from resampling and JPEG ringing at its border.
function inner([from, to]) {
  const pad = (to - from) * 0.22;
  let a = Math.ceil(from + pad - 0.5);
  let b = Math.floor(to - pad - 0.5);
  if (b < a) a = b = Math.floor((from + to) / 2);
  return [a, b];
}

function latticeNoise({ width: W, data }, { xs, ys }) {
  let rough = 0;
  let sum = 0;
  let n = 0;
  const mixed = new Uint8Array(xs.length * ys.length); // cells that hold more than one colour, such as lettering
  for (const cy of ys) {
    const [y0, y1] = inner(cy);
    for (const cx of xs) {
      const [x0, x1] = inner(cx);
      let spread = 0;
      for (let k = 0; k < 4; k++) {
        let lo = 255;
        let hi = 0;
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const p = (y * W + x) * 4;
            const v = k === 3 ? data[p + 3] : (data[p + k] * data[p + 3]) / 255;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
        spread = Math.max(spread, hi - lo);
      }
      if (spread > 64) {
        rough++;
        mixed[n] = 1;
      }
      sum += Math.min(spread, 64);
      n++;
    }
  }
  return { rough: rough / n, noise: sum / n / 255, mixed };
}

function readLattice({ width: W, data }, { xs, ys }) {
  const w = xs.length;
  const h = ys.length;
  const lin = new Float32Array(w * h * 4);
  const list = [[], [], [], []];
  const middle = (v) => {
    v.sort((a, b) => a - b);
    const m = v.length >> 1;
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  };
  ys.forEach((cy, j) => {
    const [y0, y1] = inner(cy);
    xs.forEach((cx, i) => {
      const [x0, x1] = inner(cx);
      for (const l of list) l.length = 0;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const p = (y * W + x) * 4;
          for (let k = 0; k < 4; k++) list[k].push(data[p + k]);
        }
      }
      const o = (j * w + i) * 4;
      const a = middle(list[3]) < 128 ? 0 : 1;
      for (let k = 0; k < 3; k++) lin[o + k] = LINEAR_LUT[Math.round(middle(list[k]))] * a;
      lin[o + 3] = a;
    });
  });
  return fillLab({ w, h, lin });
}

// --- Pixel art enlarged with smoothing ---------------------------------------------------------
// No hard edges are left, but the slope changes only at the centre of each old pixel, so the bends line up in a
// grid. Work out which small picture gives this one when enlarged the same way; if one does, that is the art.

const KERNELS = [
  (t) => (t < 1 ? 1 - t : 0), // bilinear
  (t) => (t < 1 ? (1.5 * t - 2.5) * t * t + 1 : t < 2 ? ((-0.5 * t + 2.5) * t - 4) * t + 2 : 0), // bicubic
  (t) => (t < 1e-6 ? 1 : t < 3 ? (3 * Math.sin(Math.PI * t) * Math.sin((Math.PI * t) / 3)) / (Math.PI * t) ** 2 : 0), // Lanczos
];

function findBlurredGrid({ width: W, height: H, data }) {
  if (Math.min(W, H) < 21) return null;
  const f = Math.ceil(Math.max(W, H) / 1200);
  const w = Math.floor(W / f);
  const h = Math.floor(H / f);
  const px = new Float32Array(w * h * 4); // premultiplied, 0..255
  for (let y = 0; y < h * f; y++) {
    for (let x = 0, p = y * W * 4; x < w * f; x++, p += 4) {
      const o = (Math.floor(y / f) * w + Math.floor(x / f)) * 4;
      const a = data[p + 3] / 255 / (f * f);
      for (let k = 0; k < 3; k++) px[o + k] += data[p + k] * a;
      px[o + 3] += 255 * a;
    }
  }
  const longest = Math.max(w, h);
  let found = null;
  for (const reach of [1, 2, 4]) {
    const bx = bends(px, w, h, 4, w * 4, reach);
    const by = bends(px, h, w, w * 4, 4, reach);
    const tried = [];
    let top = 0;
    for (let c = Math.max(2.6, reach * 2.2); c <= Math.min(w, h) / 7; c += (0.4 * c * c) / longest) {
      const fit = Math.min(rhythm(bx, c).fit, rhythm(by, c).fit);
      tried.push([c, fit]);
      top = Math.max(top, fit);
    }
    if (top < 0.25) continue;
    const c0 = tried.reduce((c, [t, fit]) => (fit >= top * 0.9 ? t : c), 0);
    const axes = [knots(bx, w, c0), knots(by, h, c0)];
    if (Math.min(axes[0].at.length, axes[1].at.length) < 7 || Math.max(axes[0].at.length, axes[1].at.length) > 256) continue;
    const whole = [wholeKnots(axes[0], w), wholeKnots(axes[1], h)];
    for (const [ax, ay] of whole.every(Boolean) ? [axes, whole] : [axes]) {
      for (const kernel of KERNELS) {
        const art = unenlarge(px, w, h, ax, ay, kernel, false);
        if (art.off > 0.08 || (found && art.off >= found.off)) continue;
        // A small photo or anti-aliased drawing passes too, but takes far more colours than pixel art.
        const { lab, lin } = artPlane(art);
        const { labels } = flatColours(lab, lin.filter((_, i) => i % 4 === 3), 0.03);
        if (new Set(labels).size <= 36) found = { off: art.off, ax, ay, kernel };
      }
    }
  }
  if (!found) return null;
  const { ax, ay, kernel } = found;
  const art = unenlarge(px, w, h, ax, ay, kernel, true);
  return { plane: artPlane(art), cell: ((ax.c + ay.c) / 2) * f, noise: Math.max(0.005, art.rms / 255) };
}

// Most enlarged pictures were not cropped afterwards. Then the old pixels fit in exactly, which beats measuring.
function wholeKnots({ c }, size) {
  const n = Math.round(size / c);
  if (Math.abs(size - n * c) > 0.4 * c) return null;
  return { c: size / n, at: Array.from({ length: n }, (_, i) => ((i + 0.5) * size) / n - 0.5) };
}

// Per column (or row), how much the brightness curve bends there.
function bends(px, n, m, along, across, reach) {
  const out = new Float64Array(n);
  const skip = Math.max(1, Math.floor(m / 350));
  for (let j = 0; j < m; j += skip) {
    for (let i = reach, p = j * across + reach * along; i < n - reach; i++, p += along) {
      let bend = 0;
      for (let k = 0; k < 4; k++) bend = Math.max(bend, Math.abs(px[p + k - reach * along] - 2 * px[p + k] + px[p + k + reach * along]));
      if (bend > 6) out[i] += bend;
    }
  }
  return out;
}

// Like comb(), for a full profile.
function rhythm(profile, c) {
  const k = (2 * Math.PI) / c;
  const [cos, sin] = [Math.cos(k), Math.sin(k)];
  let [a, b, re, im, sum] = [1, 0, 0, 0, 0];
  for (const v of profile) {
    re += v * a;
    im += v * b;
    sum += v;
    [a, b] = [a * cos - b * sin, a * sin + b * cos];
  }
  return { fit: sum ? Math.hypot(re, im) / sum : 0, phase: ((Math.atan2(im, re) / k) % c + c) % c };
}

// Exact spacing, and the centres of the old pixels along one axis.
function knots(profile, size, c0) {
  let c = c0;
  let top = 0;
  for (let k = -40; k <= 40; k++) {
    const t = c0 + (k / 80) * ((c0 * c0) / size);
    const { fit } = rhythm(profile, t);
    if (fit > top) [top, c] = [fit, t];
  }
  if (Math.abs(c - Math.round(c)) < (0.25 * c) / size) c = Math.round(c);
  const at = [];
  for (let x = rhythm(profile, c).phase - c; x < size + c; x += c) {
    if (Math.min(size, x + 0.5 + c / 2) - Math.max(0, x + 0.5 - c / 2) > 0.35 * c) at.push(x);
  }
  return { c, at };
}

// `careful` looks at a few pixels around each centre instead of one, which evens out JPEG noise.
function unenlarge(px, w, h, ax, ay, kernel, careful) {
  const gw = ax.at.length;
  const gh = ay.at.length;
  // Weights of the old pixels in one enlarged pixel: [index, weight, ...].
  const mix = ({ c, at }, x) => {
    const row = [];
    const k0 = Math.floor((x - at[0]) / c);
    let sum = 0;
    for (let k = k0 - 2; k <= k0 + 3; k++) {
      const v = kernel(Math.abs(x - at[0] - k * c) / c);
      if (v) row.push(clamp(k, 0, at.length - 1), v);
      sum += v;
    }
    return row.map((v, i) => (i % 2 ? v / sum : v));
  };
  const reach = careful ? Math.min(2, Math.floor(Math.min(ax.c, ay.c) * 0.16)) : 0;
  const side = 2 * reach + 1;
  const middle = ({ at }, size) => at.flatMap((x) => Array.from({ length: side }, (_, i) => clamp(Math.round(x) - reach + i, 0, size - 1)));
  const enlarge = (art, rx, ry) => {
    const tmp = new Float32Array(rx.length * gh * 4);
    for (let j = 0, o = 0; j < gh; j++) {
      for (const row of rx) {
        for (let q = 0; q < row.length; q += 2) for (let k = 0; k < 4; k++) tmp[o + k] += art[(j * gw + row[q]) * 4 + k] * row[q + 1];
        o += 4;
      }
    }
    const line = rx.length * 4;
    const out = new Float32Array(line * ry.length);
    ry.forEach((row, j) => {
      for (let q = 0; q < row.length; q += 2) for (let i = 0; i < line; i++) out[j * line + i] += tmp[row[q] * line + i] * row[q + 1];
    });
    return out;
  };

  const mx = middle(ax, w);
  const my = middle(ay, h);
  const rx = mx.map((x) => mix(ax, x));
  const ry = my.map((y) => mix(ay, y));
  const art = new Float32Array(gw * gh * 4);
  for (let pass = 0; pass < (careful ? 8 : 4); pass++) {
    const got = enlarge(art, rx, ry);
    for (let y = 0, i = 0; y < my.length; y++) {
      for (let x = 0; x < mx.length; x++) {
        const o = (Math.floor(y / side) * gw + Math.floor(x / side)) * 4;
        const p = (my[y] * w + mx[x]) * 4;
        // Bicubic overshoots at strong edges, and the picture had that clipped off.
        for (let k = 0; k < 4; k++, i++) art[o + k] += (px[p + k] - clamp(got[i], 0, 255)) / (side * side);
      }
    }
  }

  // How far is the enlarged art from the real picture, compared with how much the picture varies?
  const spots = (n) => {
    const step = Math.max(1, Math.floor(n / 220)) | 1;
    return Array.from({ length: Math.ceil(n / step) }, (_, i) => i * step);
  };
  const [sx, sy] = [spots(w), spots(h)];
  const again = enlarge(art, sx.map((x) => mix(ax, x)), sy.map((y) => mix(ay, y)));
  const mean = [0, 0, 0, 0];
  let error = 0;
  let power = 0;
  sy.forEach((y, j) => sx.forEach((x, i) => {
    for (let k = 0; k < 4; k++) {
      const v = px[(y * w + x) * 4 + k];
      error += (clamp(again[(j * sx.length + i) * 4 + k], 0, 255) - v) ** 2;
      power += v * v;
      mean[k] += v;
    }
  }));
  const n = sx.length * sy.length;
  const spread = power / n - mean.reduce((s, v) => s + (v / n) ** 2, 0);
  return { w: gw, h: gh, art, off: spread > 1 ? Math.sqrt(error / n / spread) : Infinity, rms: Math.sqrt(error / n / 3) };
}

function artPlane({ w, h, art }) {
  const lin = new Float32Array(w * h * 4);
  for (let p = 0; p < lin.length; p += 4) {
    const a = art[p + 3];
    if (a < 128) continue;
    for (let k = 0; k < 3; k++) lin[p + k] = LINEAR_LUT[clamp(Math.round((art[p + k] * 255) / a), 0, 255)];
    lin[p + 3] = 1;
  }
  return fillLab({ w, h, lin });
}

// ---------------------------------------------------------------------------------------------
// Background and crop
// ---------------------------------------------------------------------------------------------

const labDist = (lab, q, c) => Math.hypot(lab[q] - c[0], lab[q + 1] - c[1], lab[q + 2] - c[2]);

// Opaque pixels on the picture border or next to transparency.
function rimPixels({ w, h, lin }) {
  const rim = [];
  const solid = (i) => lin[i * 4 + 3] >= 0.5;
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!solid(i)) continue;
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (edge || !solid(i - 1) || !solid(i + 1) || !solid(i - w) || !solid(i + w)) rim.push(i);
    }
  }
  return rim;
}

function findBackground(plane, hasTransparency, noise) {
  const { lab, w, h } = plane;
  const rim = rimPixels(plane);
  const none = { color: null, seeds: [], flat: false, tolerance: 0.04 };
  if (!rim.length) return none;

  const bins = new Map();
  for (const i of rim) {
    const q = i * 3;
    const key = Math.round(lab[q] * 40) * 1e4 + Math.round(lab[q + 1] * 40) * 100 + Math.round(lab[q + 2] * 40);
    const b = bins.get(key) || [0, 0, 0, 0];
    b[0] += lab[q];
    b[1] += lab[q + 1];
    b[2] += lab[q + 2];
    b[3]++;
    bins.set(key, b);
  }
  const main = (skip) => {
    let top = null;
    for (const b of bins.values()) {
      if (skip && labDist([b[0] / b[3], b[1] / b[3], b[2] / b[3]], 0, skip.c) < 0.05) continue;
      if (!top || b[3] > top[3]) top = b;
    }
    if (!top) return null;
    let c = [top[0] / top[3], top[1] / top[3], top[2] / top[3]];
    let count = 0;
    let dev = 0;
    for (let pass = 0; pass < 2; pass++) {
      const s = [0, 0, 0];
      count = 0;
      dev = 0;
      for (const i of rim) {
        const d = labDist(lab, i * 3, c);
        if (d > 0.045) continue;
        s[0] += lab[i * 3];
        s[1] += lab[i * 3 + 1];
        s[2] += lab[i * 3 + 2];
        dev += d;
        count++;
      }
      if (!count) return null;
      c = [s[0] / count, s[1] / count, s[2] / count];
    }
    return { c, share: count / rim.length, dev: dev / count };
  };

  const first = main();
  if (!first) return none;
  const seeds = [first.c];
  let share = first.share;
  // The fake "transparent" checkerboard that picture searches are full of: two light greys, evenly mixed.
  const second = first.share < 0.75 ? main(first) : null;
  const pale = (c) => c[0] > 0.75 && Math.hypot(c[1], c[2]) < 0.02;
  if (second && pale(first.c) && pale(second.c) && second.share > 0.25 && first.share + second.share > 0.85) {
    seeds.push(second.c);
    share += second.share;
  }

  const corners = [0, w - 1, (h - 1) * w, h * w - 1].filter((i) => seeds.some((c) => labDist(lab, i * 3, c) < 0.045)).length;
  const flat = !hasTransparency && (share >= 0.6 || (share >= 0.42 && corners >= 3)) && first.dev < 0.02;
  const rgb = oklabToLinear(...first.c).map((v) => Math.round(255 * (v <= 0.0031308 ? 12.92 * Math.max(0, v) : 1.055 * Math.min(1, v) ** (1 / 2.4) - 0.055)));
  return {
    color: flat ? { r: rgb[0], g: rgb[1], b: rgb[2] } : null,
    seeds,
    flat,
    tolerance: clamp((noise > 0.004 ? 0.016 : 0.012) + 4 * first.dev, 0, 0.06),
  };
}

// Drop shadows and glows fade out over many pixels. As solid beads they would be a muddy ring, so clear them,
// but keep translucent parts that sit inside the subject (a car window).
function dropGlow({ w, h, lin }) {
  const n = w * h;
  const alpha = (i) => lin[i * 4 + 3];
  let solid = 0;
  let visible = 0;
  for (let i = 0; i < n; i++) {
    if (alpha(i) > 0.97) solid++;
    if (alpha(i) > 0.03) visible++;
  }
  if (solid < visible * 0.25) return; // the whole picture is see-through: keep it
  const soft = new Uint8Array(n);
  const glow = [];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (alpha(i) > 0.96) continue;
      soft[i] = 1;
      for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2) && soft[i]; yy++) {
        for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) if (alpha(yy * w + xx) > 0.97) soft[i] = 0;
      }
    }
  }
  const stack = [];
  const visit = (i) => {
    if (!soft[i]) return;
    soft[i] = 0;
    stack.push(i);
  };
  for (let i = 0; i < n; i++) if (alpha(i) <= 0.03 || i < w || i >= n - w || i % w === 0 || i % w === w - 1) visit(i);
  while (stack.length) {
    const i = stack.pop();
    if (alpha(i) > 0.1) glow.push(i);
    lin.fill(0, i * 4, i * 4 + 4);
    if (i % w) visit(i - 1);
    if (i % w < w - 1) visit(i + 1);
    if (i >= w) visit(i - w);
    if (i < n - w) visit(i + w);
  }
  // The last pixels of glow, right against the subject.
  for (const i of glow) {
    const x = i % w;
    const y = (i - x) / w;
    for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy++) {
      for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx++) {
        const j = yy * w + xx;
        if (alpha(j) <= 0.97) lin.fill(0, j * 4, j * 4 + 4);
      }
    }
  }
}

function floodBackground(plane, seeds, tolerance, shadows) {
  const { w, h, lab } = plane;
  const mask = new Uint8Array(w * h);
  const stack = [];
  // A soft shadow on a pale background fades in without any edge and keeps the background's hue.
  const s = seeds[0];
  const shadowStep = shadows && seeds.length === 1 && s[0] > 0.85 && Math.hypot(s[1], s[2]) < 0.04 ? 0.013 : 0;
  const isShadow = (from, q) =>
    lab[q] < s[0] && lab[q] > s[0] - 0.4 && Math.hypot(lab[q + 1] - s[1], lab[q + 2] - s[2]) < 0.02 && Math.abs(lab[q] - lab[from]) < shadowStep;
  const visit = (i, from) => {
    if (mask[i]) return;
    if (plane.lin[i * 4 + 3] >= 0.5 && !seeds.some((c) => labDist(lab, i * 3, c) <= tolerance)) {
      if (!shadowStep || from === undefined || !isShadow(from * 3, i * 3)) return;
    }
    mask[i] = 1;
    stack.push(i);
  };
  for (const i of rimPixels(plane)) visit(i);
  for (let i = 0; i < w * h; i++) if (plane.lin[i * 4 + 3] < 0.5) visit(i);
  let removed = 0;
  while (stack.length) {
    const i = stack.pop();
    removed++;
    const x = i % w;
    if (x > 0) visit(i - 1, i);
    if (x < w - 1) visit(i + 1, i);
    if (i >= w) visit(i - w, i);
    if (i < w * (h - 1)) visit(i + w, i);
  }
  if (seeds.length > 1) removed += clearCheckerHoles(plane, seeds, tolerance, mask);
  return { mask, removed };
}

// Gaps inside the subject still show the checkerboard; a patch with plenty of both its colours is one.
function clearCheckerHoles({ w, h, lab }, seeds, tolerance, mask) {
  const n = w * h;
  const kind = (i) => seeds.findIndex((c) => labDist(lab, i * 3, c) <= tolerance);
  const seen = Uint8Array.from(mask);
  let removed = 0;
  for (let s = 0; s < n; s++) {
    if (seen[s] || kind(s) < 0) continue;
    const patch = [s];
    const count = [0, 0];
    seen[s] = 1;
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      count[kind(i)]++;
      for (const j of [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= n || seen[j] || kind(j) < 0) continue;
        seen[j] = 1;
        patch.push(j);
      }
    }
    if (Math.min(...count) < patch.length * 0.12) continue;
    for (const i of patch) mask[i] = 1;
    removed += patch.length;
  }
  return removed;
}

// backgroundTolerance 30 is the automatic strength; 0 = exact colour only, 100 = very greedy.
export const DEFAULT_TOLERANCE = 30;

function cutOut(src, options) {
  const key = `${options.mode} ${options.tolerance} ${options.trim}`;
  if (src.lastCut?.key !== key) src.lastCut = { key, cut: makeCut(src, options) };
  return src.lastCut.cut;
}

function makeCut(src, { mode, tolerance, trim }) {
  const { plane } = src;
  const { w, h } = plane;
  const bg = src.autoBackground;
  let lin = plane.lin;
  let lab = plane.lab;
  let backgroundRemoved = false;
  // Around a cut-out subject the background is already gone; flooding on from there would eat its outline.
  const cutAlready = src.hasTransparency && filledBorder(plane) < 0.5;
  if (bg.seeds.length && !cutAlready && (mode === 'remove' || (mode !== 'keep' && bg.flat))) {
    const t = clamp(num(tolerance, DEFAULT_TOLERANCE), 0, 100) / DEFAULT_TOLERANCE;
    let { mask, removed } = floodBackground(plane, bg.seeds, bg.tolerance * t ** 1.2 + 0.002, !src.grid);
    if (!src.grid && bg.seeds.length === 1) ({ mask, removed } = followFade(plane, bg.seeds[0], mask, removed, mode));
    if (!src.grid) removed += dropRinging(plane, bg.seeds, mask);
    let clear = 0;
    for (let i = 0; i < w * h; i++) if (plane.lin[i * 4 + 3] < 0.5) clear++;
    const gone = (removed - clear) / Math.max(1, w * h - clear);
    // Nothing left means the "background" was the picture; hardly anything gone means it was a thin frame.
    const sane = removed < w * h * 0.998 && (mode === 'remove' ? removed > clear : gone > 0.03 && !isDesign(mask, w, h));
    if (sane) {
      backgroundRemoved = true;
      lin = Float32Array.from(plane.lin);
      lab = Float32Array.from(plane.lab);
      for (let i = 0; i < w * h; i++) if (mask[i]) lin.fill(0, i * 4, i * 4 + 4);
      if (src.grid && src.noise > 0.004) {
        // JPEG ripples tint the cells of background next to the subject, too strongly for the flood.
        const near = (k) => !mask[k] && lin[k * 4 + 3] >= 0.5 && labDist(lab, k * 3, bg.seeds[0]) < 0.085;
        for (const patch of patches(w, h, near, true)) {
          const outside = patch.some((k) => (k % w && mask[k - 1]) || (k % w < w - 1 && mask[k + 1]) || mask[k - w] || mask[k + w]);
          if (outside && patch.length < 3) for (const k of patch) lin.fill(0, k * 4, k * 4 + 4);
        }
      }
      if (!src.grid) {
        clearCrumbs(lin, w, h, w * h * 0.00008);
        unblendRim({ w, h, lin, lab }, mask, bg.seeds);
      }
    }
  }

  if (src.mixed && (backgroundRemoved || src.hasTransparency)) {
    if (lin === plane.lin) lin = Float32Array.from(lin);
    dropLettering(lin, w, h, src.mixed);
  }

  let x0 = 0;
  let y0 = 0;
  let x1 = w - 1;
  let y1 = h - 1;
  if (trim && (backgroundRemoved || src.hasTransparency)) {
    let l = w;
    let t = h;
    let r = -1;
    let b = -1;
    for (let y = 0, i = 3; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (lin[i] < 0.4) continue;
        if (x < l) l = x;
        if (x > r) r = x;
        if (y < t) t = y;
        b = y;
      }
    }
    if (r >= 0) [x0, y0, x1, y1] = [l, t, r, b];
  }
  return { plane: { w, h, lin, lab }, crop: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }, backgroundRemoved, backdrop: backgroundRemoved ? bg.seeds : [] };
}

// JPEG leaves ripples of nearly-background colour along the subject's edge, too strong for the flood. They are thin,
// which a pale part of the subject itself is not.
function dropRinging({ w, h, lin, lab }, seeds, mask) {
  let clean = 0;
  let noisy = 0;
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || lin[i * 4 + 3] < 0.5) continue;
    if (seeds.some((c) => labDist(lab, i * 3, c) < 0.003)) clean++;
    else noisy++;
  }
  if (noisy < 0.01 * clean) return 0;
  const pale = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) pale[i] = !mask[i] && lin[i * 4 + 3] >= 0.5 && seeds.some((c) => labDist(lab, i * 3, c) < 0.085) ? 1 : 0;
  const r = Math.ceil((Math.max(w, h) / 50) * 0.6);
  const thick = (i) => {
    const x = i % w;
    const y = (i - x) / w;
    if (x < r || y < r || x + r >= w || y + r >= h) return false;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) if (!pale[i + dy * w + dx]) return false;
    return true;
  };
  let removed = 0;
  for (const patch of patches(w, h, (i) => pale[i])) {
    if (!patch.some((i) => (i % w && mask[i - 1]) || (i % w < w - 1 && mask[i + 1]) || mask[i - w] || mask[i + w]) || patch.some(thick)) continue;
    for (const i of patch) mask[i] = 1;
    removed += patch.length;
  }
  return removed;
}

// Every connected patch of pixels for which `on(i)` holds, as a list of indexes.
function patches(w, h, on, diagonal = false) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const found = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || !on(s)) continue;
    const patch = [s];
    seen[s] = 1;
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      const x = i % w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * w + dx;
          if ((dx && dy && !diagonal) || x + dx < 0 || x + dx >= w || j < 0 || j >= n || seen[j] || !on(j)) continue;
          seen[j] = 1;
          patch.push(j);
        }
      }
    }
    found.push(patch);
  }
  return found;
}

// JPEG dirt floating in the removed background would otherwise stop the crop from closing in on the subject.
function clearCrumbs(lin, w, h, least) {
  for (const patch of patches(w, h, (i) => lin[i * 4 + 3] >= 0.4)) {
    if (patch.length < least) for (const i of patch) lin.fill(0, i * 4, i * 4 + 4);
  }
}

// A caption or signature next to pixel art doesn't follow its grid: loose cells that hold bits of several colours.
function dropLettering(lin, w, h, mixed) {
  const parts = patches(w, h, (i) => lin[i * 4 + 3] >= 0.5, true).sort((a, b) => b.length - a.length);
  for (const part of parts.slice(1)) {
    if (part.length > 12 || part.length > parts[0].length * 0.1) continue;
    if (part.filter((i) => mixed[i]).length >= part.length / 2) for (const i of part) lin.fill(0, i * 4, i * 4 + 4);
  }
}

// Share of the picture's outermost pixels that are not see-through.
function filledBorder({ w, h, lin }) {
  let filled = 0;
  let all = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x += y === 0 || y === h - 1 ? 1 : Math.max(1, w - 1)) {
      all++;
      if (lin[(y * w + x) * 4 + 3] >= 0.5) filled++;
    }
  }
  return filled / all;
}

// Flags and other designs that fill the picture: the "background" is several tidy blocks, or never reaches a corner.
function isDesign(mask, w, h) {
  const blocks = patches(w, h, (i) => mask[i]).filter((p) => p.length > w * h * 0.01);
  if (blocks.length < 2) return false;
  if (![0, w - 1, (h - 1) * w, h * w - 1].some((i) => mask[i])) return true;
  let area = 0;
  let tidy = 0;
  for (const block of blocks) {
    let [l, t, r, b] = [w, h, 0, 0];
    for (const i of block) {
      const x = i % w;
      const y = (i - x) / w;
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      if (y > b) b = y;
    }
    area += block.length;
    const onEdge = l === 0 || t === 0 || r === w - 1 || b === h - 1;
    if (onEdge && block.length > 0.93 * (r - l + 1) * (b - t + 1)) tidy += block.length;
  }
  return tidy > 0.9 * area;
}

// A studio backdrop fades slowly. If the flood stopped where nothing but the fade goes on, follow it, and if that
// doesn't reach a real edge either, leave the background whole: half a backdrop is worse than all of it.
function followFade(plane, seed, mask, removed, mode) {
  const { w, h, lin, lab } = plane;
  const D = 3;
  const gap = (i, j) => Math.hypot(lab[i * 3] - lab[j * 3], lab[i * 3 + 1] - lab[j * 3 + 1], lab[i * 3 + 2] - lab[j * 3 + 2]);
  const smooth = (i) => {
    const x = i % w;
    const y = (i - x) / w;
    let most = 0;
    for (const [dx, dy] of [[-D, 0], [D, 0], [0, -D], [0, D]]) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
      const j = i + dy * w + dx;
      if (lin[j * 4 + 3] < 0.5) return false;
      most = Math.max(most, gap(i, j));
    }
    return most < 0.02;
  };
  const steps = (i) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < w * h);
  // How much of the cut runs through smooth colour instead of along the subject?
  const stranded = (m) => {
    let cut = 0;
    let fading = 0;
    for (let i = 0; i < w * h; i++) {
      if (m[i] || lin[i * 4 + 3] < 0.5 || !steps(i).some((j) => m[j])) continue;
      cut++;
      if (smooth(i)) fading++;
    }
    return cut ? fading / cut : 0;
  };
  if (stranded(mask) < 0.25) return { mask, removed };
  const wider = Uint8Array.from(mask);
  const todo = [];
  let more = removed;
  for (let i = 0; i < w * h; i++) if (mask[i]) todo.push(i);
  while (todo.length) {
    for (const j of steps(todo.pop())) {
      if (wider[j] || labDist(lab, j * 3, seed) > 0.2 || !smooth(j)) continue;
      wider[j] = 1;
      more++;
      todo.push(j);
    }
  }
  // The last few pixels before the subject's edge are not smooth, but still background.
  for (let ring = 0; ring < D; ring++) {
    const add = [];
    for (let i = 0; i < w * h; i++) {
      if (wider[i] || lin[i * 4 + 3] < 0.5) continue;
      if (steps(i).some((j) => wider[j] && !mask[j] && gap(i, j) < 0.015)) add.push(i);
    }
    for (const i of add) wider[i] = 1;
    more += add.length;
  }
  if (stranded(wider) < 0.1) return { mask: wider, removed: more };
  return mode === 'remove' ? { mask, removed } : { mask: new Uint8Array(w * h), removed: 0 };
}

// Anti-aliased pixels along the cut are part background. Work out how much, and give them the subject's
// own colour with partial alpha, so no pale or dark fringe is left.
function unblendRim({ w, h, lin, lab }, mask, seeds) {
  const R = 3;
  const edits = [];
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (mask[i]) continue;
      let near = false;
      for (let dy = -2; dy <= 2 && !near; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < w && yy < h && mask[yy * w + xx]) {
            near = true;
            break;
          }
        }
      }
      if (!near) continue;
      const bg = seeds.length > 1 && labDist(lab, i * 3, seeds[1]) < labDist(lab, i * 3, seeds[0]) ? seeds[1] : seeds[0];
      const own = labDist(lab, i * 3, bg);
      let far = own;
      let from = -1;
      for (let yy = Math.max(0, y - R); yy <= Math.min(h - 1, y + R); yy++) {
        for (let xx = Math.max(0, x - R); xx <= Math.min(w - 1, x + R); xx++) {
          const j = yy * w + xx;
          if (mask[j]) continue;
          const d = labDist(lab, j * 3, bg);
          if (d > far) [far, from] = [d, j];
        }
      }
      if (from < 0 || far < 0.08) continue;
      let t = 0;
      for (let k = 0; k < 3; k++) t += (lab[i * 3 + k] - bg[k]) * (lab[from * 3 + k] - bg[k]);
      t /= far * far;
      if (t > 0.95) continue;
      const off = Math.hypot(...[0, 1, 2].map((k) => lab[i * 3 + k] - bg[k] - t * (lab[from * 3 + k] - bg[k])));
      if (off < 0.06) edits.push(i, from, clamp(t, 0, 1));
    }
  }
  const edge = new Map();
  for (let e = 0; e < edits.length; e += 3) edge.set(edits[e], [lin.slice(edits[e + 1] * 4, edits[e + 1] * 4 + 4), lab.slice(edits[e + 1] * 3, edits[e + 1] * 3 + 3), edits[e + 2]]);
  for (const [i, [c, l, a]] of edge) {
    for (let k = 0; k < 4; k++) lin[i * 4 + k] = c[k] * a;
    lab.set(l, i * 3);
  }
}

// ---------------------------------------------------------------------------------------------
// What kind of picture is it, and how big should it be
// ---------------------------------------------------------------------------------------------

function classify(plane, bg) {
  const { w, h, lin, lab } = plane;
  const bins = new Map();
  const D = Math.max(1, Math.round(Math.min(Math.max(w, h) / 150, Math.min(w, h) / 20)));
  const labGap = (p, q) => Math.hypot(lab[p] - lab[q], lab[p + 1] - lab[q + 1], lab[p + 2] - lab[q + 2]);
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
      if (x + D < w && y + D < h && labGap(q, q + D * 3) < 0.006 && labGap(q, q + D * w * 3) < 0.006) flat++;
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

function suggestSize(src, cut) {
  const { w, h } = cut.crop;
  if (src.grid && Math.max(w, h) <= 200) return { width: w, height: h };
  const side = src.kind === 'photo' ? 100 : 50;
  return fitSize(w, h, Math.min(side, w), Math.min(side, h)); // never invent beads for a tiny picture
}

function fitSize(w, h, maxW, maxH) {
  let s = Math.min(maxW / w, maxH / h);
  s = Math.min(s, MAX_BEADS / Math.max(w, h));
  return {
    width: clamp(Math.round(w * s), 1, MAX_BEADS),
    height: clamp(Math.round(h * s), 1, MAX_BEADS),
  };
}

function targetSize(src, cut, options) {
  const width = num(options.width, 0);
  const height = num(options.height, 0);
  if (!(width > 0) && !(height > 0)) return suggestSize(src, cut);
  return fitSize(
    cut.crop.w,
    cut.crop.h,
    width > 0 ? Math.max(1, Math.round(width)) : Infinity,
    height > 0 ? Math.max(1, Math.round(height)) : Infinity,
  );
}

// ---------------------------------------------------------------------------------------------
// Sampling: every sampler returns { lab: OKLab per bead, solid: Uint8 per bead, coverage, flat: 1 where the bead's
// colour is an even tone in the picture rather than a step of a gradient, noise }
// ---------------------------------------------------------------------------------------------

function sampleNative({ plane, crop }, noise) {
  const n = crop.w * crop.h;
  const lab = new Float32Array(n * 3);
  const solid = new Uint8Array(n);
  for (let y = 0, o = 0; y < crop.h; y++) {
    for (let x = 0; x < crop.w; x++, o++) {
      const i = (y + crop.y) * plane.w + x + crop.x;
      solid[o] = plane.lin[i * 4 + 3] >= 0.5 ? 1 : 0;
      for (let k = 0; k < 3; k++) lab[o * 3 + k] = plane.lab[i * 3 + k];
    }
  }
  if (noise > 0.004) {
    // JPEG noise: cells that were one colour come out slightly different, so group them again.
    const { labels, centers } = flatColours(lab, solid, clamp(noise * 1.5, 0.03, 0.06));
    for (let i = 0; i < n; i++) if (labels[i] >= 0) lab.set(centers[labels[i]], i * 3);
  }
  return { lab, solid, flat: solid, noise };
}

// Per output pixel, the source pixels it covers and by how much (area averaging; linear when enlarging).
function axisWeights(from, size, out, limit, soft) {
  const scale = size / out;
  const list = [];
  for (let o = 0; o < out; o++) {
    const idx = [];
    const wt = [];
    if (soft && scale < 1) {
      const c = from + (o + 0.5) * scale - 0.5;
      const a = Math.floor(c);
      idx.push(clamp(a, 0, limit - 1), clamp(a + 1, 0, limit - 1));
      wt.push(1 - (c - a), c - a);
    } else {
      const s = from + o * scale;
      const e = s + scale;
      for (let i = Math.floor(s); i < Math.min(limit, Math.ceil(e - 1e-9)); i++) {
        const cover = Math.min(e, i + 1) - Math.max(s, i);
        if (cover > 1e-9) {
          idx.push(i);
          wt.push(cover / scale);
        }
      }
    }
    list.push([idx, wt]);
  }
  return list;
}

function resample({ plane, crop }, W, H, soft) {
  const ax = axisWeights(crop.x, crop.w, W, plane.w, soft);
  const ay = axisWeights(crop.y, crop.h, H, plane.h, soft);
  const tmp = new Float32Array(W * crop.h * 4);
  for (let y = 0; y < crop.h; y++) {
    const row = (y + crop.y) * plane.w;
    for (let x = 0; x < W; x++) {
      const [idx, wt] = ax[x];
      const o = (y * W + x) * 4;
      for (let k = 0; k < idx.length; k++) {
        const p = (row + idx[k]) * 4;
        const f = wt[k];
        tmp[o] += plane.lin[p] * f;
        tmp[o + 1] += plane.lin[p + 1] * f;
        tmp[o + 2] += plane.lin[p + 2] * f;
        tmp[o + 3] += plane.lin[p + 3] * f;
      }
    }
  }
  const lin = new Float32Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const [idx, wt] = ay[y];
    for (let k = 0; k < idx.length; k++) {
      let p = clamp(idx[k] - crop.y, 0, crop.h - 1) * W * 4;
      const f = wt[k];
      for (let o = y * W * 4, e = o + W * 4; o < e; o++, p++) lin[o] += tmp[p] * f;
    }
  }
  return fillLab({ w: W, h: H, lin });
}

function sampleSmooth(cut, W, H) {
  const { lin, lab } = resample(cut, W, H, true);
  const n = W * H;
  const solid = new Uint8Array(n);
  const coverage = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    coverage[i] = lin[i * 4 + 3];
    solid[i] = coverage[i] >= 0.5 ? 1 : 0;
  }
  return { lab: sharpen(lab, solid, W, H, 0.45), solid, coverage };
}

// Averaging many pixels into one bead softens everything; put a little local contrast back.
function sharpen(lab, solid, W, H, amount) {
  const out = Float32Array.from(lab);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      if (!solid[i]) continue;
      for (let k = 0; k < 3; k++) {
        let s = 0;
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= W || yy >= H || !solid[yy * W + xx]) continue;
            const f = (dx ? 1 : 2) * (dy ? 1 : 2);
            s += lab[(yy * W + xx) * 3 + k] * f;
            n += f;
          }
        }
        const d = lab[i * 3 + k] - s / n;
        out[i * 3 + k] = lab[i * 3 + k] + clamp(d * amount * (16 / 12), -0.08, 0.08);
      }
    }
  }
  return out;
}

// --- Crisp sampling --------------------------------------------------------------------------
// Works on a mid-size copy with S x S pixels per bead: undo anti-aliasing, reduce to flat colours, then let
// each bead take the colour that covers most of it. Thin lines would lose that vote and break up, so they are
// found separately and judged against their own width, which draws them about one bead wide and unbroken.

function sampleCrisp(cut, W, H, kind) {
  const perBead = Math.min(cut.crop.w / W, cut.crop.h / H);
  let S = clamp(Math.round(perBead), 5, 9);
  S = Math.max(3, Math.min(S, Math.floor(Math.sqrt(9e5 / (W * H)))));
  const w = W * S;
  const h = H * S;
  const work = resample(cut, w, h, false);
  const { lab } = work;
  const n = w * h;
  const alpha = new Float32Array(n);
  for (let i = 0; i < n; i++) alpha[i] = work.lin[i * 4 + 3];
  unblend(lab, alpha, w, h);
  const { labels, centers, flat } = flatColours(lab, alpha, kind === 'photo' ? 0.045 : 0.06, { w, least: 3 * S * S });
  dropBlends(labels, centers, w, h, cut.backdrop);
  dropSpecks(labels, w, h, 0.1 * S * S);
  dropFringe(labels, centers, w, h);

  const ink = thinParts(labels, centers, w, h, S);
  const cells = W * H;
  const K = centers.length;
  const outLabel = new Int16Array(cells).fill(EMPTY);
  const plain = new Int16Array(cells).fill(EMPTY); // what the bead would be without the thin line
  const inked = new Int16Array(cells).fill(EMPTY); // and what the line would make it
  const votes = new Float32Array(K);
  const inkVotes = new Float32Array(K);
  const coverage = new Float32Array(cells);
  const winner = (v) => {
    let best = EMPTY;
    let top = 0;
    for (let l = 0; l < K; l++) if (v[l] > top) [top, best] = [v[l], l];
    return best;
  };
  for (let cy = 0, c = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++, c++) {
      votes.fill(0);
      inkVotes.fill(0);
      let filled = 0;
      for (let y = cy * S; y < (cy + 1) * S; y++) {
        for (let x = cx * S, i = y * w + x; x < (cx + 1) * S; x++, i++) {
          const l = labels[i];
          if (l < 0) continue;
          filled++;
          if (ink.mask[i]) inkVotes[l]++;
          votes[l] += ink.mask[i] ? 0.25 : 1; // a line that lost its claim leaves the bead to what's around it
        }
      }
      coverage[c] = filled / (S * S);
      if (coverage[c] >= 0.5) plain[c] = winner(votes);
      inked[c] = winner(inkVotes);
      outLabel[c] = ink.score[c] >= LINE_CLAIM ? inked[c] : plain[c];
    }
  }
  settleStraddles(outLabel, plain, inked, ink, W, H, S);
  slimLines(outLabel, plain, ink.score, centers, W, H);
  const kept = keepSmallFeatures(outLabel, labels, centers, ink.score, w, h, W, H, S);
  dropStrays(outLabel, labels, centers, kept, w, W, H, S);

  const outLab = new Float32Array(cells * 3);
  const solid = new Uint8Array(cells);
  const isFlat = new Uint8Array(cells);
  for (let c = 0; c < cells; c++) {
    if (outLabel[c] < 0) continue;
    solid[c] = 1;
    isFlat[c] = flat[outLabel[c]];
    outLab.set(centers[outLabel[c]], c * 3);
  }
  return { lab: outLab, solid, coverage, flat: isFlat };
}

// An anti-aliased pixel sits between the colours on either side of it: snap it to the nearer one.
function unblend(lab, alpha, w, h) {
  const pairs = [1, w, w + 1, w - 1];
  let cur = lab;
  for (let pass = 0; pass < 3; pass++) {
    const prev = Float32Array.from(cur);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1, i = y * w + 1; x < w - 1; x++, i++) {
        if (alpha[i] < 0.5) continue;
        const q = i * 3;
        let top = 0.05 * 0.05;
        let pick = -1;
        for (const d of pairs) {
          const a = i - d;
          const b = i + d;
          if (alpha[a] < 0.5 || alpha[b] < 0.5) continue;
          const u = a * 3;
          const v = b * 3;
          const e0 = prev[v] - prev[u];
          const e1 = prev[v + 1] - prev[u + 1];
          const e2 = prev[v + 2] - prev[u + 2];
          const len = e0 * e0 + e1 * e1 + e2 * e2;
          if (len <= top) continue;
          const p0 = prev[q] - prev[u];
          const p1 = prev[q + 1] - prev[u + 1];
          const p2 = prev[q + 2] - prev[u + 2];
          const t = (p0 * e0 + p1 * e1 + p2 * e2) / len;
          if (t < 0.02 || t > 0.98) continue;
          const r0 = p0 - t * e0;
          const r1 = p1 - t * e1;
          const r2 = p2 - t * e2;
          if (r0 * r0 + r1 * r1 + r2 * r2 > 0.03 * len + 0.0004) continue;
          top = len;
          pick = t < 0.5 ? u : v;
        }
        if (pick >= 0) for (let k = 0; k < 3; k++) cur[q + k] = prev[pick + k];
      }
    }
  }
}

// A line running along the seam between two rows (or columns) of beads claims both; the lesser side gives way.
function settleStraddles(out, plain, inked, { score, mask }, W, H, S) {
  const w = W * S;
  const drop = new Set();
  const settle = (a, b) => {
    const lose = score[a] < score[b] ? a : b;
    const win = lose === a ? b : a;
    if (score[win] < LINE_CLAIM) {
      if (score[a] + score[b] > 0.6 && inked[win] >= 0) out[win] = inked[win]; // neither had enough on its own
    } else if (score[lose] < 0.8 && score[lose] >= LINE_CLAIM) drop.add(lose);
  };
  for (let y = 0, c = 0; y < H; y++) {
    for (let x = 0; x < W; x++, c++) {
      // Covered along the seam but not at the far sides: the line runs along it rather than across.
      let right = 0;
      let below = 0;
      let across = 0;
      let down = 0;
      for (let k = 0; k < S; k++) {
        const r = (y * S + k) * w + (x + 1) * S;
        const b = (y + 1) * S * w + x * S + k;
        if (x + 1 < W) {
          if (mask[r - 1] && mask[r]) right++;
          across += mask[r - S] + mask[r + S - 1];
        }
        if (y + 1 < H) {
          if (mask[b - w] && mask[b]) below++;
          down += mask[b - S * w] + mask[b + (S - 1) * w];
        }
      }
      if (right >= 0.7 * S && across < 0.5 * S) settle(c, c + 1);
      if (below >= 0.7 * S && down < 0.5 * S) settle(c, c + W);
    }
  }
  for (const c of drop) out[c] = plain[c];
}

// Where a line still doubles up, give back the weaker claims as long as it stays joined up without them.
function slimLines(out, plain, score, centers, W, H) {
  const RING = [[0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1]];
  const weak = [];
  for (let c = 0; c < W * H; c++) if (score[c] >= LINE_CLAIM && score[c] < 0.8 && plain[c] !== out[c]) weak.push(c);
  weak.sort((a, b) => score[a] - score[b] || a - b);
  // Number of separate runs of "on" cells around the ring; corners join their neighbours when diagonal steps count.
  const runs = (on, diagonal) => {
    let n = 0;
    if (diagonal) {
      for (let k = 0; k < 8; k++) if (on[k] && !on[(k + 1) % 8] && !(k % 2 === 0 && on[(k + 2) % 8])) n++;
      return n || (on.some(Boolean) ? 1 : 0);
    }
    for (let k = 0; k < 8; k += 2) if (on[k] && !(on[(k + 1) % 8] && on[(k + 2) % 8])) n++;
    return n || (on[0] ? 1 : 0);
  };
  const same = (a, b) => out[a] >= 0 && out[b] >= 0 && labDist(centers[out[a]], 0, centers[out[b]]) < 0.1;
  const small = smallPatches(W, H, same, 14); // eyes and noses are shapes, not lines
  for (const c of weak) {
    if (small[c]) continue;
    const x = c % W;
    const y = (c - x) / W;
    const line = [];
    const full = [];
    for (const [dx, dy] of RING) {
      const inside = x + dx >= 0 && y + dy >= 0 && x + dx < W && y + dy < H;
      const l = inside ? out[c + dy * W + dx] : EMPTY;
      full.push(l >= 0);
      line.push(l >= 0 && labDist(centers[l], 0, centers[out[c]]) < 0.1);
    }
    if (line.filter(Boolean).length < 2 || runs(line, true) !== 1) continue;
    if (plain[c] < 0 && runs(full, false) !== 1) continue;
    out[c] = plain[c];
  }
}

// Marks the cells whose 8-connected patch has at most `most` cells.
function smallPatches(W, H, same, most) {
  const seen = new Uint8Array(W * H);
  const small = new Uint8Array(W * H);
  for (let s = 0; s < W * H; s++) {
    if (seen[s] || !same(s, s)) continue;
    const patch = [s];
    seen[s] = 1;
    for (let k = 0; k < patch.length; k++) {
      const c = patch[k];
      const x = c % W;
      for (let dy = -W; dy <= W; dy += W) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = c + dy + dx;
          if (x + dx < 0 || x + dx >= W || j < 0 || j >= W * H || seen[j] || !same(c, j)) continue;
          seen[j] = 1;
          patch.push(j);
        }
      }
    }
    if (patch.length <= most) for (const c of patch) small[c] = 1;
  }
  return small;
}

// Reduce to a few dozen flat colours. Rare colours keep their own group when nothing else is close.
// `shape` = { w, least } tells how the pixels lie: then two tones closer than `gap` may both stay if each evenly fills
// at least `least` pixels, as in cartoon shading. Returns flat[k] = 1 for such even tones.
function flatColours(lab, alpha, gap, shape) {
  const n = alpha.length;
  const bins = new Map();
  const binOf = new Int32Array(n).fill(-1);
  const list = [];
  const even = (i, d) => alpha[i + d] >= 0.5 && Math.abs(lab[i * 3] - lab[(i + d) * 3]) + Math.abs(lab[i * 3 + 1] - lab[(i + d) * 3 + 1]) + Math.abs(lab[i * 3 + 2] - lab[(i + d) * 3 + 2]) < 0.02;
  for (let i = 0; i < n; i++) {
    if (alpha[i] < 0.5) continue;
    const q = i * 3;
    const key = (Math.round(lab[q] * 64) * 256 + Math.round(lab[q + 1] * 64) + 64) * 256 + Math.round(lab[q + 2] * 64) + 64;
    let b = bins.get(key);
    if (b === undefined) {
      b = list.length;
      bins.set(key, b);
      list.push([0, 0, 0, 0, 0]);
    }
    const s = list[b];
    s[0] += lab[q];
    s[1] += lab[q + 1];
    s[2] += lab[q + 2];
    s[3]++;
    if (shape) {
      const x = i % shape.w;
      if (x > 1 && x < shape.w - 2 && i >= 2 * shape.w && i < n - 2 * shape.w && even(i, -2) && even(i, 2) && even(i, -2 * shape.w) && even(i, 2 * shape.w)) s[4]++;
    }
    binOf[i] = b;
  }
  const pts = list.map((s) => ({ c: [s[0] / s[3], s[1] / s[3], s[2] / s[3]], n: s[3], core: s[4], to: 0 }));
  const order = [...pts].sort((a, b) => b.n - a.n);
  const coreNear = (c, r) => pts.reduce((sum, p) => sum + (p.core && labDist(p.c, 0, c) <= r ? p.core : 0), 0);
  // Two peaks with next to nothing between them are two paints; a gradient has no such gap.
  const apart = (p, c) => {
    const d = labDist(p, 0, c);
    if (d > gap) return true;
    if (!shape || d < 0.025) return false;
    const r = Math.min(0.012, d * 0.3);
    const less = Math.min(coreNear(p, r), coreNear(c, r));
    return less >= shape.least && coreNear(p.map((v, k) => (v + c[k]) / 2), r) < 0.15 * less;
  };
  let centers = [];
  for (const p of order) if (centers.length < 48 && centers.every((c) => apart(p.c, c))) centers.push(p.c);
  const seeds = centers;
  for (let pass = 0; pass < 4; pass++) {
    const sum = centers.map(() => [0, 0, 0, 0]);
    for (const p of pts) {
      let best = 0;
      let d = Infinity;
      centers.forEach((c, k) => {
        const e = labDist(p.c, 0, c);
        if (e < d) [d, best] = [e, k];
      });
      p.to = best;
      for (let k = 0; k < 3; k++) sum[best][k] += p.c[k] * p.n;
      sum[best][3] += p.n;
    }
    centers = centers.map((c, k) => (sum[k][3] ? sum[k].slice(0, 3).map((v) => v / sum[k][3]) : c));
  }
  // Centres can drift together while they settle; two names for one colour would confuse everything after this.
  const size = centers.map(() => 0);
  const core = centers.map(() => 0);
  for (const p of pts) {
    size[p.to] += p.n;
    core[p.to] += p.core;
  }
  const flat = seeds.map((c, k) => {
    const main = coreNear(c, 0.015);
    return shape && main >= shape.least && main > 0.6 * core[k] ? 1 : 0;
  });
  const to = centers.map((_, k) => k);
  for (let a = 0; a < centers.length; a++) {
    for (let b = a + 1; b < centers.length; b++) {
      if (to[a] !== a || to[b] !== b || labDist(centers[a], 0, centers[b]) > gap * 0.7) continue;
      if (flat[a] && flat[b] && labDist(seeds[a], 0, seeds[b]) >= 0.025) continue;
      const sum = size[a] + size[b] || 1;
      centers[a] = centers[a].map((v, k) => (v * size[a] + centers[b][k] * size[b]) / sum);
      size[a] = sum;
      to[b] = a;
    }
  }
  const labels = new Int16Array(n).fill(EMPTY);
  for (let i = 0; i < n; i++) if (binOf[i] >= 0) labels[i] = to[pts[binOf[i]].to];
  return { labels, centers, flat };
}

// Leftover edge blends form colours that never fill any area and sit between two real ones. Remove them.
function dropBlends(labels, centers, w, h, backdrop) {
  const K = centers.length;
  const size = new Float64Array(K);
  const core = new Float64Array(K);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const l = labels[i];
      if (l < 0) continue;
      size[l]++;
      if (x && y && x < w - 1 && y < h - 1 && labels[i - 1] === l && labels[i + 1] === l && labels[i - w] === l && labels[i + w] === l) core[l]++;
    }
  }
  const solid = centers.map((_, l) => core[l] > size[l] * 0.12);
  const ends = [...centers, ...backdrop]; // a blend with the removed background goes to its other end
  const usable = (e, l) => e >= K || (solid[e] && size[e] >= size[l]);
  const to = centers.map((c, l) => {
    if (solid[l] || !size[l]) return l;
    for (let a = 0; a < K; a++) {
      if (!usable(a, l)) continue;
      for (let b = a + 1; b < ends.length; b++) {
        if (!usable(b, l)) continue;
        const v = [0, 1, 2].map((k) => ends[b][k] - ends[a][k]);
        const len = v[0] ** 2 + v[1] ** 2 + v[2] ** 2;
        const t = [0, 1, 2].reduce((s, k) => s + (c[k] - ends[a][k]) * v[k], 0) / len;
        if (t < 0.08 || t > 0.92) continue;
        const off = Math.hypot(...[0, 1, 2].map((k) => c[k] - ends[a][k] - t * v[k]));
        if (off < 0.045) return t < 0.5 || b >= K ? a : b;
      }
    }
    return l;
  });
  for (let i = 0; i < labels.length; i++) if (labels[i] >= 0) labels[i] = to[labels[i]];
}

// Fill peeking out from under an outline leaves a one-pixel paler rim around the shape: paint it as outline.
function dropFringe(labels, centers, w, h) {
  const n = w * h;
  const rim = new Uint8Array(n);
  const around = (i, fn) => {
    const x = i % w;
    for (let dy = -w; dy <= w; dy += w) {
      for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy + dx;
        if ((dx || dy) && x + dx >= 0 && x + dx < w && j >= 0 && j < n) fn(j);
      }
    }
  };
  for (let i = 0; i < n; i++) if (labels[i] >= 0) around(i, (j) => labels[j] < 0 && (rim[i] = 1));
  const edits = [];
  for (let i = 0; i < n; i++) {
    if (!rim[i]) continue;
    let rooted = false;
    let to = EMPTY;
    around(i, (j) => {
      if (labels[j] < 0 || rim[j]) return;
      if (labels[j] === labels[i]) rooted = true;
      else if (to < 0 || centers[labels[j]][0] < centers[to][0]) to = labels[j];
    });
    if (!rooted && to >= 0 && centers[to][0] < centers[labels[i]][0] - 0.1) edits.push(i, to);
  }
  for (let e = 0; e < edits.length; e += 2) labels[edits[e]] = edits[e + 1];
}

// Patches too small to matter at this size take the colour that surrounds them most.
function dropSpecks(labels, w, h, least) {
  const n = w * h;
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (seen[s] || labels[s] < 0) continue;
    const l = labels[s];
    const patch = [s];
    seen[s] = 1;
    const around = new Map();
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      const x = i % w;
      for (let dy = -w; dy <= w; dy += w) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy + dx;
          if (x + dx < 0 || x + dx >= w || j < 0 || j >= n) continue;
          if (labels[j] !== l) {
            if (labels[j] >= 0) around.set(labels[j], (around.get(labels[j]) || 0) + 1);
          } else if (!seen[j]) {
            seen[j] = 1;
            patch.push(j);
          }
        }
      }
    }
    if (patch.length >= least || !around.size) continue;
    const to = [...around].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    for (const i of patch) labels[i] = to;
  }
}

// Sliding-window maximum along rows then columns (window 2r+1), or minimum with sign = -1.
function dilate(src, w, h, r, sign) {
  const pass = (a, outer, inner_, so, si) => {
    const out = new Float32Array(a.length);
    const queue = new Int32Array(inner_);
    for (let o = 0; o < outer; o++) {
      let head = 0;
      let tail = 0;
      const base = o * so;
      for (let i = 0; i < inner_ + r; i++) {
        if (i < inner_) {
          const v = a[base + i * si] * sign;
          while (tail > head && a[base + queue[tail - 1] * si] * sign <= v) tail--;
          queue[tail++] = i;
        }
        const at = i - r;
        if (at < 0) continue;
        while (queue[head] < at - r) head++;
        out[base + at * si] = a[base + queue[head] * si];
      }
    }
    return out;
  };
  return pass(pass(src, h, w, w, 1), w, h, 1, w);
}

function thinParts(labels, centers, w, h, S) {
  const n = w * h;
  const W = w / S;
  const H = h / S;
  const r = Math.max(1, Math.round(S * 0.6));
  const light = new Float32Array(n);
  const shape = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    light[i] = labels[i] < 0 ? 1 : Math.min(1, centers[labels[i]][0]);
    shape[i] = labels[i] < 0 ? 0 : 1;
  }
  const closed = dilate(dilate(light, w, h, r, 1), w, h, r, -1);
  const opened = dilate(dilate(light, w, h, r, -1), w, h, r, 1);
  const body = labels.includes(EMPTY) ? dilate(dilate(shape, w, h, r, -1), w, h, r, 1) : shape;
  const dark = new Uint8Array(n);
  const pale = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (labels[i] < 0) continue;
    if (closed[i] - light[i] > 0.12) dark[i] = 1;
    else if (light[i] - opened[i] > 0.12) pale[i] = 1;
    else if (body[i] < 0.5) pale[i] = 1;
  }
  const K = centers.length;
  const alike = new Uint8Array(K * K);
  for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) alike[i * K + j] = labDist(centers[i], 0, centers[j]) < 0.1 ? 1 : 0;
  const dist = regionDepth(labels, alike, K, w, h);
  const joined = (i, j) => labels[j] >= 0 && alike[labels[i] * K + labels[j]] === 1;
  const a = lineScore(dark, dist, joined, w, h, S, W, H);
  const b = lineScore(pale, dist, joined, w, h, S, W, H);
  // A bead is claimed by one kind only; dark outlines win ties.
  const score = new Float32Array(W * H);
  const mask = new Uint8Array(n);
  for (let cy = 0, c = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++, c++) {
      const useDark = a[c] >= LINE_CLAIM || a[c] >= b[c];
      score[c] = useDark ? a[c] : b[c];
      const from = useDark ? dark : pale;
      for (let y = cy * S; y < (cy + 1) * S; y++) for (let x = cx * S; x < (cx + 1) * S; x++) mask[y * w + x] = from[y * w + x];
    }
  }
  return { score, mask };
}

// Distance from each pixel to the edge of its own patch of similar colour (two-pass chamfer).
function regionDepth(labels, alike, K, w, h) {
  const n = w * h;
  const dist = new Float32Array(n);
  const D = Math.SQRT2;
  const at = (l, x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return 0;
    const j = y * w + x;
    return labels[j] >= 0 && alike[l * K + labels[j]] ? dist[j] : 0;
  };
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      const l = labels[i];
      if (l >= 0) dist[i] = Math.min(at(l, x - 1, y) + 1, at(l, x, y - 1) + 1, at(l, x - 1, y - 1) + D, at(l, x + 1, y - 1) + D);
    }
  }
  for (let y = h - 1, i = n - 1; y >= 0; y--) {
    for (let x = w - 1; x >= 0; x--, i--) {
      const l = labels[i];
      if (l >= 0) dist[i] = Math.min(dist[i], at(l, x + 1, y) + 1, at(l, x, y + 1) + 1, at(l, x + 1, y + 1) + D, at(l, x - 1, y + 1) + D);
    }
  }
  return dist;
}

// Only long thin parts need help. Dots and the rounded ends of bigger shapes look best by plain majority.
function dropDots(mask, dist, joined, w, h) {
  const n = w * h;
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (!mask[s] || seen[s]) continue;
    const part = [s];
    seen[s] = 1;
    let deep = 0;
    let contact = 0; // border shared with a thicker part of the same shape
    for (let k = 0; k < part.length; k++) {
      const i = part[k];
      const x = i % w;
      if (dist[i] > deep) deep = dist[i];
      for (let dy = -w; dy <= w; dy += w) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy + dx;
          if (x + dx < 0 || x + dx >= w || j < 0 || j >= n || seen[j]) continue;
          if (mask[j]) {
            seen[j] = 1;
            part.push(j);
          } else if ((!dx || !dy) && joined(i, j)) contact++;
        }
      }
    }
    if (part.length < 2.6 * (2 * deep - 1) ** 2 || contact > 0.2 * part.length) for (const i of part) mask[i] = 0;
  }
}

// Share of a bead covered by thin parts, relative to how wide those parts are around here.
function lineScore(mask, dist, joined, w, h, S, W, H) {
  const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? 0 : dist[y * w + x]);
  dropDots(mask, dist, joined, w, h);
  const area = new Float32Array(W * H);
  const ridge = new Float32Array(W * H);
  const ridges = new Float32Array(W * H);
  for (let y = 0, i = 0; y < h; y++) {
    for (let x = 0; x < w; x++, i++) {
      if (!mask[i]) continue;
      const c = Math.floor(y / S) * W + Math.floor(x / S);
      area[c]++;
      const d = dist[i];
      if (d >= at(x - 1, y) && d >= at(x + 1, y) && d >= at(x, y - 1) && d >= at(x, y + 1)) {
        ridge[c] += d;
        ridges[c]++;
      }
    }
  }
  const score = new Float32Array(W * H);
  for (let cy = 0, c = 0; cy < H; cy++) {
    for (let cx = 0; cx < W; cx++, c++) {
      if (!area[c]) continue;
      let s = 0;
      let k = 0;
      for (let yy = Math.max(0, cy - 1); yy <= Math.min(H - 1, cy + 1); yy++) {
        for (let xx = Math.max(0, cx - 1); xx <= Math.min(W - 1, cx + 1); xx++) {
          s += ridge[yy * W + xx];
          k += ridges[yy * W + xx];
        }
      }
      const width = k ? Math.max(1, (2 * s) / k - 1) / S : 1;
      score[c] = area[c] / (S * S) / clamp(width, 0.15, 1);
    }
  }
  return score;
}

// An eye highlight or a tiny mouth may be too small to win any bead. If it clearly stands out from what
// surrounds it, give it the one bead it covers most.
function keepSmallFeatures(out, labels, centers, lines, w, h, W, H, S) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = [];
  const found = [];
  const most = 3.5 * S * S;
  const least = 0.14 * S * S;
  for (let start = 0; start < n; start++) {
    if (seen[start] || labels[start] < 0) continue;
    const l = labels[start];
    const pixels = [];
    let area = 0;
    const around = new Map();
    seen[start] = 1;
    stack.push(start);
    const look = (j) => {
      if (labels[j] === l || (labels[j] >= 0 && labDist(centers[l], 0, centers[labels[j]]) < 0.09)) {
        if (!seen[j]) {
          seen[j] = 1;
          stack.push(j);
        }
      } else if (area <= most) {
        around.set(labels[j], (around.get(labels[j]) || 0) + 1);
      }
    };
    while (stack.length) {
      const i = stack.pop();
      area++;
      if (area <= most) pixels.push(i);
      const x = i % w;
      if (x > 0) look(i - 1);
      if (x < w - 1) look(i + 1);
      if (i >= w) look(i - w);
      if (i < n - w) look(i + w);
    }
    if (area < least || area > most || !around.size) continue;
    let all = 0;
    let close = 0;
    for (const [k, c] of around) {
      all += c;
      if (k >= 0 && labDist(centers[l], 0, centers[k]) < 0.14) close += c;
    }
    // A sliver of shading beside a line is not worth breaking the line for.
    if (close < all * 0.4) found.push({ l, area, pixels, mayCutLines: !close });
  }
  found.sort((a, b) => b.area - a.area || a.pixels[0] - b.pixels[0]);
  const taken = new Set();
  for (const { l, area, pixels, mayCutLines } of found) {
    const cover = new Map();
    for (const i of pixels) {
      const c = Math.floor(Math.floor(i / w) / S) * W + Math.floor((i % w) / S);
      cover.set(c, (cover.get(c) || 0) + 1);
    }
    let shown = false;
    let best = -1;
    let top = 0;
    for (const [c, k] of cover) {
      if (out[c] >= 0 && k > area * 0.15 && labDist(centers[l], 0, centers[out[c]]) < 0.1) shown = true;
      if (k > top && !taken.has(c) && (mayCutLines || lines[c] < LINE_CLAIM)) [top, best] = [k, c];
    }
    if (shown || best < 0 || top < 0.1 * S * S) continue;
    out[best] = l;
    taken.add(best);
  }
  return taken;
}

// A bead unlike all its neighbours that doesn't even fill its own peg is a sampling accident.
function dropStrays(out, labels, centers, kept, w, W, H, S) {
  const before = Int16Array.from(out);
  for (let c = 0; c < W * H; c++) {
    if (before[c] < 0 || kept.has(c)) continue;
    const x = c % W;
    const y = (c - x) / W;
    const near = new Set();
    let alone = true;
    for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1) && alone; yy++) {
      for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) {
        const l = before[yy * W + xx];
        if ((xx === x && yy === y) || l < 0) continue;
        if (labDist(centers[l], 0, centers[before[c]]) < 0.1) alone = false;
        near.add(l);
      }
    }
    if (!alone || !near.size) continue;
    const share = new Map();
    for (let k = 0; k < S * S; k++) {
      const l = labels[(y * S + Math.floor(k / S)) * w + x * S + (k % S)];
      share.set(l, (share.get(l) || 0) + 1);
    }
    if (share.get(before[c]) >= 0.5 * S * S) continue;
    let top = 0;
    for (const l of near) if ((share.get(l) || 0) > top) [top, out[c]] = [share.get(l), l];
  }
}

// ---------------------------------------------------------------------------------------------
// Colours
// ---------------------------------------------------------------------------------------------

// Applies the sliders to every bead and returns the same change as a function for single colours.
function adjustColours({ lab, solid }, options, boost) {
  const b = clamp(num(options.brightness, 0), -100, 100) / 100;
  const c = clamp(num(options.contrast, 0), -100, 100) / 100;
  const s = clamp(num(options.saturation, 0), -100, 100) / 100;
  if (!b && !c && !s && !boost) return (ok) => ok;
  const gain = c < 0 ? 1 + c * 0.8 : 1 + c * 1.2;
  const sat = (1 + s) * (1 + boost);
  let mean = 0;
  let n = 0;
  for (let i = 0; i < solid.length; i++) if (solid[i]) [mean, n] = [mean + lab[i * 3], n + 1];
  mean = clamp(n ? mean / n : 0.6, 0.35, 0.7);
  const light = (L) => clamp(((L - mean) * (1 + boost) + mean - 0.6) * gain + 0.6 + b * 0.35, 0, 1);
  for (let q = 0; q < lab.length; q += 3) {
    lab[q] = light(lab[q]);
    lab[q + 1] *= sat;
    lab[q + 2] *= sat;
  }
  return (ok) => [light(ok[0]), ok[1] * sat, ok[2] * sat];
}

// CIEDE2000, except that screens show reds and blues far more vivid than any bead. For those, keeping the hue
// matters most: pure red should become the red bead, not an equally bright orange one.
function beadDistance(a, p) {
  const chroma = Math.hypot(a.ok[1], a.ok[2]);
  const vivid = clamp((chroma - 0.2) / 0.05, 0, 1);
  const d = vivid < 1 ? ciede2000(a.cie, p.cie) : 0;
  const dC = chroma - Math.hypot(p.ok[1], p.ok[2]);
  const dab2 = (a.ok[1] - p.ok[1]) ** 2 + (a.ok[2] - p.ok[2]) ** 2;
  const dH2 = Math.max(0, dab2 - dC * dC);
  // Dark colours also need a nudge, or deep purple ends up as dark green.
  return (1 - vivid) * Math.sqrt(d * d + 2e4 * dH2) + vivid * 100 * Math.sqrt(0.5 * (a.ok[0] - p.ok[0]) ** 2 + 4 * dab2 + 20 * dH2);
}

// Two clearly different colours that touch (dark grey next to black) can share a nearest bead, and the shape
// between them vanishes. If another bead shows the step without straying too far, use it for one of them.
function keepApart({ list, of }, pick, palette, W, maxColors) {
  const G = list.length;
  const touch = new Map();
  const note = (a, b) => {
    if (a < 0 || b < 0 || a === b) return;
    const key = Math.min(a, b) * G + Math.max(a, b);
    touch.set(key, (touch.get(key) || 0) + 1);
  };
  for (let i = 0; i < of.length; i++) {
    if (i % W) note(of[i], of[i - 1]);
    if (i >= W) note(of[i], of[i - W]);
  }
  const pairs = [];
  for (const [key, n] of touch) {
    const a = Math.floor(key / G);
    const b = key % G;
    const gap = ciede2000(list[a].cie, list[b].cie);
    if (gap > 7 && n >= 3) pairs.push({ a, b, gap, n });
  }
  pairs.sort((p, q) => q.gap - p.gap || q.n - p.n || p.a - q.a || p.b - q.b);
  for (const { a, b, gap } of pairs) {
    if (pick[a] !== pick[b]) continue;
    const used = new Set(pick);
    let best = null;
    for (const [move, stay] of [[a, b], [b, a]]) {
      const want = [0, 1, 2].map((k) => list[move].ok[k] - list[stay].ok[k]);
      for (let p = 0; p < palette.length; p++) {
        if (p === pick[stay] || (!used.has(p) && used.size >= maxColors)) continue;
        const cost = list[move].d[p] - list[move].d[pick[move]];
        if (cost > gap * 1.1 || (best && cost >= best.cost)) continue;
        const tint = (q) => Math.hypot(palette[q].ok[1] - list[move].ok[1], palette[q].ok[2] - list[move].ok[2]);
        if (tint(p) > Math.max(0.07, tint(pick[move]) + 0.03)) continue;
        const got = [0, 1, 2].map((k) => palette[p].ok[k] - palette[pick[stay]].ok[k]);
        const dot = got[0] * want[0] + got[1] * want[1] + got[2] * want[2];
        if (dot < 0.75 * Math.hypot(...got) * Math.hypot(...want)) continue;
        best = { move, p, cost };
      }
    }
    if (!best) continue;
    const { d } = list[best.move];
    const old = pick[best.move];
    d[best.p] = d[old]; // so that tidying doesn't undo it
    d[old] += gap;
    pick[best.move] = best.p;
  }
}

// Beads grouped by near-identical target colour.
function groupColours({ lab, solid, flat }, steps) {
  const groups = new Map();
  const of = new Int32Array(solid.length).fill(-1);
  const list = [];
  for (let i = 0; i < solid.length; i++) {
    if (!solid[i]) continue;
    const q = i * 3;
    const key = (Math.round(lab[q] * steps) * 512 + Math.round(lab[q + 1] * steps) + 256) * 512 + Math.round(lab[q + 2] * steps) + 256;
    let g = groups.get(key);
    if (g === undefined) {
      g = list.length;
      groups.set(key, g);
      list.push({ sum: [0, 0, 0], n: 0, flat: 0 });
    }
    for (let k = 0; k < 3; k++) list[g].sum[k] += lab[q + k];
    list[g].n++;
    if (flat) list[g].flat += flat[i];
    of[i] = g;
  }
  for (const g of list) {
    g.ok = g.sum.map((v) => v / g.n);
    g.cie = oklabToCielab(...g.ok);
  }
  return { list, of };
}

// Fill in each group's distance to the bead colours listed in `which` (all of them by default).
function measure(list, palette, which) {
  for (const g of list) {
    g.d = new Float32Array(palette.length).fill(Infinity);
    if (which) for (const p of which) g.d[p] = beadDistance(g, palette[p]);
    else for (let p = 0; p < palette.length; p++) g.d[p] = beadDistance(g, palette[p]);
  }
}

function choosePalette(beads, palette, maxColors, W) {
  let { list, of } = groupColours(beads, 120);
  if (!list.length) return [];
  for (const steps of [70, 45, 30]) if (list.length > 900) ({ list, of } = groupColours(beads, steps));
  measure(list, palette);
  const P = palette.length;

  // Weight grows slower than bead count, measured over the whole neighbourhood of similar colours, so a
  // small red mouth counts for more than its few beads and a big sky doesn't use up every blue.
  for (const g of list) {
    let near = 0;
    for (const o of list) if (Math.abs(o.cie[0] - g.cie[0]) + Math.abs(o.cie[1] - g.cie[1]) + Math.abs(o.cie[2] - g.cie[2]) < 9) near += o.n;
    g.w = g.n / near ** 0.58;
  }
  // With only a few colours, those that draw a shape against their surroundings (an outline, white on pink) matter
  // more than a second step of the same gradient.
  const few = clamp((6 - maxColors) / 3, 0, 1);
  if (few) stepSizes(list, of, W).forEach((step, k) => (list[k].w *= 1 + few * 8 * step));
  const total = list.reduce((s, g) => s + g.w, 0);
  const cost = (d) => d ** (2 - few); // squares look for compromises, which with two or three colours means mud

  const nearestOf = (g, set) => {
    let best = set[0];
    for (const p of set) if (g.d[p] < g.d[best]) best = p;
    return best;
  };
  const all = Array.from({ length: P }, (_, p) => p);
  const candidates = new Set();
  for (const g of list) for (const p of nearestFew(g.d, 4)) candidates.add(p);
  let chosen = [...new Set(list.map((g) => nearestOf(g, all)))].sort((a, b) => a - b);

  // Drop colours, cheapest loss first: always down to the limit, then on while the loss is barely visible.
  const drop = () => {
    const loss = new Map(chosen.map((p) => [p, { w: 0, extra: 0, step: 0 }]));
    for (const g of list) {
      let a = -1;
      let b = -1;
      for (const p of chosen) {
        if (a < 0 || g.d[p] < g.d[a]) [a, b] = [p, a];
        else if (b < 0 || g.d[p] < g.d[b]) b = p;
      }
      const l = loss.get(a);
      l.w += g.w;
      l.extra += g.w * (cost(g.d[b]) - cost(g.d[a]));
      l.step += g.w * (g.d[b] - g.d[a]);
    }
    let worst = null;
    for (const [p, l] of loss) if (!worst || l.extra < worst.extra) worst = { p, ...l };
    return worst;
  };
  while (chosen.length > 1) {
    const out = drop();
    if (chosen.length <= maxColors && out.w > 0 && out.step / out.w > 1.6) break;
    chosen = chosen.filter((p) => p !== out.p);
  }

  // The best few colours aren't always a subset of the best many: try swaps while they help.
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    for (let k = 0; k < chosen.length; k++) {
      const rest = chosen.filter((_, j) => j !== k);
      const base = list.map((g) => (rest.length ? g.d[nearestOf(g, rest)] : Infinity));
      let best = chosen[k];
      let top = Infinity;
      for (const p of [...candidates].sort((a, b) => a - b)) {
        if (rest.includes(p)) continue;
        let s = 0;
        for (let i = 0; i < list.length; i++) s += list[i].w * cost(Math.min(base[i], list[i].d[p]));
        if (s < top - total * 1e-6 || (p === chosen[k] && s <= top + total * 1e-6)) [top, best] = [s, p];
      }
      if (best !== chosen[k]) {
        chosen[k] = best;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return chosen;
}

// Per colour group: how sharply its beads differ from the beads beside them, on average (0..0.5, OKLab).
function stepSizes(list, of, W) {
  const sum = list.map(() => 0);
  const gap = (a, b) => (a < 0 || b < 0 || a === b ? 0 : Math.min(0.5, labDist(list[a].ok, 0, list[b].ok)));
  for (let i = 0; i < of.length; i++) {
    if (of[i] < 0) continue;
    const right = i % W < W - 1 ? of[i + 1] : EMPTY;
    const below = i + W < of.length ? of[i + W] : EMPTY;
    const left = i % W ? of[i - 1] : EMPTY;
    const above = i >= W ? of[i - W] : EMPTY;
    sum[of[i]] += Math.max(gap(of[i], right), gap(of[i], below), gap(of[i], left), gap(of[i], above));
  }
  return sum.map((s, k) => s / list[k].n);
}

// Indexes of the k smallest distances.
function nearestFew(d, k) {
  const out = [];
  for (let p = 0; p < d.length; p++) {
    if (out.length === k && d[p] >= d[out[k - 1]]) continue;
    let at = out.length;
    while (at && d[out[at - 1]] > d[p]) at--;
    out.splice(at, 0, p);
    if (out.length > k) out.pop();
  }
  return out;
}

// --- Colours taken from the picture itself ----------------------------------------------------

// CIEDE2000. Two even tones that each fill an area are told apart from quite close by; steps of a gradient or photo
// that close are only clutter.
const ALIKE_FLAT = 3.25;
const ALIKE = 6;

// Below 1, two colours are too alike to use both. Near-blacks all look the same as beads, and CIEDE2000 overrates
// the tint that noise gives them, so those also count as alike when OKLab puts them close together.
function likeness(a, b, noise = 0) {
  const lightest = Math.max(a.ok[0], b.ok[0]);
  const limit = a.flat && b.flat && lightest > 0.32 ? clamp(ALIKE_FLAT + (noise - 0.01) * 130, ALIKE_FLAT, ALIKE) : ALIKE;
  const d = ciede2000(a.cie, b.cie) / limit;
  return lightest < 0.4 ? Math.min(d, labDist(a.ok, 0, b.ok) / (noise > 0.004 ? 0.06 : 0.04)) : d;
}

const okToHex = (ok) => {
  const [r, g, b] = oklabToLinear(...ok).map(linearToSrgb);
  return rgbToHex({ r, g, b });
};
const swatch = (ok) => ({ ok, cie: oklabToCielab(...ok), n: 0 });

// The best set of up to maxColors colours for these beads, as a palette like preparePalette's.
function imagePalette(beads, maxColors, W) {
  let { list } = groupColours(beads, 120);
  if (!list.length) return [];
  for (const steps of [70, 45, 30]) if (list.length > 600) ({ list } = groupColours(beads, steps));
  // Candidates: the commonest colours first, then whatever is not yet covered, so rare ones get their say.
  const all = [];
  let reach = 2;
  for (const g of [...list].sort((a, b) => b.n - a.n)) {
    if (all.length >= 90) reach = 4;
    if (all.length < 180 && all.every((c) => ciede2000(c.cie, g.cie) > reach)) all.push(swatch(g.ok));
  }
  let palette = choosePalette(beads, all, maxColors, W).map((p) => all[p]);

  measure(list, palette);
  for (let pass = 0; pass < 4; pass++) {
    const sums = palette.map(() => ({ ok: [0, 0, 0], n: 0, top: null }));
    for (const g of list) {
      const s = sums[palette.reduce((b, _, p) => (g.d[p] < g.d[b] ? p : b), 0)];
      for (let k = 0; k < 3; k++) s.ok[k] += g.ok[k] * g.n;
      s.n += g.n;
      if (!s.top || g.n > s.top.n) s.top = g;
    }
    palette = sums.filter((s) => s.n).map((s) => {
      // One flat colour with a few strays: keep it exact. A gradient: its middle.
      const single = s.top.n > s.n * 0.4;
      const c = swatch(single ? s.top.ok : s.ok.map((v) => v / s.n));
      c.n = s.n;
      c.flat = single && s.top.flat > s.top.n / 2;
      return c;
    });
    let close = null;
    for (let a = 0; a < palette.length; a++) {
      for (let b = a + 1; b < palette.length; b++) {
        const d = likeness(palette[a], palette[b], beads.noise);
        if (d < 1 && (!close || d < close.d)) close = { d, lose: palette[a].n < palette[b].n ? a : b };
      }
    }
    if (close) {
      palette.splice(close.lose, 1);
      pass = 0;
    }
    measure(list, palette);
  }
  return palette;
}

// Edge blur and JPEG noise pull a sampled colour slightly off. Look up what the picture really shows where these
// beads are, and take the flat colour if there clearly is one.
function trueColours(cells, palette, { plane, crop }, W, H, adjust) {
  const seen = palette.map(() => new Map());
  const total = palette.map(() => 0);
  const step = Math.max(1, Math.floor(Math.sqrt((crop.w * crop.h) / 3e5)));
  for (let y = 0; y < crop.h; y += step) {
    const row = Math.min(H - 1, Math.floor((y * H) / crop.h)) * W;
    for (let x = 0; x < crop.w; x += step) {
      const p = cells[row + Math.min(W - 1, Math.floor((x * W) / crop.w))];
      const i = (y + crop.y) * plane.w + x + crop.x;
      if (p < 0 || plane.lin[i * 4 + 3] < 0.98) continue;
      const ok = adjust([plane.lab[i * 3], plane.lab[i * 3 + 1], plane.lab[i * 3 + 2]]);
      if (labDist(ok, 0, palette[p].ok) > 0.09) continue;
      total[p]++;
      const key = ok.map((v) => Math.round(v * 80)).join();
      const bin = seen[p].get(key) || { sum: [0, 0, 0], n: 0 };
      for (let k = 0; k < 3; k++) bin.sum[k] += ok[k];
      bin.n++;
      seen[p].set(key, bin);
    }
  }
  palette.forEach((entry, p) => {
    const bins = [...seen[p].values()].map((b) => ({ ok: b.sum.map((v) => v / b.n), n: b.n }));
    if (!bins.length) return;
    let ok = bins.reduce((a, b) => (b.n > a.n ? b : a)).ok;
    let n = 0;
    for (let pass = 0; pass < 3; pass++) {
      const sum = [0, 0, 0];
      n = 0;
      for (const b of bins) {
        if (labDist(b.ok, 0, ok) > 0.02) continue;
        for (let k = 0; k < 3; k++) sum[k] += b.ok[k] * b.n;
        n += b.n;
      }
      if (n) ok = sum.map((v) => v / n);
    }
    if (n > total[p] * 0.4) Object.assign(entry, swatch(ok));
  });
}

function countBeads(cells, palette) {
  for (const c of palette) c.n = 0;
  for (const c of cells) if (c >= 0) palette[c].n++;
  return palette.reduce((sum, c) => sum + c.n, 0);
}

function recolour(cells, from, to) {
  for (let i = 0; i < cells.length; i++) if (cells[i] === from) cells[i] = to;
}

// Also folds in a colour used for only a handful of beads (`rare` = share of the pattern) when it is just a shade
// of another one. A small red mouth is nothing like its neighbours, so it stays. In a photo, one or two beads of
// their own colour are only noise.
function mergeAlike(cells, palette, rare, photo, noise) {
  for (;;) {
    const few = countBeads(cells, palette) * rare;
    let close = null;
    for (let a = 0; a < palette.length; a++) {
      for (let b = a + 1; b < palette.length; b++) {
        if (!palette[a].n || !palette[b].n) continue;
        const least = Math.min(palette[a].n, palette[b].n);
        const reach = photo && least < 3 && few > 3 ? 120 : least < few ? 15 : 0;
        const d = Math.min(likeness(palette[a], palette[b], noise), reach ? ciede2000(palette[a].cie, palette[b].cie) / reach : 1);
        if (d < 1 && (!close || d < close.d)) close = { d, a, b };
      }
    }
    if (!close) return;
    const { a, b } = close;
    if (palette[a].n >= palette[b].n) recolour(cells, b, a);
    else recolour(cells, a, b);
  }
}

// `exclude` lists hex colours the user doesn't want: their beads go to the nearest colour still allowed.
function leaveOut(cells, palette, exclude) {
  if (!exclude.length) return;
  countBeads(cells, palette);
  const unwanted = preparePalette(exclude);
  const used = palette.map((_, p) => p).filter((p) => palette[p].n);
  const gone = used.filter((p) => unwanted.some((u) => {
    const { flat, cie } = palette[p];
    const d = ciede2000(u.cie, cie);
    if (d < (flat ? ALIKE_FLAT : ALIKE)) return true;
    // Colours taken from a gradient shift with the size, so the closest one within reach counts as the same.
    return d < (flat ? ALIKE : 1.5 * ALIKE) && used.every((q) => ciede2000(u.cie, palette[q].cie) >= d);
  }));
  const left = used.filter((p) => !gone.includes(p));
  if (!left.length) return;
  for (const p of gone) {
    recolour(cells, p, left.reduce((b, q) => (beadDistance(palette[p], palette[q]) < beadDistance(palette[p], palette[b]) ? q : b), left[0]));
  }
}

const nearestBead = (g, chosen) => chosen.reduce((b, p) => (g.d[p] < g.d[b] ? p : b), chosen[0]);

function matchCells(beads, palette, chosen, W, maxColors) {
  beads.groups = groupColours(beads, 120);
  const { list, of } = beads.groups;
  const few = list.length <= 48;
  measure(list, palette, few ? null : chosen);
  const pick = list.map((g) => nearestBead(g, chosen));
  if (few && maxColors) keepApart(beads.groups, pick, palette, W, maxColors);
  return Int32Array.from(of, (g) => (g < 0 ? EMPTY : pick[g]));
}

function ditherCells(beads, W, H, palette, chosen) {
  const { lab, solid } = beads;
  const cells = new Int32Array(W * H).fill(EMPTY);
  const err = new Float32Array(W * H * 3);
  const strength = 0.8;
  const lights = chosen.map((p) => palette[p].ok[0]);
  const [darkest, lightest] = [Math.min(...lights), Math.max(...lights)];
  for (let y = 0; y < H; y++) {
    const dir = y % 2 ? -1 : 1;
    for (let k = 0; k < W; k++) {
      const x = dir > 0 ? k : W - 1 - k;
      const i = y * W + x;
      if (!solid[i]) continue;
      const want = [0, 1, 2].map((c) => lab[i * 3 + c] + err[i * 3 + c]);
      want[0] = clamp(want[0], darkest, lightest); // nothing can be mixed beyond the darkest and lightest beads
      let best = chosen[0];
      let d = Infinity;
      for (const p of chosen) {
        const o = palette[p].ok;
        const e = (want[0] - o[0]) ** 2 + 4 * ((want[1] - o[1]) ** 2 + (want[2] - o[2]) ** 2);
        if (e < d) [d, best] = [e, p];
      }
      cells[i] = best;
      const push = (xx, yy, f) => {
        if (xx < 0 || xx >= W || yy >= H || !solid[yy * W + xx]) return;
        for (let c = 0; c < 3; c++) err[(yy * W + xx) * 3 + c] += clamp(want[c] - palette[best].ok[c], -0.15, 0.15) * f * strength;
      };
      push(x + dir, y, 7 / 16);
      push(x - dir, y + 1, 3 / 16);
      push(x, y + 1, 5 / 16);
      push(x + dir, y + 1, 1 / 16);
    }
  }
  return cells;
}

// ---------------------------------------------------------------------------------------------
// Tidying
// ---------------------------------------------------------------------------------------------

// Let a bead switch to a neighbour's colour when that suits its surroundings and the colour is nearly as
// good. Clearly different beads (eyes, highlights, outlines) cost too much to switch, so they stay.
function tidy(cells, beads, W, H, palette, chosen, level) {
  if (level <= 0) return;
  const { list, of } = beads.groups;
  const pull = [0, 0.55, 1.3, 2.6][level];
  const lone = [0, 5, 12, 22][level];
  const ring = [];
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (dx || dy) ring.push([dx, dy, dx && dy ? 0.6 : 1]);

  const around = new Int32Array(8);
  const weight = new Float64Array(palette.length);
  for (let pass = 0; pass < 3; pass++) {
    let changed = 0;
    for (let y = 0, i = 0; y < H; y++) {
      for (let x = 0; x < W; x++, i++) {
        if (cells[i] < 0) continue;
        let other = 0;
        for (let k = 0; k < 8; k++) {
          const xx = x + ring[k][0];
          const yy = y + ring[k][1];
          const c = xx < 0 || yy < 0 || xx >= W || yy >= H ? EMPTY : cells[yy * W + xx];
          around[k] = c;
          if (c < 0) continue;
          weight[c] = 0;
          if (c !== cells[i]) other++;
        }
        if (!other) continue;
        weight[cells[i]] = 0;
        for (let k = 0; k < 8; k++) if (around[k] >= 0) weight[around[k]] += ring[k][2];
        const { d } = list[of[i]];
        const own = weight[cells[i]];
        let best = cells[i];
        let top = 0;
        for (const c of around) {
          if (c < 0 || c === cells[i]) continue;
          const f = weight[c];
          const gain = pull * (f - own) + (own ? 0 : lone * (f / 6.4)) - (d[c] - d[cells[i]]);
          if (gain > top) [top, best] = [gain, c];
        }
        if (best !== cells[i]) {
          cells[i] = best;
          changed++;
        }
      }
    }
    if (!changed) break;
  }

  // Specks that touch nothing can't be fused to the rest; pinholes are just as awkward.
  let filled = 0;
  for (const c of cells) if (c >= 0) filled++;
  if (filled < 12) return;
  const before = Int32Array.from(cells);
  for (let y = 0, i = 0; y < H; y++) {
    for (let x = 0; x < W; x++, i++) {
      const near = new Map();
      let touching = 0;
      let sides = 0;
      for (const [dx, dy, f] of ring) {
        const xx = x + dx;
        const yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
        const c = before[yy * W + xx];
        if (c < 0) continue;
        touching++;
        if (f === 1) sides++;
        near.set(c, (near.get(c) || 0) + f);
      }
      if (before[i] >= 0 && !touching && beads.coverage && beads.coverage[i] < 0.75) cells[i] = EMPTY;
      else if (before[i] < 0 && sides === 4 && touching >= 7 && beads.coverage && beads.coverage[i] > 0.15) {
        cells[i] = [...near].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
      }
    }
  }
}
