// Picks the colours of the pattern, from a bead range or from the picture itself.

import { ciede2000, hexToRgb, linearToCielab, linearToSrgb, oklabToCielab, oklabToLinear, rgbToHex, rgbToOklab, srgbToLinear } from '../color.js';
import { EMPTY, clamp, labDist, num } from './util.js';

export function preparePalette(colors) {
  if (!Array.isArray(colors) || !colors.length) throw new Error('convertImage needs at least one bead colour');
  return colors.map((bead) => {
    const { r, g, b } = hexToRgb(bead.hex);
    return { bead, cie: linearToCielab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b)), ok: rgbToOklab(r, g, b) };
  });
}

// Applies the sliders to every bead and returns the same change as a function for single colours.
export function adjustColours({ lab, solid }, options, boost) {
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

// Beads grouped by near-identical target colour.
export function groupColours({ lab, solid, flat }, steps) {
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

// Grouped more coarsely when that gives more than `most` groups.
function groupsUpTo(most, beads) {
  let groups = groupColours(beads, 120);
  for (const steps of [70, 45, 30]) if (groups.list.length > most) groups = groupColours(beads, steps);
  return groups;
}

// Fill in each group's distance to the bead colours listed in `which` (all of them by default).
export function measure(list, palette, which = [...palette.keys()]) {
  for (const g of list) {
    g.d = new Float32Array(palette.length).fill(Infinity);
    for (const p of which) g.d[p] = beadDistance(g, palette[p]);
  }
}

// The closest to group g of the bead colours listed in `chosen`.
export function nearestBead(g, chosen) {
  let best = chosen[0];
  for (const p of chosen) if (g.d[p] < g.d[best]) best = p;
  return best;
}

export function choosePalette(beads, palette, maxColors, W) {
  const { list, of } = groupsUpTo(900, beads);
  if (!list.length) return [];
  measure(list, palette);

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

  const all = [...palette.keys()];
  const candidates = [...new Set(list.flatMap((g) => nearestFew(g.d, 4)))].sort((a, b) => a - b);
  let chosen = [...new Set(list.map((g) => nearestBead(g, all)))].sort((a, b) => a - b);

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
      const base = list.map((g) => (rest.length ? g.d[nearestBead(g, rest)] : Infinity));
      let best = chosen[k];
      let top = Infinity;
      for (const p of candidates) {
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

export const okToHex = (ok) => {
  const [r, g, b] = oklabToLinear(...ok).map(linearToSrgb);
  return rgbToHex({ r, g, b });
};
const swatch = (ok) => ({ ok, cie: oklabToCielab(...ok), n: 0 });

// The best set of up to maxColors colours for these beads, as a palette like preparePalette's.
export function imagePalette(beads, maxColors, W) {
  const { list } = groupsUpTo(600, beads);
  if (!list.length) return [];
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
export function trueColours(cells, palette, { plane, crop }, W, H, adjust) {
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
export function mergeAlike(cells, palette, rare, photo, noise) {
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
export function leaveOut(cells, palette, exclude) {
  if (!exclude.length) return;
  countBeads(cells, palette);
  const unwanted = preparePalette(exclude);
  const used = [...palette.keys()].filter((p) => palette[p].n);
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
