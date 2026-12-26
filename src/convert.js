// Picture -> bead pattern. Pure functions, no DOM.
//
// The steps, each in its own file under convert/:
//   source.js      read the picture: one pixel per art pixel if a grid is found (grid.js), else shrink it
//   background.js  cut out the background and crop
//   sampling.js    one target colour per bead; crisp sampling uses flatten.js and lines.js
//   colors.js      pick the colours
//   cells.js       give every bead one of them, and tidy up

import { cutOut } from './convert/background.js';
import { ditherCells, matchCells, tidy } from './convert/cells.js';
import { adjustColours, choosePalette, imagePalette, leaveOut, mergeAlike, okToHex, preparePalette, trueColours } from './convert/colors.js';
import { sampleCrisp, sampleNative, sampleSmooth } from './convert/sampling.js';
import { getSource } from './convert/source.js';
import { EMPTY, clamp, num } from './convert/util.js';
import { colourName, describeColours } from './describe.js';

export { DEFAULT_TOLERANCE } from './convert/background.js';
export const MAX_BEADS = 400;

export function analyzeImage(image) {
  const src = getSource(image);
  const cut = cutOut(src, { mode: 'auto', trim: true });
  return {
    hasTransparency: src.hasTransparency,
    background: src.autoBackground.color,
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

  const automatic = src.kind === 'photo' ? 'smooth' : 'crisp';
  const sampling = ['crisp', 'smooth'].includes(options.sampling) ? options.sampling : automatic;
  const native = !!src.grid && width === cut.crop.w && height === cut.crop.h;

  let beads;
  if (native) beads = sampleNative(cut, src.noise);
  else if (sampling === 'crisp') beads = sampleCrisp(cut, width, height, src.kind);
  else beads = sampleSmooth(cut, width, height);

  // Bead ranges are duller than photos, so photos start from a slight boost.
  const adjust = adjustColours(beads, options, src.kind === 'photo' && !fromImage ? 0.13 : 0);
  const dither = !!options.dither && !native;
  if (fromImage) palette = imagePalette(beads, maxColors, width);
  const chosen = fromImage ? [...palette.keys()] : choosePalette(beads, palette, maxColors, width);
  let cells;
  if (dither) cells = ditherCells(beads, width, height, palette, chosen);
  else {
    cells = matchCells(beads, palette, chosen, width, fromImage ? 0 : maxColors);
    tidy(cells, beads, width, height, palette, native ? cleanup - 1 : cleanup);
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
