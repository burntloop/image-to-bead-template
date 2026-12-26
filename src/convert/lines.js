// Thin lines: find them, judge how much of a bead they cover, and draw them one bead wide.

import { EMPTY, beside, clamp, labDist, patches } from './util.js';

// A line lying exactly between two beads covers half its width in each, so a claim needs a bit less than half.
export const LINE_CLAIM = 0.4;

// Sliding-window maximum along rows then columns (window 2r+1), or minimum with sign = -1.
function dilate(src, w, h, r, sign) {
  const pass = (a, outer, length, so, si) => {
    const out = new Float32Array(a.length);
    const queue = new Int32Array(length);
    for (let o = 0; o < outer; o++) {
      let head = 0;
      let tail = 0;
      const base = o * so;
      for (let i = 0; i < length + r; i++) {
        if (i < length) {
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

export function thinParts(labels, centers, w, h, S) {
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
  for (const part of patches(w, h, (i) => mask[i], true)) {
    let deep = 0;
    let contact = 0; // border shared with a thicker part of the same shape
    for (const i of part) {
      if (dist[i] > deep) deep = dist[i];
      for (const j of beside(i, w, h)) if (!mask[j] && joined(i, j)) contact++;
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

// A line running along the seam between two rows (or columns) of beads claims both; the lesser side gives way.
export function settleStraddles(out, plain, inked, { score, mask }, W, H, S) {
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
export function slimLines(out, plain, score, centers, W, H) {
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
  const small = new Uint8Array(W * H); // eyes and noses are shapes, not lines
  for (const patch of patches(W, H, same, true)) if (patch.length <= 14) for (const c of patch) small[c] = 1;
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
