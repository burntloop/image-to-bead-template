// Small helpers shared by all steps.
//
// A "plane" is { w, h, lin: premultiplied linear RGBA (4 floats per pixel), lab: OKLab (3 floats per pixel) }.

import { linearToOklab } from '../color.js';

export const EMPTY = -1;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const num = (v, fallback) => (Number.isFinite(+v) && v !== null && v !== '' ? +v : fallback);

// How far the colour at lab[q] is from colour c, and how far two pixels of one picture are apart (OKLab).
export const labDist = (lab, q, c) => Math.hypot(lab[q] - c[0], lab[q + 1] - c[1], lab[q + 2] - c[2]);
export const pixelGap = (lab, i, j) => Math.hypot(lab[i * 3] - lab[j * 3], lab[i * 3 + 1] - lab[j * 3 + 1], lab[i * 3 + 2] - lab[j * 3 + 2]);

export function fillLab(plane) {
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

// The pixels left, right, above and below i that lie inside the picture.
export const beside = (i, w, h) => [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < w * h);

// Every connected patch of pixels for which `on` holds, as a list of indexes. `on(j, i)` is asked about pixel j when
// coming from its neighbour i, or about j itself (i = j) when nothing led there.
export function patches(w, h, on, diagonal = false) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const found = [];
  for (let s = 0; s < n; s++) {
    if (seen[s] || !on(s, s)) continue;
    const patch = [s];
    seen[s] = 1;
    for (let k = 0; k < patch.length; k++) {
      const i = patch[k];
      const x = i % w;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * w + dx;
          if ((dx && dy && !diagonal) || x + dx < 0 || x + dx >= w || j < 0 || j >= n || seen[j] || !on(j, i)) continue;
          seen[j] = 1;
          patch.push(j);
        }
      }
    }
    found.push(patch);
  }
  return found;
}
