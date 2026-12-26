// Generates original test artwork into test/fixtures, plus manifest.json.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { encode } from 'fast-png';

const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = fileURLToPath(new URL('../test/fixtures/', import.meta.url));
mkdirSync(OUT, { recursive: true });

const manifest = [];
const add = (file, description, expect) => manifest.push({ file, description, expect });
const save = (file, bytes) => writeFileSync(join(OUT, file), bytes);
const png = (file, width, height, data) => save(file, encode({ width, height, data, depth: 8, channels: 4 }));
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function makeImage(width, height, pixel) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) data.set(pixel(x, y), (y * width + x) * 4);
  return { width, height, data };
}

/* ---------- (1) pixel sprite: a frog wearing a toadstool cap ---------- */
const SW = 24, SH = 28;
const COLORS = {
  k: '#1c1a24', r: '#c8342f', w: '#f8f8f0', g: '#5fae4e',
  d: '#3d7a39', c: '#f2dc9b', o: '#e8862a', p: '#f08fa8',
};

function buildSprite() {
  const grid = Array.from({ length: SH }, () => Array(SW).fill('.'));
  const fill = (ch, test) => {
    for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) if (test(x, y)) grid[y][x] = ch;
  };
  const ellipse = (cx, cy, rx, ry) => (x, y) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  fill('g', ellipse(11.5, 18, 9.2, 8.4));
  fill('d', (x, y) => ellipse(11.5, 18, 9.2, 8.4)(x, y) && x >= 18);
  fill('c', ellipse(11.5, 22, 5.2, 3.6));
  fill('o', ellipse(6.5, 25.8, 3.8, 2.2));
  fill('o', ellipse(16.5, 25.8, 3.8, 2.2));
  fill('r', (x, y) => y <= 11 && ellipse(11.5, 11, 12, 11.4)(x, y));
  for (const [cx, cy, r] of [[6, 5.5, 2], [16.5, 4, 1.6], [19.5, 8, 1.3], [11.5, 8.5, 1.2]])
    fill('w', (x, y) => grid[y][x] === 'r' && (x - cx) ** 2 + (y - cy) ** 2 <= r * r);
  // one-pixel outline around the silhouette, then the brim line under the cap
  const empty = (x, y) => x < 0 || y < 0 || x >= SW || y >= SH || grid[y][x] === '.';
  const edge = [];
  for (let y = 0; y < SH; y++)
    for (let x = 0; x < SW; x++)
      if (!empty(x, y) && (empty(x - 1, y) || empty(x + 1, y) || empty(x, y - 1) || empty(x, y + 1))) edge.push([x, y]);
  for (const [x, y] of edge) grid[y][x] = 'k';
  for (let x = 0; x < SW; x++) if (grid[11][x] !== '.') grid[11][x] = 'k';
  // eyes (2x3, 1px highlight), cheeks, mouth
  for (const ex of [7, 15]) {
    for (let y = 14; y <= 16; y++) for (let x = ex; x <= ex + 1; x++) grid[y][x] = 'k';
    grid[14][ex] = 'w';
  }
  for (const x of [5, 6, 17, 18]) grid[18][x] = 'p';
  grid[18][10] = grid[18][13] = grid[19][11] = grid[19][12] = 'k';
  return grid.map((row) => row.join(''));
}

const sprite = buildSprite();
const cols = [...sprite[0]].map((_, x) => sprite.some((r) => r[x] !== '.'));
if (!cols[0] || !cols[SW - 1] || !/[^.]/.test(sprite[0]) || !/[^.]/.test(sprite[SH - 1]))
  throw new Error('sprite must touch all four edges of its grid');

const spritePixel = (x, y) => (sprite[y][x] === '.' ? [0, 0, 0, 0] : [...rgb(COLORS[sprite[y][x]]), 255]);
const scaled = (w, h) => makeImage(w, h, (x, y) =>
  spritePixel(Math.floor(((x + 0.5) * SW) / w), Math.floor(((y + 0.5) * SH) / h)));

const spriteExpect = {
  kind: 'pixel-art',
  grid: { width: SW, height: SH },
  colorCount: Object.keys(COLORS).length,
  notes: 'With default size the pattern is 24x28, one bead per art pixel. spriteRows/spriteColors in this manifest give the exact cells ("." = empty peg). Eye highlights and cheeks survive.',
};
for (const [file, w, h, desc] of [
  ['sprite-1x.png', SW, SH, 'Pixel sprite at native size, transparent background'],
  ['sprite-13x.png', SW * 13, SH * 13, 'Same sprite upscaled 13x nearest-neighbour, transparent'],
  ['sprite-7.4x.png', Math.round(SW * 7.4), Math.round(SH * 7.4), 'Same sprite upscaled by a non-integer 7.4x, transparent'],
]) {
  const im = scaled(w, h);
  png(file, w, h, im.data);
  add(file, desc, spriteExpect);
}

// flat-background JPEG source: 9x, margins deliberately not multiples of 9
const BG = '#8fc7e8';
const JP = { left: 31, top: 17, right: 22, bottom: 40, scale: 9 };
const jpgSrc = makeImage(SW * 9 + JP.left + JP.right, SH * 9 + JP.top + JP.bottom, (x, y) => {
  const sx = Math.floor((x - JP.left) / 9), sy = Math.floor((y - JP.top) / 9);
  if (sx < 0 || sy < 0 || sx >= SW || sy >= SH || sprite[sy][sx] === '.') return [...rgb(BG), 255];
  return [...rgb(COLORS[sprite[sy][sx]]), 255];
});

/* ---------- browser-drawn art ---------- */
const browser = await chromium.launch();
const page = await browser.newPage();

// Runs `draw` on a fresh canvas inside the page. Returns a data URL for `type`, else raw RGBA.
async function render(width, height, draw, { type, quality, arg } = {}) {
  const res = await page.evaluate(([w, h, src, type, quality, arg]) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    new Function(`return (${src})`)()(ctx, w, h, arg);
    if (type) return canvas.toDataURL(type, quality);
    const d = ctx.getImageData(0, 0, w, h).data;
    let s = '';
    for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
    return btoa(s);
  }, [width, height, draw.toString(), type, quality, arg]);
  if (!type) return Buffer.from(res, 'base64');
  if (!res.startsWith(`data:${type}`)) throw new Error(`browser cannot encode ${type}`);
  return Buffer.from(res.split(',')[1], 'base64');
}

const putPixels = (ctx, w, h, b64) => {
  const s = atob(b64);
  const d = new Uint8ClampedArray(s.length);
  for (let i = 0; i < s.length; i++) d[i] = s.charCodeAt(i);
  ctx.putImageData(new ImageData(d, w, h), 0, 0);
};
const jpeg = await render(jpgSrc.width, jpgSrc.height, putPixels,
  { type: 'image/jpeg', quality: 0.75, arg: Buffer.from(jpgSrc.data).toString('base64') });
save('sprite-bg-q75.jpg', jpeg);

async function decode(bytes, mime) {
  const r = await page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: img.naturalWidth, height: img.naturalHeight });
    const ctx = c.getContext('2d');
    ctx.drawImage(img, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let s = '';
    for (let i = 0; i < d.length; i += 32768) s += String.fromCharCode(...d.subarray(i, i + 32768));
    return { width: c.width, height: c.height, b64: btoa(s) };
  }, `data:${mime};base64,${bytes.toString('base64')}`);
  return { width: r.width, height: r.height, data: Buffer.from(r.b64, 'base64') };
}

const jpgExpect = {
  ...spriteExpect,
  background: BG,
  backgroundRemoved: true,
  sourceScale: JP.scale,
  sourceOffset: { x: JP.left, y: JP.top },
  notes: 'Flat blue background is removed; pattern is 24x28 with the same cells as spriteRows despite JPEG noise and the off-grid crop.',
};
add('sprite-bg-q75.jpg', 'Sprite at 9x on a flat blue background, off-grid crop, JPEG quality 75', jpgExpect);
const dec = await decode(jpeg, 'image/jpeg');
png('sprite-bg-q75.decoded.png', dec.width, dec.height, dec.data);
add('sprite-bg-q75.decoded.png', 'Chromium-decoded pixels of sprite-bg-q75.jpg, so Node tests can read the JPEG artefacts', jpgExpect);

/* ---------- (2) smooth cartoon: a round red panda style cub ---------- */
function drawCub(ctx, w, h, opaque) {
  if (opaque) { ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
  ctx.lineJoin = ctx.lineCap = 'round';
  const shape = (fill, path, line = 20) => {
    ctx.beginPath(); path(); ctx.fillStyle = fill; ctx.fill();
    if (line) { ctx.lineWidth = line; ctx.strokeStyle = '#2b1d18'; ctx.stroke(); }
  };
  const oval = (x, y, rx, ry, rot = 0) => () => ctx.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2);
  const orange = '#e0702c';
  shape(orange, () => { // tail
    ctx.moveTo(620, 700); ctx.bezierCurveTo(860, 760, 900, 520, 790, 430);
    ctx.bezierCurveTo(760, 560, 720, 600, 620, 590); ctx.closePath();
  });
  shape(orange, oval(450, 640, 230, 200));
  shape('#ffffff', oval(450, 680, 130, 130)); // belly, fully enclosed
  shape('#7a3b22', oval(335, 820, 100, 55));
  shape('#7a3b22', oval(565, 820, 100, 55));
  for (const s of [-1, 1]) {
    shape(orange, () => {
      ctx.moveTo(450 + s * 120, 200); ctx.quadraticCurveTo(450 + s * 290, 40, 450 + s * 300, 130);
      ctx.quadraticCurveTo(450 + s * 330, 240, 450 + s * 240, 320); ctx.closePath();
    });
    shape('#ffffff', oval(450 + s * 240, 170, 34, 55, s * 0.7), 0);
  }
  shape(orange, oval(450, 340, 270, 220));
  shape('#fbe6c4', oval(450, 440, 140, 95), 0);
  for (const s of [-1, 1]) {
    shape('#2b1d18', oval(450 + s * 120, 325, 48, 60), 0);
    shape('#ffffff', oval(450 + s * 120 - 16, 300, 19, 22), 0);
  }
  shape('#2b1d18', oval(450, 400, 34, 23), 0);
  shape('#d8202a', () => { // mouth
    ctx.moveTo(400, 455); ctx.quadraticCurveTo(450, 450, 500, 455);
    ctx.quadraticCurveTo(450, 535, 400, 455); ctx.closePath();
  }, 9);
}

const cartoonExpect = {
  kind: 'graphic',
  features: { outline: '#2b1d18', body: '#e0702c', belly: '#ffffff', mouth: '#d8202a', eyeHighlight: '#ffffff', muzzle: '#fbe6c4', feet: '#7a3b22' },
  notes: 'Dark outline stays connected; small red mouth and white eye highlights survive; white belly is filled with white beads, not empty.',
};
for (const [file, opaque] of [['cartoon-white.png', true], ['cartoon-transparent.png', false]]) {
  png(file, 900, 900, await render(900, 900, drawCub, { arg: opaque }));
  add(file, `Smooth anti-aliased cartoon cub, ${opaque ? 'on white' : 'transparent background'}`, {
    ...cartoonExpect,
    hasTransparency: !opaque,
    background: opaque ? '#ffffff' : null,
    backgroundRemoved: opaque,
  });
}
save('cartoon-white.webp', await render(900, 900, drawCub, { type: 'image/webp', quality: 0.85, arg: true }));
add('cartoon-white.webp', 'The white-background cartoon as lossy WebP', { ...cartoonExpect, hasTransparency: false, background: '#ffffff', backgroundRemoved: true });

/* ---------- (3) photo-like scene ---------- */
save('photo-scene.jpg', await render(1200, 800, (ctx, w, h) => {
  let seed = 12345;
  const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296;
  const grad = (y0, y1, stops) => {
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    stops.forEach((c, i) => g.addColorStop(i / (stops.length - 1), c));
    return g;
  };
  ctx.fillStyle = grad(0, 520, ['#24508f', '#7fa9d6', '#f3c69a']); ctx.fillRect(0, 0, w, h);
  const sun = ctx.createRadialGradient(860, 300, 10, 860, 300, 240);
  sun.addColorStop(0, '#fff8dc'); sun.addColorStop(0.2, '#ffd873'); sun.addColorStop(1, 'rgba(255,200,100,0)');
  ctx.fillStyle = sun; ctx.fillRect(0, 0, w, h);
  for (const [base, amp, top, bottom] of [[430, 150, '#5b6c92', '#8b93ad'], [500, 100, '#35524f', '#5f7a66']]) {
    ctx.beginPath(); ctx.moveTo(0, h);
    let y = base;
    for (let x = 0; x <= w; x += 40) { y += (rnd() - 0.5) * 60 + (base - amp / 3 - y) * 0.15; ctx.lineTo(x, y); }
    ctx.lineTo(w, h); ctx.fillStyle = grad(base - amp, base + 120, [top, bottom]); ctx.fill();
  }
  ctx.fillStyle = grad(540, h, ['#7c9a3e', '#2f4a1c']); ctx.fillRect(0, 540, w, h - 540);
  for (let i = 0; i < 6000; i++) {
    const x = rnd() * w, y = 545 + rnd() * (h - 545);
    ctx.strokeStyle = `hsl(${60 + rnd() * 50},${35 + rnd() * 30}%,${18 + rnd() * 35}%)`;
    ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + (rnd() - 0.5) * 8, y - 5 - rnd() * 14); ctx.stroke();
  }
  for (let t = 0; t < 14; t++) {
    const x = 40 + rnd() * 500, y = 530 + rnd() * 90, s = 60 + rnd() * 80;
    ctx.fillStyle = '#3f2a1c'; ctx.fillRect(x - 5, y - s * 0.2, 10, s * 0.3);
    for (let i = 0; i < 260; i++) {
      const f = rnd(), dx = (rnd() - 0.5) * s * 0.8 * (1 - f);
      ctx.fillStyle = `hsl(${110 + rnd() * 40},40%,${12 + rnd() * 22}%)`;
      ctx.beginPath(); ctx.arc(x + dx, y - s * 0.2 - f * s, 3 + rnd() * 5, 0, 7); ctx.fill();
    }
  }
  const img = ctx.getImageData(0, 0, w, h);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (rnd() - 0.5) * 18;
    for (let c = 0; c < 3; c++) img.data[i + c] += n;
  }
  ctx.putImageData(img, 0, 0);
}, { type: 'image/jpeg', quality: 0.8 }));
add('photo-scene.jpg', 'Photo-like landscape with gradients, texture and noise, 1200x800', {
  kind: 'photo', background: null, backgroundRemoved: false, pixelGrid: null, aspect: 1.5,
  notes: 'Nothing removed or trimmed; pattern keeps 3:2 and uses no more than maxColors.',
});

/* ---------- (4) thin-line icon: a teapot ---------- */
png('icon-thin-line.png', 512, 512, await render(512, 512, (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = '#111111'; ctx.lineWidth = 9; ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.ellipse(250, 300, 140, 115, 0, 0, Math.PI * 2); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(370, 240); ctx.bezierCurveTo(475, 230, 470, 385, 375, 365); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(120, 260); ctx.lineTo(48, 190); ctx.lineTo(72, 174); ctx.lineTo(150, 222); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(185, 190); ctx.quadraticCurveTo(250, 140, 315, 190); ctx.stroke();
  ctx.beginPath(); ctx.arc(250, 148, 18, 0, Math.PI * 2); ctx.stroke();
}));
add('icon-thin-line.png', 'Thin black line icon (9px stroke on 512px) on white', {
  kind: 'graphic', background: '#ffffff', backgroundRemoved: true, maxBeadColors: 2,
  notes: 'Lines stay visible and connected at about 50 beads; interior white may be empty or white, but the outline must not vanish.',
});

/* ---------- (5) badge with two near-identical greys ---------- */
png('logo-two-greys.png', 600, 320, await render(600, 320, (ctx, w, h) => {
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h);
  ctx.beginPath(); ctx.roundRect(30, 30, 540, 260, 60); ctx.save(); ctx.clip();
  ctx.fillStyle = '#8a8a8a'; ctx.fillRect(0, 0, 300, h);
  ctx.fillStyle = '#8d8d8d'; ctx.fillRect(300, 0, 300, h);
  ctx.restore();
  ctx.fillStyle = '#14285a'; ctx.font = 'bold 150px sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillText('BEAD', 300, 168);
}));
add('logo-two-greys.png', 'Rounded badge split into greys #8a8a8a and #8d8d8d with navy lettering', {
  kind: 'graphic', background: '#ffffff', backgroundRemoved: true, mergedGreys: ['#8a8a8a', '#8d8d8d'], maxBeadColors: 3,
  notes: 'Both greys map to one bead colour; the word BEAD stays readable.',
});

/* ---------- (6) soft glow and drop shadow ---------- */
const glow = makeImage(400, 400, (x, y) => {
  const d = Math.hypot(x - 185, y - 185);
  if (d <= 100) return [62, 120, 214, 255];
  const halo = d < 170 ? 0.8 * (1 - (d - 100) / 70) ** 1.6 : 0;
  const sd = Math.hypot(x - 230, y - 235);
  const shadow = sd < 140 ? 0.55 * Math.min(1, (140 - sd) / 60) : 0;
  const a = halo + shadow * (1 - halo);
  if (a <= 0) return [0, 0, 0, 0];
  const mix = (c) => Math.round((c * halo) / a);
  return [mix(255), mix(214), mix(90), Math.round(a * 255)];
});
png('soft-glow.png', 400, 400, glow.data);
add('soft-glow.png', 'Solid blue disc with a semi-transparent yellow glow and black drop shadow', {
  hasTransparency: true, solidColor: '#3e78d6',
  notes: 'Faint alpha becomes empty pegs, with no dark or white fringe ring; disc stays one solid colour.',
});

/* ---------- (7) EXIF orientation 6 ---------- */
function withOrientation(bytes, value) {
  const tiff = Buffer.from([0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const head = Buffer.from([0xff, 0xe1, 0, body.length + 2]);
  return Buffer.concat([bytes.subarray(0, 2), head, body, bytes.subarray(2)]);
}
const exif = withOrientation(await render(600, 400, (ctx) => {
  ctx.translate(0, 400); ctx.rotate(-Math.PI / 2); // store sideways; orientation 6 turns it upright
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, 400, 600);
  ctx.fillStyle = '#d8202a'; // red arrow head, pointing up
  ctx.beginPath(); ctx.moveTo(200, 50); ctx.lineTo(350, 250); ctx.lineTo(50, 250); ctx.fill();
  ctx.fillStyle = '#1f5fbf'; ctx.fillRect(150, 250, 100, 300);
  ctx.fillStyle = '#20a050'; ctx.fillRect(40, 480, 80, 70); // bottom-left marker
}, { type: 'image/jpeg', quality: 0.9 }), 6);
save('exif-orientation-6.jpg', exif);
add('exif-orientation-6.jpg', 'JPEG stored sideways (600x400) with EXIF orientation 6', {
  storedSize: { width: 600, height: 400 }, displaySize: { width: 400, height: 600 },
  notes: 'Upright: red arrow head at top pointing up, blue stem below, green square bottom-left. Pattern is taller than wide.',
});

/* ---------- (8) edge cases ---------- */
png('edge-1x1.png', 1, 1, makeImage(1, 1, () => [200, 40, 40, 255]).data);
add('edge-1x1.png', 'Single red pixel', { noThrow: true, minSize: { width: 1, height: 1 } });
png('edge-transparent.png', 64, 64, makeImage(64, 64, () => [0, 0, 0, 0]).data);
add('edge-transparent.png', 'Fully transparent 64x64', { noThrow: true, totalBeads: 0, hasTransparency: true });
png('edge-single-colour.png', 64, 64, makeImage(64, 64, () => [46, 139, 87, 255]).data);
add('edge-single-colour.png', 'Solid #2e8b57 64x64', {
  noThrow: true,
  notes: 'At most one bead colour. With background "keep" every peg is filled; "auto" must not throw whether it keeps or removes the flat fill.',
});
const bands = ['#d8202a', '#e0702c', '#f2c700', '#20a050', '#1f5fbf', '#6a3d9a', '#1c1a24', '#f08fa8', '#7a3b22', '#8a8a8a'];
png('edge-strip-2000x20.png', 2000, 20, makeImage(2000, 20, (x) => [...rgb(bands[Math.floor(x / 200)]), 255]).data);
add('edge-strip-2000x20.png', 'Extreme aspect ratio: ten 200px colour bands', {
  noThrow: true, aspect: 100, maxSize: 400, minSize: { width: 1, height: 1 },
  notes: 'Output at least 1 bead high and at most 400 wide; bands stay in order.',
});

/* ---------- (9) SVG with only a viewBox ---------- */
save('viewbox-only.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80">
  <path d="M10 56 H110 L94 72 H28 Z" fill="#7a3b22" stroke="#1c1a24" stroke-width="3" stroke-linejoin="round"/>
  <path d="M60 8 V52 H22 Z" fill="#d8202a" stroke="#1c1a24" stroke-width="3" stroke-linejoin="round"/>
  <path d="M66 18 V52 H96 Z" fill="#f2c700" stroke="#1c1a24" stroke-width="3" stroke-linejoin="round"/>
  <path d="M4 77 q7 -5 14 0 t14 0 t14 0 t14 0 t14 0 t14 0 t14 0 t14 0" fill="none" stroke="#1f5fbf" stroke-width="3"/>
</svg>
`);
add('viewbox-only.svg', 'Sailboat SVG with a viewBox (120x80) and no width or height', {
  aspect: 1.5, hasTransparency: true,
  notes: 'Loads at a usable resolution with 3:2 aspect; red and yellow sails, brown hull, blue wave.',
});

await browser.close();

writeFileSync(join(OUT, 'manifest.json'),
  JSON.stringify({ generator: 'scripts/make-fixtures.mjs', spriteColors: COLORS, spriteRows: sprite, fixtures: manifest }, null, 2) + '\n');

let total = 0;
for (const f of readdirSync(OUT)) {
  const size = statSync(join(OUT, f)).size;
  total += size;
  console.log(String(size).padStart(8), f);
}
console.log(String(total).padStart(8), 'total');
if (total > 3 * 1024 * 1024) throw new Error('fixtures exceed 3MB');
