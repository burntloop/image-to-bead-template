import test from 'node:test';
import assert from 'node:assert/strict';
import { convertImage } from '../src/convert.js';
import { colourName, similarBeads, uniqueNames } from '../src/describe.js';
import { getPalette } from '../src/palettes.js';
import { buildPatternPdf } from '../src/pdf.js';
import { fixture, gap, manifest, paint } from './helpers.js';

function checkPattern(p) {
  const seen = p.colors.map(() => 0);
  for (const c of p.cells) if (c >= 0) seen[c]++;
  assert.deepEqual(p.colors.map((c) => c.count), seen);
  assert.equal(p.totalBeads, seen.reduce((a, b) => a + b, 0));
  assert.equal(new Set(p.colors.map((c) => c.name)).size, p.colors.length, 'names are unique');
  assert.equal(new Set(p.colors.map((c) => c.hex)).size, p.colors.length);
  for (const c of p.colors) {
    assert.match(c.hex, /^#[0-9a-f]{6}$/);
    assert.equal(c.code, c.hex);
    assert.equal(typeof c.note, 'string');
  }
  for (const a of p.colors) for (const b of p.colors) if (a !== b) assert.ok(gap(a.hex, b.hex) >= 5.5, `${a.hex} and ${b.hex} look alike`);
}

test('pixel art keeps its exact cells and its exact colours', () => {
  const { spriteRows: rows, spriteColors } = manifest;
  for (const name of ['sprite-1x.png', 'sprite-13x.png', 'sprite-7.4x.png', 'sprite-bg-q75.decoded.png']) {
    const p = convertImage(fixture(name), { colors: 'image' });
    checkPattern(p);
    assert.deepEqual([p.width, p.height], [rows[0].length, rows.length]);
    assert.equal(p.colors.length, 8);
    const slack = name.includes('q75') ? 2.5 : 0.5;
    rows.forEach((row, y) => [...row].forEach((ch, x) => {
      const c = p.cells[y * p.width + x];
      if (ch === '.') assert.equal(c, -1);
      else assert.ok(gap(p.colors[c].hex, spriteColors[ch]) < slack, `${name} ${x},${y}`);
    }));
  }
});

test('a smooth cartoon gives back the flat colours it was drawn with', () => {
  const { features } = manifest.fixtures.find((f) => f.file === 'cartoon-white.png').expect;
  for (const size of [29, 50, 80]) {
    const p = convertImage(fixture('cartoon-white.png'), { colors: 'image', width: size, height: size });
    checkPattern(p);
    for (const [part, hex] of Object.entries(features)) assert.ok(p.colors.some((c) => gap(c.hex, hex) < 1.5), `${part} ${hex} at ${size}`);
    assert.ok(p.colors.length <= 8, `${p.colors.length} colours at ${size}`);
  }
});

test('near-identical greys become one colour', () => {
  const p = convertImage(fixture('logo-two-greys.png'), { colors: 'image' });
  checkPattern(p);
  assert.equal(p.colors.length, 2);
});

test('a gradient turns into clearly different steps, within the limit', () => {
  const sky = paint(300, 200, (x, y) => ({ r: 40 + y * 0.9, g: 90 + y * 0.7, b: 180 + y * 0.3 }));
  for (const maxColors of [1, 3, 8, 30]) {
    const p = convertImage(sky, { colors: 'image', maxColors, width: 60, background: 'keep' });
    checkPattern(p);
    assert.ok(p.colors.length <= maxColors);
  }
});

test('a colour that is not wanted goes to the nearest one left; the rest stays put', () => {
  const image = fixture('cartoon-transparent.png');
  const before = convertImage(image, { colors: 'image' });
  const cream = before.colors.find((c) => gap(c.hex, '#fbe6c4') < 2);
  const after = convertImage(image, { colors: 'image', exclude: [cream.hex] });
  checkPattern(after);
  const hexAt = (p, i) => (p.cells[i] < 0 ? null : p.colors[p.cells[i]].hex);
  for (let i = 0; i < before.cells.length; i++) {
    const was = hexAt(before, i);
    assert.equal(hexAt(after, i), was === cream.hex ? '#ffffff' : was);
  }
  const none = convertImage(image, { colors: 'image', exclude: before.colors.map((c) => c.hex) });
  assert.equal(none.totalBeads, before.totalBeads);
});

test('odd pictures and settings do not throw', () => {
  for (const name of ['edge-1x1.png', 'edge-transparent.png', 'edge-single-colour.png', 'edge-strip-2000x20.png']) {
    for (const extra of [{}, { dither: true }, { maxColors: 1 }, { saturation: 100, brightness: -60, contrast: 80 }, { width: 400 }, { background: 'keep', sampling: 'smooth' }]) {
      checkPattern(convertImage(fixture(name), { colors: 'image', ...extra }));
    }
  }
});

test('everyday names', () => {
  const expected = {
    '#ffffff': 'White', '#000000': 'Black', '#808080': 'Gray', '#c8c8c8': 'Light gray', '#5a5a5a': 'Dark gray', '#faf6ea': 'Ivory',
    '#1b2a49': 'Navy', '#05808a': 'Dark teal', '#00a3ab': 'Teal', '#ff0000': 'Red', '#8b0000': 'Dark red', '#ffc0cb': 'Light pink',
    '#ff69b4': 'Bright pink', '#8b5a2b': 'Brown', '#4a2f20': 'Dark brown', '#c9a385': 'Tan', '#f1c9ae': 'Light peach', '#f58220': 'Orange',
    '#ffe000': 'Yellow', '#2f9e44': 'Green', '#1f5f33': 'Dark green', '#a5d532': 'Lime green', '#87ceeb': 'Sky blue', '#1f6fd0': 'Blue',
    '#800080': 'Purple', '#c9b0e0': 'Lilac', '#808000': 'Olive', '#40e0d0': 'Turquoise', '#f7edcf': 'Cream', '#800020': 'Maroon',
  };
  for (const [hex, name] of Object.entries(expected)) assert.equal(colourName(hex), name, hex);
});

test('colours that share a name are told apart in words', () => {
  const names = uniqueNames(['#1f6fd0', '#1f6fd0', '#05808a', '#0b8b95', '#04747d', '#808080', '#7a7a7a']);
  assert.equal(new Set(names).size, names.length, names.join());
});

test('the bead named as similar comes in the size of the board', () => {
  const at = (beadSize) => convertImage(paint(40, 40, () => '#c8342f'), { colors: 'image', beadSize }).colors[0].note;
  assert.equal(at('mini'), 'Similar to Artkal C Tall Poppy C05'); // Perler Mini has no Tomato
  assert.equal(at('standard'), 'Similar to Perler Tomato 80-15211, Artkal S Tall Poppy S05');
  assert.equal(at(undefined), at('mini'));
  for (const hex of ['#05808a', '#f28fb8', '#ffe3d3', '#2b1d18', '#e0702c']) assert.doesNotMatch(similarBeads(hex, 'standard'), /Mard|Artkal C|Perler Mini/);
  for (const { code, name, hex } of getPalette('perler_mini').colors) {
    assert.ok(similarBeads(hex, 'mini').startsWith(`Similar to Perler Mini ${name} ${code}`), name);
  }
});

test('real beads are only mentioned when they are close', () => {
  assert.match(similarBeads('#05808a', 'standard'), /^Similar to Perler Teal 80-15218/);
  assert.match(similarBeads('#c9a385', 'standard'), /Perler Fawn 80-15205/);
  assert.equal(similarBeads('#00ffff'), '');
  assert.equal(similarBeads('#05808a', 'mini'), '');
});

test('the PDF shows the hint under the colour', () => {
  const pattern = {
    width: 2, height: 1, cells: Int16Array.of(0, 1), totalBeads: 2, info: {},
    colors: [
      { code: '#05808a', name: 'Dark teal', hex: '#05808a', count: 1, note: 'Similar to Perler Teal 80-15218' },
      { code: '#00ffff', name: 'Cyan', hex: '#00ffff', count: 1, note: '' },
    ],
  };
  const doc = buildPatternPdf({ pattern, title: 'Hints', boardId: 'mini', brand: '', paper: 'letter' });
  const page = doc.internal.pages[3].join('\n');
  assert.ok(page.includes('Similar to Perler Teal 80-15218'));
  assert.ok(page.includes('Dark teal \\(#05808a\\) - 1'));
  assert.equal(page.match(/Similar/g).length, 1);
});
