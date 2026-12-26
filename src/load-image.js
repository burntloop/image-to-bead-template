// Turns whatever file the user gives us into plain pixels.

const MAX_SIDE = 3000;
const SVG_SIDE = 1000;

export class PictureError extends Error {}

const isSvg = (file) => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '');
const isHeic = (file) => /hei[cf]/i.test(file.type) || /\.(heic|heif)$/i.test(file.name || '');

const UNREADABLE = 'This file couldn\u2019t be opened as a picture. Save it as a JPG or PNG and try again.';

/**
 * File or Blob -> { width, height, data, blank, damaged } (straight-alpha RGBA). `blank`: every pixel is see-through.
 * `damaged`: the file is garbled or its end is missing, so part of the picture may be too. Throws PictureError with a readable message.
 */
export async function loadImage(file) {
  if (!file.size) throw new PictureError('That file is empty. Try saving the picture again.');
  let source;
  try {
    source = isSvg(file) ? await openSvg(file) : await openBitmap(file);
  } catch {
    if (isHeic(file)) {
      throw new PictureError('This browser can\u2019t open HEIC photos. Save the photo as a JPG or PNG and add that instead.');
    }
    throw new PictureError(UNREADABLE);
  }
  try {
    const image = readPixels(source);
    const blank = !new Uint32Array(image.data.buffer).some((px) => px >>> 24);
    const damaged = isDamaged(new DataView(await file.arrayBuffer()));
    if (blank && damaged) throw new PictureError('This picture is damaged or only half downloaded, and nothing in it can be read. Try saving it again.');
    return { ...image, blank, damaged };
  } finally {
    source.close?.();
  }
}

/**
 * Browsers show what they can of a broken file, and say nothing. The formats themselves mark their end, and PNG also
 * carries checksums; a JPEG or WebP garbled halfway cannot be told from a whole one.
 */
export function isDamaged(view) {
  const size = view.byteLength;
  const u32 = (at, little) => (at + 4 <= size ? view.getUint32(at, little) : 0);
  if (u32(0) === 0x89504e47) { // PNG: a chain of chunks up to IEND
    const bytes = new Uint8Array(view.buffer, view.byteOffset, size);
    for (let at = 8; at + 12 <= size; at += u32(at) + 12) {
      const kind = u32(at + 4);
      const end = at + 8 + u32(at);
      if (kind === 0x49454e44) return false;
      if (kind === 0x49444154 && (end + 4 > size || crc32(bytes, at + 4, end) !== u32(end))) return true; // IDAT: the pixels
    }
    return true;
  }
  if (u32(0) === 0x52494646 && u32(8) === 0x57454250) return u32(4, true) + 8 > size; // WebP: 'RIFF', its length, 'WEBP'
  if (u32(0) >>> 8 === 0xffd8ff) { // JPEG: skip the headers, which may hold a thumbnail, then look for the end marker
    let at = 2;
    while (at + 4 <= size && view.getUint8(at) === 0xff && view.getUint8(at + 1) !== 0xda) at += view.getUint16(at + 2) + 2;
    for (let i = size - 2; i > at; i--) if (view.getUint8(i) === 0xff && view.getUint8(i + 1) === 0xd9) return false;
    return true;
  }
  return false;
}

async function openBitmap(file) {
  // Both routes show a sideways phone photo upright; some browsers only manage one of them.
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch { /* try the other way */ }
  }
  return withUrl(file, openUrl);
}

async function withUrl(blob, use) {
  const url = URL.createObjectURL(blob);
  try {
    return await use(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function openUrl(url) {
  const img = new Image();
  img.src = url;
  await img.decode();
  if (!img.naturalWidth || !img.naturalHeight) throw new Error('no size');
  return img;
}

// An SVG may have no size of its own, or a tiny one. Give it a definite, generous size before drawing it.
async function openSvg(file) {
  const doc = new DOMParser().parseFromString(await file.text(), 'image/svg+xml');
  const svg = doc.documentElement;
  if (svg.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('not an SVG');
  const box = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const length = (name) => {
    const value = svg.getAttribute(name) || '';
    return /%\s*$/.test(value) ? 0 : parseFloat(value) || 0;
  };
  let w = length('width');
  let h = length('height');
  const hasBox = box.length === 4 && box[2] > 0 && box[3] > 0;
  if (!w && !h) [w, h] = hasBox ? [box[2], box[3]] : [300, 150];
  else if (!w) w = hasBox ? (h * box[2]) / box[3] : h;
  else if (!h) h = hasBox ? (w * box[3]) / box[2] : w;
  if (!hasBox) svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const scale = SVG_SIDE / Math.max(w, h);
  svg.setAttribute('width', Math.max(1, Math.round(w * scale)));
  svg.setAttribute('height', Math.max(1, Math.round(h * scale)));
  const text = new XMLSerializer().serializeToString(svg);
  return openUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`);
}

function readPixels(source) {
  const w = source.naturalWidth || source.width;
  const h = source.naturalHeight || source.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  // Blending neighbours would smear the grid of enlarged pixel art, so skip whole pixels there instead.
  ctx.imageSmoothingEnabled = scale < 1 && !hasFlatPixels(source, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  const { width, height, data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  return { width, height, data };
}

function hasFlatPixels(source, w, h) {
  const side = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let same = 0;
  let all = 0;
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.35], [0.7, 0.35], [0.35, 0.7], [0.65, 0.7]]) {
    ctx.clearRect(0, 0, side, side);
    ctx.drawImage(source, Math.round(fx * w - side / 2), Math.round(fy * h - side / 2), side, side, 0, 0, side, side);
    const px = new Uint32Array(ctx.getImageData(0, 0, side, side).data.buffer);
    for (let i = 1; i < px.length; i++) {
      if (i % side === 0) continue;
      all++;
      if (px[i] === px[i - 1]) same++;
    }
  }
  return same > all * 0.93;
}

let crcTable;
function crc32(bytes, from, to) {
  crcTable ??= Uint32Array.from({ length: 256 }, (_, n) => {
    for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
    return n;
  });
  let crc = -1;
  for (let i = from; i < to; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
  return ~crc >>> 0;
}
