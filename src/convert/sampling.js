// Every sampler returns { lab: OKLab per bead, solid: Uint8 per bead, coverage, flat: 1 where the bead's
// colour is an even tone in the picture rather than a step of a gradient, noise }

import { dropBlends, dropFringe, dropSpecks, flatColours, unblend } from './flatten.js';
import { LINE_CLAIM, settleStraddles, slimLines, thinParts } from './lines.js';
import { EMPTY, clamp, fillLab, labDist } from './util.js';

export function sampleNative({ plane, crop }, noise) {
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

export function sampleSmooth(cut, W, H) {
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

export function sampleCrisp(cut, W, H, kind) {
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
  const kept = keepSmallFeatures(outLabel, labels, centers, ink.score, w, h, W, S);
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

// An eye highlight or a tiny mouth may be too small to win any bead. If it clearly stands out from what
// surrounds it, give it the one bead it covers most.
function keepSmallFeatures(out, labels, centers, lines, w, h, W, S) {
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
