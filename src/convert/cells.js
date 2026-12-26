// Gives every bead one of the chosen colours, and tidies up stray ones.

import { ciede2000 } from '../color.js';
import { groupColours, measure, nearestBead } from './colors.js';
import { EMPTY, clamp } from './util.js';

export function matchCells(beads, palette, chosen, W, maxColors) {
  beads.groups = groupColours(beads, 120);
  const { list, of } = beads.groups;
  const few = list.length <= 48;
  measure(list, palette, few ? undefined : chosen);
  const pick = list.map((g) => nearestBead(g, chosen));
  if (few && maxColors) keepApart(beads.groups, pick, palette, W, maxColors);
  return Int32Array.from(of, (g) => (g < 0 ? EMPTY : pick[g]));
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

export function ditherCells(beads, W, H, palette, chosen) {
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

// Let a bead switch to a neighbour's colour when that suits its surroundings and the colour is nearly as
// good. Clearly different beads (eyes, highlights, outlines) cost too much to switch, so they stay.
export function tidy(cells, beads, W, H, palette, level) {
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
