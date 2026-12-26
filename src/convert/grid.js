// Pixel art that was enlarged: find the grid of old pixels and read one colour per cell.

import { LINEAR_LUT } from '../color.js';
import { flatColours } from './flatten.js';
import { clamp, fillLab } from './util.js';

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

export function findPixelGrid(image) {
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

export function readLattice({ width: W, data }, { xs, ys }) {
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

export function findBlurredGrid({ width: W, height: H, data }) {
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
