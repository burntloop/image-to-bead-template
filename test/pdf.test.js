import test from 'node:test';
import assert from 'node:assert/strict';
import { inflateSync } from 'node:zlib';
import { encode } from 'fast-png';
import { buildPatternPdf } from '../src/pdf.js';
import { BOARDS, layoutBoards } from '../src/boards.js';

// ---- original synthetic patterns -------------------------------------------------------------

function makePattern(width, height, colorCount, pick) {
  const cells = new Int16Array(width * height).fill(-1);
  const counts = new Array(colorCount).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = pick(x, y);
      cells[y * width + x] = c;
      if (c >= 0) counts[c]++;
    }
  }
  const hexFor = (i) => `#${((i * 2654435761 + 0x1234567) >>> 8 & 0xffffff).toString(16).padStart(6, '0')}`;
  return {
    width, height, cells,
    totalBeads: counts.reduce((a, b) => a + b, 0),
    colors: counts.map((count, i) => ({ code: `T${100 + i}`, name: `Shade ${i + 1}`, hex: hexFor(i), count })),
    info: {},
  };
}

/** Diagonal stripes inside an ellipse: every colour on every board, with empty corners. */
const stripes = (w, h, n) => makePattern(w, h, n, (x, y) => (
  Math.hypot((x + 0.5) / w - 0.5, (y + 0.5) / h - 0.5) < 0.52 ? (x * 3 + y * 5) % n : -1));

// ---- a small reader for the finished PDF bytes ------------------------------------------------

function readPdf(doc) {
  const bytes = Buffer.from(doc.output('arraybuffer'));
  const raw = bytes.toString('latin1');
  const pages = [];
  for (const m of raw.matchAll(/\/Type \/Page\b(?!s)[\s\S]*?endobj/g)) {
    const box = m[0].match(/\/MediaBox \[([^\]]+)\]/)[1].trim().split(/\s+/).map(Number);
    const id = m[0].match(/\/Contents (\d+) 0 R/)[1];
    const at = raw.search(new RegExp(`(^|\\n)${id} 0 obj`));
    const length = Number(raw.slice(at).match(/\/Length (\d+)/)[1]);
    const start = raw.indexOf('stream\n', at) + 7;
    const content = inflateSync(bytes.subarray(start, start + length)).toString('latin1');
    pages.push(parseContent(content, box[2], box[3]));
  }
  return { size: bytes.length, raw, pages };
}

const measure = buildPatternPdf({ pattern: stripes(1, 1, 1), title: 'x', boardId: 'mini' });
function widthOf(text, size, bold) {
  measure.setFont('helvetica', bold ? 'bold' : 'normal');
  return [...text].reduce((sum, ch) => sum + measure.getStringUnitWidth(ch), 0) * size;
}

/** Text, filled rectangles and every drawn coordinate, converted to points from the top-left. */
function parseContent(content, width, height) {
  const texts = [];
  const fills = [];
  const points = [];
  let args = [];
  let fill = [0, 0, 0];
  let font = '';
  let size = 0;
  let pos = [0, 0];
  let rect = null;
  for (const [token] of content.matchAll(/\((?:\\[\s\S]|[^\\)])*\)|\[[^\]]*\]|[^\s()[\]]+/g)) {
    if (/^[-+.\d]/.test(token) || /^[([/]/.test(token)) { args.push(token); continue; }
    const n = args.map(Number);
    if (token === 'g') fill = [n[0], n[0], n[0]];
    else if (token === 'rg') fill = n;
    else if (token === 'BT') pos = [0, 0];
    else if (token === 'Tf') { font = args[0]; size = n[1]; }
    else if (token === 'Td') pos = [pos[0] + n[0], pos[1] + n[1]];
    else if (token === 'Tj') {
      const text = args[0].slice(1, -1).replace(/\\([\s\S])/g, '$1');
      texts.push({ text, x: pos[0], y: height - pos[1], size, font, color: fill });
    } else if (token === 'm' || token === 'l') points.push([n[0], height - n[1]]);
    else if (token === 'c') points.push([n[4], height - n[5]]);
    else if (token === 're') {
      rect = { x: n[0], y: height - Math.max(n[1], n[1] + n[3]), w: n[2], h: Math.abs(n[3]) };
      points.push([rect.x, rect.y], [rect.x + rect.w, rect.y + rect.h]);
    } else if (/^(f|f\*|B|B\*)$/.test(token) && rect) { fills.push({ ...rect, color: fill }); }
    else if (token === 'cm') points.push([n[4], height - n[5]], [n[4] + n[0], height - n[5] - n[3]]);
    args = [];
  }
  return { width, height, texts, fills, points };
}

const hexOf = (rgb) => `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** jsPDF writes colour channels with two decimals, so allow that rounding (under 2/255). */
const isColor = (rgb, hex) => rgbOf(hex).every((v, i) => Math.abs(v - rgb[i] * 255) < 2);
const textOf = (page) => page.texts.map((t) => t.text);

function assertInsidePages(pages, format) {
  for (const [i, page] of pages.entries()) {
    assert.ok(Math.abs(page.width - format[0]) < 1 && Math.abs(page.height - format[1]) < 1, 'paper size');
    const margin = 15;
    for (const [x, y] of page.points) {
      assert.ok(x >= margin && x <= page.width - margin && y >= margin && y <= page.height - margin,
        `page ${i + 1}: shape point ${x},${y}`);
    }
    for (const t of page.texts) {
      const right = t.x + widthOf(t.text, t.size, t.font === '/F2'); // F1 regular, F2 bold
      assert.ok(t.x >= margin && right <= page.width - margin && t.y - t.size >= margin && t.y <= page.height - margin,
        `page ${i + 1}: "${t.text}" at ${t.x},${t.y}`);
    }
  }
}

/** Rebuilds the pattern from board pages, checking numbers and bead fills independently. */
function reassemble(pages, pattern, boardId) {
  const { size } = BOARDS[boardId];
  const pitch = 532 / size;
  const layout = layoutBoards(pattern, boardId);
  const fromNumbers = new Int16Array(pattern.cells.length).fill(-1);
  const fromFills = new Int16Array(pattern.cells.length).fill(-1);
  const seen = [];
  for (const page of pages) {
    const label = textOf(page).find((t) => t.startsWith('Board: '))?.slice(7);
    if (!label) continue;
    seen.push(label);
    const board = layout.boards.find((b) => b.label === label);
    const left = (page.width - 532) / 2;
    const put = (target, col, row, value) => {
      const x = board.x0 + col;
      const y = board.y0 + row;
      if (x < pattern.width && y < pattern.height) target[y * pattern.width + x] = value;
      else assert.equal(value, -1, 'bead outside the pattern');
    };
    const pegs = new Set();
    for (const t of page.texts) {
      if (t.y < 90 || t.y > 90 + 532 || t.x < left) continue;
      const w = widthOf(t.text, t.size);
      const col = Math.floor((t.x + w / 2 - left) / pitch);
      const row = Math.floor((t.y - t.size * 0.36 - 90) / pitch);
      assert.ok(t.x >= left + col * pitch && t.x + w <= left + (col + 1) * pitch, `"${t.text}" fits its peg`);
      assert.ok(Math.abs(t.x + w / 2 - left - (col + 0.5) * pitch) < 0.05, 'centred');
      pegs.add(row * size + col);
      put(fromNumbers, col, row, t.text === 'X' ? -1 : Number(t.text) - 1);
    }
    assert.equal(pegs.size, size * size, 'every peg of a full board is marked');
    for (const f of page.fills) {
      const row = Math.round((f.y - 90) / pitch);
      const col = Math.round((f.x - left) / pitch);
      const count = Math.round(f.w / pitch);
      assert.ok(Math.abs(f.h - pitch) < 0.01);
      const color = pattern.colors.findIndex((c) => isColor(f.color, c.hex));
      assert.ok(color >= 0, `unknown fill ${f.color}`);
      for (let i = 0; i < count; i++) put(fromFills, col + i, row, color);
    }
  }
  return { fromNumbers, fromFills, seen };
}

// ---- tests ------------------------------------------------------------------------------------

for (const [boardId, w, h, n] of [
  ['mini', 55, 82, 8], ['standard', 55, 82, 8], ['mini', 50, 50, 12], ['standard', 87, 30, 45], ['mini', 3, 2, 2],
  ['mini52', 55, 82, 8], ['mini52', 105, 52, 45],
]) {
  test(`${boardId} board pages of a ${w}x${h} pattern reassemble to its cells`, () => {
    const pattern = stripes(w, h, n);
    const { pages } = readPdf(buildPatternPdf({ pattern, title: 'Stripes', boardId, brand: 'Testbeads' }));
    const { fromNumbers, fromFills, seen } = reassemble(pages, pattern, boardId);
    assert.deepEqual(fromNumbers, pattern.cells);
    assert.deepEqual(fromFills, pattern.cells);
    assert.deepEqual(seen, layoutBoards(pattern, boardId).boards.map((b) => b.label));
  });
}

test('cover and colour list state the real numbers', () => {
  const pattern = stripes(120, 90, 45);
  const { pages } = readPdf(buildPatternPdf({ pattern, title: 'Stripes', boardId: 'mini', brand: 'Testbeads' }));
  const beads = pattern.cells.filter((c) => c >= 0).length;
  const cover = textOf(pages[0]);
  for (const text of ['Stripes', String(beads), '45', '120x90', 'Using 6 Mini (50x50) Pegboards']) {
    assert.ok(cover.includes(text), text);
  }
  assert.ok(textOf(pages[1]).includes('Board Reference - 6 Mini (50x50) Pegboards'));

  const colorPages = pages.filter((p) => textOf(p).some((t) => t.startsWith('Colors ')));
  assert.deepEqual(colorPages.map((p) => textOf(p)[0]), ['Colors 1 - 17 of 45', 'Colors 18 - 34 of 45', 'Colors 35 - 45 of 45']);
  const rows = colorPages.flatMap((p) => p.texts.filter((t) => t.x === 115 && t.size === 12).map((t) => t.text));
  assert.deepEqual(rows, pattern.colors.map((c) => `${c.name} (${c.code}) - ${c.count}`));
  const swatches = colorPages.flatMap((p) => p.fills);
  assert.equal(swatches.length, 45);
  swatches.forEach((f, i) => assert.ok(isColor(f.color, pattern.colors[i].hex), `swatch ${i + 1}`));
  pages.forEach((p, i) => assert.ok(textOf(p).includes(`${i + 1} / ${pages.length}`)));
});

test('numbers use whichever of black and white contrasts more', () => {
  const pattern = makePattern(4, 1, 4, (x) => x);
  ['#ffffff', '#101010', '#edbab3', '#1a2a80'].forEach((hex, i) => { pattern.colors[i].hex = hex; });
  const { pages } = readPdf(buildPatternPdf({ pattern, title: 'x', boardId: 'standard' }));
  const colorOf = (digit) => hexOf(pages.at(-1).texts.find((t) => t.text === digit && t.y > 90 && t.y < 622).color);
  assert.deepEqual(['1', '2', '3', '4'].map(colorOf), ['#000000', '#ffffff', '#000000', '#ffffff']);
  assert.equal(colorOf('X'), '#c8c8c8');
});

test('picked colours print as usual and the others as pale beads without a number', () => {
  const pattern = stripes(55, 82, 8);
  ['#ffffff', '#000000', '#fbf0d0', '#d3d4d6', '#ff0000', '#101040', '#f0f0f0', '#202020'].forEach((hex, i) => { pattern.colors[i].hex = hex; });
  const build = (picked) => readPdf(buildPatternPdf({ pattern, title: 'Some', boardId: 'mini', brand: 'B', picked })).pages;
  const [normal, some] = [build(undefined), build([4, 0, 1])];
  assert.equal(some.length, normal.length);
  const same = normal.length - layoutBoards(pattern, 'mini').boards.length;
  assert.deepEqual(some.slice(0, same), normal.slice(0, same), 'cover, board map and colour list');
  for (let i = same; i < some.length; i++) {
    const [line] = some[i].texts.filter((t) => t.text.startsWith('Showing'));
    assert.equal(line.text, 'Showing colors 1, 2, 5. Others are faded.');
    assert.ok(line.y > 40 && line.y < 75);
    assert.deepEqual(some[i].texts.filter((t) => t !== line), normal[i].texts.filter((t) => !['3', '4', '6', '7', '8'].includes(t.text)));
    assert.equal(some[i].fills.length, normal[i].fills.length);
    some[i].fills.forEach((fill, k) => {
      const before = normal[i].fills[k];
      const picked = ['#ffffff', '#000000', '#ff0000'].some((hex) => isColor(before.color, hex));
      if (picked) assert.deepEqual(fill, before);
      else assert.ok(Math.min(...fill.color) > 0.84 && Math.max(...fill.color) < 0.98, `${before.color} became ${fill.color}`);
    });
  }
});

test('a long list of picked colours is shortened to one line', () => {
  const pattern = stripes(60, 60, 60);
  const line = (picked) => {
    const { pages } = readPdf(buildPatternPdf({ pattern, title: 'x', boardId: 'mini', picked, guides: true }));
    assertInsidePages(pages, [612, 792]);
    const { text, size } = pages.at(-1).texts.find((t) => t.text.startsWith('Showing'));
    assert.ok(widthOf(text, size) <= 532);
    return text;
  };
  assert.equal(line([6]), 'Showing color 7. Others are faded.');
  const [, listed, more] = /^Showing colors (1, 2, 3, .*) and (\d+) more\. Others are faded\.$/.exec(line([...pattern.colors.keys()].slice(0, 59)));
  assert.equal(listed.split(', ').length + Number(more), 59);
});

test('blank boards are skipped and marked, or printed on request', () => {
  const pattern = makePattern(150, 50, 1, (x) => (x >= 50 && x < 100 ? -1 : 0));
  const build = (skipEmptyBoards) => readPdf(buildPatternPdf({ pattern, title: 'Gap', boardId: 'mini', skipEmptyBoards })).pages;
  const skipped = build(true);
  assert.deepEqual(reassemble(skipped, pattern, 'mini').seen, ['A - A', 'A - C']);
  assert.deepEqual(reassemble(skipped, pattern, 'mini').fromNumbers, pattern.cells);
  assert.equal(textOf(skipped[1]).filter((t) => t === '(empty)').length, 1);
  assert.ok(textOf(skipped[0]).includes('Using 2 Mini (50x50) Pegboards'));
  const all = build(false);
  assert.deepEqual(reassemble(all, pattern, 'mini').seen, ['A - A', 'A - B', 'A - C']);
  assert.ok(!textOf(all[1]).includes('(empty)'));
});

test('everything stays inside the page for every layout shape and paper', () => {
  const longTitle = 'An extremely long title that goes on '.repeat(10);
  const shapes = [[20, 20], [290, 40], [40, 290], [190, 140], [400, 400], [400, 1], [1, 400], [1, 1]];
  for (const [w, h] of shapes) {
    for (const [paper, format] of [['letter', [612, 792]], ['a4', [595.28, 841.89]]]) {
      const pattern = stripes(w, h, Math.min(45, w * h));
      pattern.colors[0].name = 'A bead with a remarkably long marketing name '.repeat(4);
      const { pages } = readPdf(buildPatternPdf({
        pattern, title: longTitle, boardId: 'mini', brand: 'Brand '.repeat(60), paper, guides: true,
      }));
      assertInsidePages(pages, format);
    }
  }
});

test('long titles end in dots and keep clear of the page number', () => {
  const { pages } = readPdf(buildPatternPdf({ pattern: stripes(9, 9, 2), title: 'Wide words '.repeat(40), boardId: 'mini' }));
  for (const page of pages) {
    const footer = page.texts.filter((t) => t.y === 762).sort((a, b) => a.x - b.x);
    assert.match(footer[0].text, /^Wide words.*\.\.\.$/);
    assert.ok(footer[0].x + widthOf(footer[0].text, 8) < footer[1].x);
  }
});

test('titles the PDF fonts cannot show are transliterated or replaced', () => {
  const titleFor = (title) => {
    const { pages } = readPdf(buildPatternPdf({ pattern: stripes(5, 5, 2), title, boardId: 'mini' }));
    for (const t of pages.flatMap(textOf)) assert.match(t, /^[\x20-\x7e]*$/);
    return pages[1].texts.find((t) => t.x === 30).text;
  };
  assert.equal(titleFor('Crème Brûlée – Łódź Straße'), 'Creme Brulee - Lodz Strasse');
  assert.equal(titleFor('🐸 Frog\n 🌿 (v2) \\o/'), 'Frog (v2) \\o/');
  for (const nothing of ['日本語', '🐸🌿', '(ねこ)', '', '   ', undefined, null]) assert.equal(titleFor(nothing), 'Bead Pattern');
});

test('guides add a label every ten pegs', () => {
  const pattern = stripes(29, 29, 3);
  const labels = (guides, boardId) => {
    const { pages } = readPdf(buildPatternPdf({ pattern, title: 'x', boardId, guides }));
    return pages.at(-1).texts.filter((t) => t.size === 7).map((t) => t.text);
  };
  assert.deepEqual(labels(true, 'mini'), ['10', '10', '20', '20', '30', '30', '40', '40', '50', '50']);
  assert.deepEqual(labels(true, 'standard'), ['10', '10', '20', '20']);
  assert.deepEqual(labels(false, 'mini'), []);
});

test('a preview image is embedded at the measured position and keeps its shape', () => {
  const width = 550;
  const height = 820;
  const data = new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : (i >> 5) & 255));
  const dataUrl = `data:image/png;base64,${Buffer.from(encode({ width, height, data, channels: 4 })).toString('base64')}`;
  const { pages, raw, size } = readPdf(buildPatternPdf({
    pattern: stripes(55, 82, 8), title: 'x', boardId: 'mini', previewImage: { dataUrl, width, height },
  }));
  assert.match(raw, /\/Subtype \/Image/);
  assert.ok(size < 1.5e6, `${size} bytes`);
  const near = (x, y) => pages[0].points.some((p) => Math.abs(p[0] - x) < 0.1 && Math.abs(p[1] - y) < 0.1);
  assert.ok(near(40, 108.8 + 350) && near(40 + (350 * 55) / 82, 108.8), 'image corners');
});

test('a pattern without beads still makes a readable PDF', () => {
  const { pages } = readPdf(buildPatternPdf({ pattern: makePattern(1, 1, 0, () => -1), title: 'Nothing', boardId: 'mini' }));
  assert.equal(pages.length, 3);
  assert.ok(textOf(pages[0]).includes('0'));
});

test('names equal to their code are shown once', () => {
  const pattern = stripes(4, 4, 1);
  pattern.colors[0].name = pattern.colors[0].code = 'M12';
  const { pages } = readPdf(buildPatternPdf({ pattern, title: 'x', boardId: 'mini', brand: 'B' }));
  assert.ok(textOf(pages[2]).includes(`M12 - ${pattern.totalBeads}`));
});

test('large patterns stay quick and small', () => {
  const pattern = stripes(400, 400, 45);
  const started = performance.now();
  const doc = buildPatternPdf({ pattern, title: 'Large', boardId: 'mini' });
  const size = doc.output('arraybuffer').byteLength;
  assert.ok(performance.now() - started < 15000);
  assert.ok(size < 5e6, `${size} bytes`);
  const small = buildPatternPdf({ pattern: stripes(100, 100, 20), title: 'S', boardId: 'mini' }).output('arraybuffer');
  assert.ok(small.byteLength < 1.5e6);
});
