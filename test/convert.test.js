import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImage, convertImage } from '../src/convert.js';
import { ciede2000, hexToRgb, linearToCielab, linearToSrgb, oklabToLinear, rgbToHex, rgbToOklab, srgbToLinear } from '../src/color.js';
import { fixture, manifest, paint, paintSmooth } from './helpers.js';

// A small made-up bead range, so these tests don't move when the real colour lists do.
const COLORS = Object.entries({
  White: '#f1f1ef', Cream: '#ece3c4', 'Light Grey': '#b9bcbc', Grey: '#8b8e90', 'Dark Grey': '#54585c', Black: '#2c2c30',
  Red: '#c1343a', Rose: '#e58fa4', Orange: '#e57a34', Yellow: '#f3d03c', Sand: '#e2bd98', Tan: '#c79c78', Brown: '#7b5137',
  'Dark Brown': '#3f2b27', Lime: '#a9cf52', Green: '#56a84c', 'Dark Green': '#2c6b45', Sky: '#86c5e2', Blue: '#2f73b8', Navy: '#28406e',
  Lilac: '#a995c9', Purple: '#5a4192',
}).map(([name, hex], i) => ({ code: 'T' + (i + 1), name, hex }));

const nameAt = (p, x, y) => {
  const c = p.cells[y * p.width + x];
  return c < 0 ? null : p.colors[c].name;
};
const count = (p, name) => p.colors.find((c) => c.name === name)?.count ?? 0;

function checkPattern(p) {
  assert.ok(p.width >= 1 && p.width <= 400 && p.height >= 1 && p.height <= 400, `size ${p.width}x${p.height}`);
  assert.equal(p.cells.length, p.width * p.height);
  assert.ok(p.cells instanceof Int16Array);
  const seen = p.colors.map(() => 0);
  for (const c of p.cells) {
    assert.ok(c >= -1 && c < p.colors.length);
    if (c >= 0) seen[c]++;
  }
  assert.deepEqual(p.colors.map((c) => c.count), seen);
  assert.deepEqual([...seen].sort((a, b) => b - a), seen);
  assert.ok(seen.every((n) => n > 0));
  assert.equal(p.totalBeads, seen.reduce((a, b) => a + b, 0));
}

// Every drawn letter must become exactly one bead colour, different letters different colours, "." empty.
function matchesRows(p, rows) {
  assert.deepEqual([p.width, p.height], [rows[0].length, rows.length]);
  const bead = new Map();
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    const got = nameAt(p, x, y);
    if (ch === '.') return assert.equal(got, null, `peg ${x},${y} should be empty`);
    if (!bead.has(ch)) bead.set(ch, got);
    assert.equal(got, bead.get(ch), `peg ${x},${y}`);
  }));
  assert.ok(![...bead.values()].includes(null));
  assert.equal(new Set(bead.values()).size, bead.size);
}

// Cells of one colour that hang together, counting diagonal steps.
function patches(p, name) {
  const on = new Set();
  for (let i = 0; i < p.cells.length; i++) if (nameAt(p, i % p.width, Math.floor(i / p.width)) === name) on.add(i);
  const sizes = [];
  while (on.size) {
    const todo = [on.values().next().value];
    on.delete(todo[0]);
    let n = 0;
    while (todo.length) {
      const i = todo.pop();
      n++;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const j = i + dy * p.width + dx;
          if ((i % p.width) + dx < 0 || (i % p.width) + dx >= p.width || !on.has(j)) continue;
          on.delete(j);
          todo.push(j);
        }
      }
    }
    sizes.push(n);
  }
  return sizes.sort((a, b) => b - a);
}

test('colour maths: round trips and published CIEDE2000 pairs', () => {
  for (const hex of ['#000000', '#ffffff', '#c1343a', '#2f73b8', '#808080']) {
    const { r, g, b } = hexToRgb(hex);
    const [R, G, B] = oklabToLinear(...rgbToOklab(r, g, b)).map(linearToSrgb);
    assert.equal(rgbToHex({ r: R, g: G, b: B }), hex);
  }
  assert.deepEqual(hexToRgb('#fA0'), { r: 255, g: 170, b: 0 });
  const white = linearToCielab(srgbToLinear(255), srgbToLinear(255), srgbToLinear(255));
  assert.ok(Math.abs(white[0] - 100) < 0.01 && Math.abs(white[1]) < 0.02 && Math.abs(white[2]) < 0.02);
  // From Sharma, Wu and Dalal's test data.
  for (const [a, b, want] of [
    [[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
    [[50, 2.5, 0], [50, 3.1736, 0.5854], 1.0],
    [[60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644],
    [[2.0776, 0.0795, -1.135], [0.9033, -0.0636, -0.5514], 0.9082],
  ]) {
    assert.ok(Math.abs(ciede2000(a, b) - want) < 1e-4);
    assert.ok(Math.abs(ciede2000(b, a) - want) < 1e-4);
  }
});

test('pixel art comes back bead for pixel, whatever it was scaled to', () => {
  for (const name of ['sprite-1x.png', 'sprite-13x.png', 'sprite-7.4x.png']) {
    const image = fixture(name);
    const info = analyzeImage(image);
    assert.equal(info.kind, 'pixel-art', name);
    assert.deepEqual(info.suggested, { width: 24, height: 28 }, name);
    assert.equal(info.hasTransparency, true);
    const p = convertImage(image, { colors: COLORS });
    checkPattern(p);
    matchesRows(p, manifest.spriteRows);
  }
});

test('JPEG pixel art, cropped off the grid, on a flat background', () => {
  const image = fixture('sprite-bg-q75.decoded.png');
  const info = analyzeImage(image);
  assert.equal(info.kind, 'pixel-art');
  assert.ok(Math.abs(info.pixelGrid.cell - 9) < 0.05);
  const p = convertImage(image, { colors: COLORS });
  assert.equal(p.info.backgroundRemoved, true);
  matchesRows(p, manifest.spriteRows);
});

test('pixel art stretched a little in one direction', () => {
  const rows = manifest.spriteRows;
  const image = paint(24 * 9, 28 * 8, (x, y) => manifest.spriteColors[rows[Math.floor(y / 8)][Math.floor(x / 9)]]);
  matchesRows(convertImage(image, { colors: COLORS }), rows);
});

test('smooth pictures and simple shapes are not mistaken for pixel art', () => {
  for (const name of ['cartoon-white.png', 'icon-thin-line.png', 'logo-two-greys.png', 'edge-strip-2000x20.png']) {
    assert.equal(analyzeImage(fixture(name)).kind, 'graphic', name);
  }
  const flag = paint(300, 200, (x) => (x < 100 ? '#c1343a' : x < 200 ? '#f1f1ef' : '#2f73b8'));
  assert.equal(analyzeImage(flag).pixelGrid, null);
});

test('smooth cartoon: outline in one piece, small features kept, white belly filled', () => {
  for (const name of ['cartoon-white.png', 'cartoon-transparent.png']) {
    for (const width of [40, 45, 50, 58, 80]) {
      const p = convertImage(fixture(name), { colors: COLORS, width });
      checkPattern(p);
      assert.equal(p.width, width);
      const outline = patches(p, 'Dark Brown');
      const total = outline.reduce((a, b) => a + b, 0);
      assert.ok(outline[0] > total * 0.75, `${name} at ${width}: outline pieces ${outline}`);
      assert.ok(count(p, 'Red') >= 2, `${name} at ${width}: mouth`);
      assert.ok(count(p, 'White') > p.totalBeads * 0.05, 'belly');
      const highlights = patches(p, 'White').filter((n) => n <= p.totalBeads * 0.007);
      assert.ok(highlights.length >= 2, `${name} at ${width}: eye highlights, white patches ${patches(p, 'White')}`);
    }
  }
  assert.equal(convertImage(fixture('cartoon-white.png'), { colors: COLORS }).info.backgroundRemoved, true);
});

test('small distinct features survive a tight colour limit', () => {
  const p = convertImage(fixture('cartoon-white.png'), { colors: COLORS, width: 60, maxColors: 6 });
  assert.ok(p.colors.length <= 6);
  assert.ok(count(p, 'Red') >= 2);
  // A six-bead red mouth on four big blue-ish areas that would happily use every slot.
  const image = paint(40, 40, (x, y) => (x >= 9 && x < 12 && y >= 12 && y < 14 ? '#d02030' : ['#2f73b8', '#28406e', '#86c5e2', '#a995c9'][(Math.floor(x / 10) + Math.floor(y / 10)) % 4]));
  const q = convertImage(image, { colors: COLORS, maxColors: 4 });
  assert.equal(count(q, 'Red'), 6);
});

test('thin lines stay visible and joined up', () => {
  const p = convertImage(fixture('icon-thin-line.png'), { colors: COLORS, width: 50 });
  const lines = patches(p, 'Black');
  assert.ok(lines[0] >= 120 && lines[0] >= lines.reduce((a, b) => a + b, 0) * 0.95, `pieces ${lines}`);
  assert.ok(p.colors.length <= 2);

  // A box whose thin border falls exactly on the seams between beads, the worst case for coverage.
  for (const shift of [0, 3, 5, 8]) {
    const edge = (v) => Math.abs(v - 100 - shift) < 1.8 || Math.abs(v - 300 - shift) < 1.8;
    const inside = (v) => v > 98 + shift && v < 302 + shift;
    const box = paintSmooth(400, 400, (x, y) => ((edge(x) && inside(y)) || (edge(y) && inside(x)) ? '#1c1c20' : '#f3d03c'));
    const q = convertImage(box, { colors: COLORS, width: 40, background: 'keep' });
    const ring = patches(q, 'Black');
    assert.equal(ring.length, 1, `shift ${shift}: ${ring}`);
    assert.ok(ring[0] >= 72 && ring[0] <= 92, `shift ${shift}: ${ring}`);
  }
});

test('touching shades that share a nearest bead are kept apart', () => {
  const image = paintSmooth(300, 300, (x, y) => {
    const d = Math.hypot(x - 150, y - 150);
    return d < 60 ? '#000000' : d < 130 ? '#3c3c3c' : null;
  });
  const p = convertImage(image, { colors: COLORS, width: 30 });
  assert.equal(p.colors.length, 2);
  assert.equal(nameAt(p, 15, 15), 'Black');
});

test('near-identical flat colours use one bead', () => {
  const p = convertImage(fixture('logo-two-greys.png'), { colors: COLORS });
  assert.equal(p.colors.filter((c) => c.name.includes('Grey')).length, 1);
  assert.ok(p.colors.length <= 3);
});

test('glows and shadows are dropped, without a fringe', () => {
  const p = convertImage(fixture('soft-glow.png'), { colors: COLORS });
  assert.deepEqual(p.colors.map((c) => c.name), ['Blue']);
  // The same on an opaque white background.
  const image = paint(400, 400, (x, y) => {
    if (Math.hypot(x - 200, y - 160) < 100) return '#2f73b8';
    const s = Math.round(255 - 70 * Math.max(0, 1 - Math.hypot((x - 200) / 2, y - 290) / 60));
    return rgbToHex({ r: s, g: s, b: s });
  });
  assert.deepEqual(convertImage(image, { colors: COLORS }).colors.map((c) => c.name), ['Blue']);
});

test('no pale or dark fringe where the background was cut away', () => {
  for (const [bg, ink] of [['#ffffff', '#c1343a'], ['#101010', '#f3d03c'], ['#86c5e2', '#e57a34']]) {
    const image = paintSmooth(300, 300, (x, y) => (Math.hypot(x - 150, y - 150) < 110 ? ink : bg));
    for (const sampling of ['crisp', 'smooth']) {
      const p = convertImage(image, { colors: COLORS, width: 37, sampling });
      assert.equal(p.info.backgroundRemoved, true);
      assert.equal(p.colors.length, 1, `${bg} ${sampling}: ${p.colors.map((c) => c.name)}`);
    }
  }
});

test('background: only the outside goes, and the option is obeyed', () => {
  const ring = paintSmooth(300, 300, (x, y) => {
    const d = Math.hypot(x - 150, y - 150);
    return d > 90 && d < 110 ? '#1c1c20' : '#ffffff';
  });
  const auto = convertImage(ring, { colors: COLORS, width: 40 });
  assert.equal(nameAt(auto, 0, 0), null);
  assert.equal(nameAt(auto, 20, 20), 'White');
  assert.equal(convertImage(ring, { colors: COLORS, width: 40, background: 'keep' }).totalBeads, 1600);
  // Untrimmed, the ring keeps its margin.
  assert.equal(nameAt(convertImage(ring, { colors: COLORS, width: 40, trim: false }), 20, 2), null);

  const sky = paint(300, 200, (x, y) => rgbToHex({ r: 60 + (x % 7) * 9, g: 90 + y / 2, b: 250 - y }));
  assert.equal(analyzeImage(sky).background, null);
  assert.equal(convertImage(sky, { colors: COLORS }).info.backgroundRemoved, false);
});

test('fake transparency checkerboard counts as background', () => {
  const image = paint(400, 400, (x, y) => {
    if (Math.hypot(x - 200, y - 200) < 120) return '#e57a34';
    return (Math.floor(x / 10) + Math.floor(y / 10)) % 2 ? '#ffffff' : '#cccccc';
  });
  const p = convertImage(image, { colors: COLORS });
  assert.equal(p.info.backgroundRemoved, true);
  assert.deepEqual(p.colors.map((c) => c.name), ['Orange']);
});

test('sizes: one side keeps the shape, both fit inside, everything is capped', () => {
  const image = paint(200, 100, (x, y) => ((x * 3 + y) % 50 < 25 ? '#c1343a' : '#2f73b8'));
  const size = (o) => {
    const p = convertImage(image, { colors: COLORS, ...o });
    checkPattern(p);
    return [p.width, p.height];
  };
  assert.deepEqual(size({ width: 40 }), [40, 20]);
  assert.deepEqual(size({ height: 40 }), [80, 40]);
  assert.deepEqual(size({ width: 50, height: 50 }), [50, 25]);
  assert.deepEqual(size({ height: 1000 }), [400, 200]);
  assert.deepEqual(size({ width: 1 }), [1, 1]);
});

test('averaging happens in linear light', () => {
  // Fine black and white stripes look like 50% light, which is #bcbcbc, not #808080.
  const image = paint(300, 300, (x) => (x % 2 ? '#ffffff' : '#000000'));
  const p = convertImage(image, { colors: COLORS, width: 30, sampling: 'smooth', background: 'keep' });
  assert.equal(p.colors[0].name, 'Light Grey');
});

test('photo-like pictures: no trimming, colour limit held, sliders do something', () => {
  const image = paint(360, 240, (x, y) => {
    const n = ((x * 7919 + y * 104729) % 23) - 11;
    return rgbToHex({ r: Math.round(60 + x / 2.4 + n), g: Math.round(80 + y / 2 + n), b: Math.round(200 - x / 3 + n) });
  });
  const info = analyzeImage(image);
  assert.equal(info.kind, 'photo');
  assert.equal(info.background, null);
  const p = convertImage(image, { colors: COLORS, width: 60, maxColors: 8 });
  checkPattern(p);
  assert.deepEqual([p.width, p.height, p.totalBeads, p.info.sampling], [60, 40, 2400, 'smooth']);
  assert.ok(p.colors.length <= 8);
  const light = (q) => q.colors.reduce((s, c) => { const { r, g, b } = hexToRgb(c.hex); return s + c.count * rgbToOklab(r, g, b)[0]; }, 0) / q.totalBeads;
  assert.ok(light(convertImage(image, { colors: COLORS, width: 60, brightness: 60 })) > light(p) + 0.05);
  const grey = convertImage(image, { colors: COLORS, width: 60, saturation: -100 });
  assert.ok(grey.colors.every((c) => /Grey|White|Black/.test(c.name)), grey.colors.map((c) => c.name).join());
  const dithered = convertImage(image, { colors: COLORS, width: 60, dither: true });
  checkPattern(dithered);
  assert.notDeepEqual(dithered.cells, p.cells);
  // More cleanup means fewer lone beads.
  const lone = (q) => q.colors.reduce((s, c) => s + patches(q, c.name).filter((n) => n === 1).length, 0);
  assert.ok(lone(convertImage(image, { colors: COLORS, width: 60, cleanup: 3 })) <= lone(convertImage(image, { colors: COLORS, width: 60, cleanup: 0 })));
});

test('odd inputs never throw and give the same answer twice', () => {
  const kinds = {
    solid: () => '#c1343a',
    clear: () => null,
    stripes: (x) => (x % 7 < 3 ? '#000000' : '#ffffff'),
    mixed: (x, y) => ((x * 31 + y * 17) % 5 ? rgbToHex({ r: (x * 53) % 256, g: (y * 97) % 256, b: ((x + y) * 29) % 256 }) : null),
  };
  for (const [w, h] of [[1, 1], [1, 2], [3, 3], [1, 300], [300, 1], [900, 5], [17, 40], [64, 64]]) {
    for (const at of Object.values(kinds)) {
      const image = paint(w, h, at);
      analyzeImage(image);
      for (const o of [{}, { width: 20 }, { width: 30, height: 30, maxColors: 1 }, { width: 25, sampling: 'crisp', cleanup: 3 }, { height: 9, dither: true, background: 'remove', backgroundTolerance: 100, trim: false }]) {
        const p = convertImage(image, { colors: COLORS, ...o });
        checkPattern(p);
        assert.ok(p.colors.length <= (o.maxColors ?? 16));
        assert.deepEqual(convertImage({ ...image }, { colors: COLORS, ...o }), p);
      }
    }
  }
  for (const name of ['edge-1x1.png', 'edge-transparent.png', 'edge-single-colour.png', 'edge-strip-2000x20.png']) checkPattern(convertImage(fixture(name), { colors: COLORS }));
  assert.equal(convertImage(fixture('edge-transparent.png'), { colors: COLORS }).totalBeads, 0);
  assert.throws(() => convertImage(paint(4, 4, () => '#ffffff'), { colors: [] }), /bead colour/);
});
