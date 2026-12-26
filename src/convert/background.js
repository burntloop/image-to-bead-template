// Finds the background, cuts it away without a fringe, and crops to what is left.

import { linearToSrgb, oklabToLinear } from '../color.js';
import { beside, clamp, labDist, num, patches, pixelGap } from './util.js';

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

export function findBackground(plane, hasTransparency, noise) {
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
  const [r, g, b] = oklabToLinear(...first.c).map(linearToSrgb);
  return {
    color: flat ? { r, g, b } : null,
    seeds,
    flat,
    tolerance: clamp((noise > 0.004 ? 0.016 : 0.012) + 4 * first.dev, 0, 0.06),
  };
}

// Drop shadows and glows fade out over many pixels. As solid beads they would be a muddy ring, so clear them,
// but keep translucent parts that sit inside the subject (a car window).
export function dropGlow({ w, h, lin }) {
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

// Is one of the four pixels around i in the mask?
const touches = (mask, w, i) => (i % w && mask[i - 1]) || (i % w < w - 1 && mask[i + 1]) || mask[i - w] || mask[i + w];

// Gaps inside the subject still show the checkerboard; a patch with plenty of both its colours is one.
function clearCheckerHoles({ w, h, lab }, seeds, tolerance, mask) {
  const kind = (i) => seeds.findIndex((c) => labDist(lab, i * 3, c) <= tolerance);
  let removed = 0;
  for (const patch of patches(w, h, (i) => !mask[i] && kind(i) >= 0)) {
    const count = [0, 0];
    for (const i of patch) count[kind(i)]++;
    if (Math.min(...count) < patch.length * 0.12) continue;
    for (const i of patch) mask[i] = 1;
    removed += patch.length;
  }
  return removed;
}

// backgroundTolerance 30 is the automatic strength; 0 = exact colour only, 100 = very greedy.
export const DEFAULT_TOLERANCE = 30;

export function cutOut(src, options) {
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
          if (patch.length < 3 && patch.some((k) => touches(mask, w, k))) for (const k of patch) lin.fill(0, k * 4, k * 4 + 4);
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

  const whole = { x: 0, y: 0, w, h };
  const crop = (trim && (backgroundRemoved || src.hasTransparency) && subjectBox(lin, w, h)) || whole;
  return { plane: { w, h, lin, lab }, crop, backgroundRemoved, backdrop: backgroundRemoved ? bg.seeds : [] };
}

// The smallest box around everything that is not see-through, or null.
function subjectBox(lin, w, h) {
  let [l, t, r, b] = [w, h, -1, -1];
  for (let y = 0, i = 3; y < h; y++) {
    for (let x = 0; x < w; x++, i += 4) {
      if (lin[i] < 0.4) continue;
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      b = y;
    }
  }
  return r < 0 ? null : { x: l, y: t, w: r - l + 1, h: b - t + 1 };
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
    if (!patch.some((i) => touches(mask, w, i)) || patch.some(thick)) continue;
    for (const i of patch) mask[i] = 1;
    removed += patch.length;
  }
  return removed;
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
  const smooth = (i) => {
    const x = i % w;
    const y = (i - x) / w;
    let most = 0;
    for (const [dx, dy] of [[-D, 0], [D, 0], [0, -D], [0, D]]) {
      if (x + dx < 0 || y + dy < 0 || x + dx >= w || y + dy >= h) continue;
      const j = i + dy * w + dx;
      if (lin[j * 4 + 3] < 0.5) return false;
      most = Math.max(most, pixelGap(lab, i, j));
    }
    return most < 0.02;
  };
  // How much of the cut runs through smooth colour instead of along the subject?
  const stranded = (m) => {
    let cut = 0;
    let fading = 0;
    for (let i = 0; i < w * h; i++) {
      if (m[i] || lin[i * 4 + 3] < 0.5 || !touches(m, w, i)) continue;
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
    for (const j of beside(todo.pop(), w, h)) {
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
      if (beside(i, w, h).some((j) => wider[j] && !mask[j] && pixelGap(lab, i, j) < 0.015)) add.push(i);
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
      if (off < 0.06) edits.push({ i, a: clamp(t, 0, 1), lin: lin.slice(from * 4, from * 4 + 4), lab: lab.slice(from * 3, from * 3 + 3) });
    }
  }
  for (const { i, a, lin: c, lab: l } of edits) {
    for (let k = 0; k < 4; k++) lin[i * 4 + k] = c[k] * a;
    lab.set(l, i * 3);
  }
}
