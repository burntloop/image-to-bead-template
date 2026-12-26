// Reduces a drawing to its flat colours: undoes anti-aliasing and drops blends, rims and specks.

import { EMPTY, labDist } from './util.js';

// An anti-aliased pixel sits between the colours on either side of it: snap it to the nearer one.
export function unblend(lab, alpha, w, h) {
  const pairs = [1, w, w + 1, w - 1];
  for (let pass = 0; pass < 3; pass++) {
    const prev = Float32Array.from(lab);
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
        if (pick >= 0) for (let k = 0; k < 3; k++) lab[q + k] = prev[pick + k];
      }
    }
  }
}

// Reduce to a few dozen flat colours. Rare colours keep their own group when nothing else is close.
// `shape` = { w, least } tells how the pixels lie: then two tones closer than `gap` may both stay if each evenly fills
// at least `least` pixels, as in cartoon shading. Returns flat[k] = 1 for such even tones.
export function flatColours(lab, alpha, gap, shape) {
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
export function dropBlends(labels, centers, w, h, backdrop) {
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
export function dropFringe(labels, centers, w, h) {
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
export function dropSpecks(labels, w, h, least) {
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
