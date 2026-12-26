// The kinds of picture people actually bring: enlarged pixel art, screenshots, flags, shaded cartoons, soft backdrops.
import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeImage, convertImage } from '../src/convert.js';
import { hexToRgb } from '../src/color.js';
import { fixture, gap, manifest, paint, paintSmooth } from './helpers.js';

const { spriteRows: rows, spriteColors } = manifest;
const own = (image, options) => convertImage(image, { colors: 'image', ...options });
const has = (p, hex, slack = 1.5) => p.colors.some((c) => gap(c.hex, hex) < slack);
const hexAt = (p, x, y) => p.colors[p.cells[y * p.width + x]]?.hex ?? null;
const sprite = (x, y) => spriteColors[rows[y]?.[x]] ?? null;

// The picture placed on a larger page.
function onPage(image, width, height, left, top, page) {
  return paint(width, height, (x, y) => {
    const i = ((y - top) * image.width + x - left) * 4;
    const inside = x >= left && y >= top && x < left + image.width && y < top + image.height && image.data[i + 3];
    return inside ? { r: image.data[i], g: image.data[i + 1], b: image.data[i + 2] } : page(x, y);
  });
}

// Enlarged the way image editors and phones do it by default: blending between neighbouring pixels.
const SHAPES = {
  bilinear: [1, (t) => 1 - t],
  bicubic: [2, (t) => (t < 1 ? 1.5 * t ** 3 - 2.5 * t ** 2 + 1 : -0.5 * t ** 3 + 2.5 * t ** 2 - 4 * t + 2)],
};
function enlarge(width, height, times, at, shape) {
  const [reach, weigh] = SHAPES[shape];
  return paint(width * times, height * times, (X, Y) => {
    const [cx, cy] = [(X + 0.5) / times - 0.5, (Y + 0.5) / times - 0.5];
    const sum = { r: 0, g: 0, b: 0 };
    for (let y = Math.floor(cy) - reach + 1; y <= Math.floor(cy) + reach; y++) {
      for (let x = Math.floor(cx) - reach + 1; x <= Math.floor(cx) + reach; x++) {
        const k = weigh(Math.abs(x - cx)) * weigh(Math.abs(y - cy));
        const c = hexToRgb(at(Math.min(width - 1, Math.max(0, x)), Math.min(height - 1, Math.max(0, y))));
        for (const ch in sum) sum[ch] += c[ch] * k;
      }
    }
    return sum;
  });
}

function isSprite(p, slack) {
  assert.deepEqual([p.width, p.height, p.colors.length], [24, 28, 8]);
  rows.forEach((row, y) => [...row].forEach((ch, x) => {
    const got = hexAt(p, x, y);
    if (ch === '.') assert.equal(got, null, `peg ${x},${y}`);
    else assert.ok(got && gap(got, spriteColors[ch]) < slack, `peg ${x},${y}: ${got}`);
  }));
}

test('pixel art enlarged with smoothing comes back bead for pixel', () => {
  for (const shape of ['bilinear', 'bicubic']) {
    for (const times of [8, 11]) isSprite(own(enlarge(28, 32, times, (x, y) => sprite(x - 2, y - 2) ?? '#ffffff', shape)), 2.5);
  }
});

test('smooth drawings are not taken for enlarged pixel art', () => {
  for (const name of ['cartoon-white.png', 'icon-thin-line.png', 'soft-glow.png']) assert.equal(analyzeImage(fixture(name)).pixelGrid, null, name);
  const hills = paint(320, 320, (x, y) => ({ r: 128 + 90 * Math.sin(x / 25), g: 128 + 90 * Math.sin(y / 25), b: 120 }));
  assert.equal(analyzeImage(hills).pixelGrid, null);
});

test('small print around pixel art in a screenshot is not beaded', () => {
  const letter = (x, y) => y >= 0 && y < 14 && x >= 0 && x < 84 && x % 12 < 9 && (x % 12 < 3 || y < 3 || (y > 5 && y < 9)); // FFFFFFF
  const shot = onPage(fixture('sprite-13x.png'), 420, 900, 54, 240, (x, y) => (letter(x - 20, y - 14) || letter(x - 30, y - 700) ? '#444444' : '#ffffff'));
  isSprite(own(shot), 0.5);
});

test('two flat shades of one colour both stay, at every size', () => {
  for (const [left, right] of [['#ffffff', '#e6e6e6'], ['#f28fb8', '#f7a6c8'], ['#ffe14d', '#ffca3a'], ['#ffe3d3', '#ffd2bc']]) {
    const image = paintSmooth(300, 300, (x, y) => {
      const r = Math.hypot(x - 150, y - 150);
      if (r > 130) return '#7fb8e0';
      if (r > 121) return '#2b1d28';
      return x < 150 ? left : right;
    });
    for (const width of [29, 40, 50, 58, 75, 100]) {
      const p = own(image, { width });
      assert.deepEqual([p.colors.length, has(p, left), has(p, right)], [3, true, true], `${left} ${right} at ${width}: ${p.colors.map((c) => c.hex)}`);
    }
  }
});

test('a picture filled to its edges, like a flag, keeps all its colours', () => {
  const cross = paint(600, 400, (x, y) => ((x >= 190 && x < 260) || (y >= 165 && y < 235) ? '#fecc02' : '#006aa7'));
  const stripes = paint(650, 390, (x, y) => (x < 260 && y < 210 ? '#3c3b6e' : Math.floor(y / 30) % 2 ? '#ffffff' : '#b22234'));
  for (const [image, colours] of [[cross, 2], [stripes, 3]]) {
    const p = own(image);
    assert.equal(p.colors.length, colours);
    assert.equal(p.totalBeads, p.width * p.height);
    assert.equal(p.info.background, null);
  }
});

test('a backdrop that fades from the middle outwards goes completely', () => {
  const p = own(paintSmooth(400, 400, (x, y) => {
    const r = Math.hypot((x - 200) / 80, (y - 210) / 120);
    if (r < 0.93) return '#f0a040';
    if (r < 1) return '#4a2512';
    const far = Math.min(1, Math.hypot(x - 200, y - 200) / 280);
    return { r: 244 - 34 * far, g: 246 - 30 * far, b: 250 - 22 * far };
  }, 2));
  assert.equal(p.colors.length, 2, p.colors.map((c) => c.hex).join());
  assert.equal(p.height, 50);
  assert.ok(p.width < 36);
  assert.equal(hexAt(p, 0, 0), null);
});

test('"Always remove" leaves the outline of an already cut out picture alone', () => {
  for (const name of ['sprite-1x.png', 'sprite-13x.png', 'cartoon-transparent.png']) {
    assert.deepEqual(own(fixture(name), { background: 'remove' }).cells, own(fixture(name)).cells, name);
  }
});

test('the background that was removed by itself is named', () => {
  const disc = (page) => paintSmooth(200, 200, (x, y) => (Math.hypot(x - 100, y - 100) < 60 ? '#2f73b8' : page(x, y)));
  assert.deepEqual(own(disc(() => '#ffffff')).info.background, { names: ['White'] });
  assert.equal(own(disc(() => '#ffffff'), { background: 'keep' }).info.background, null);
  assert.equal(own(fixture('cartoon-transparent.png')).info.background, null);
});

test('with two or three colours the outline and the main colour win over in-between shades', () => {
  const cartoon = fixture('cartoon-white.png');
  for (const maxColors of [2, 3]) {
    const p = own(cartoon, { maxColors });
    assert.ok(has(p, '#2b1d18') && has(p, '#e0702c'), `${maxColors}: ${p.colors.map((c) => c.hex)}`);
  }
  const badge = paintSmooth(300, 300, (x, y) => {
    const r = Math.hypot(x - 150, y - 150);
    if (r > 55 && r < 75) return '#ffffff';
    const t = (x + y) / 600;
    return { r: 250 - 130 * t, g: 160 - 110 * t, b: 70 + 130 * t };
  });
  assert.ok(has(own(badge, { maxColors: 3, background: 'keep' }), '#ffffff'), 'the white ring stays');
});

test('a colour that was ruled out stays out when the size changes', () => {
  const sunset = paint(500, 500, (x, y) => {
    const t = (500 - x + y) / 1000;
    return t < 0.5 ? { r: 130 + 224 * t, g: 50 + 10 * t, b: 200 - 190 * t } : { r: 242 + 20 * (t - 0.5), g: 55 + 250 * (t - 0.5), b: 105 - 80 * (t - 0.5) };
  });
  const first = own(sunset, { width: 50, background: 'keep' });
  for (const { hex, name } of first.colors) {
    for (const width of [29, 58, 75, 100]) {
      const p = own(sunset, { width, background: 'keep', exclude: [{ hex, name }] });
      assert.ok(!p.colors.some((c) => c.name === name || gap(c.hex, hex) < 3.25), `${name} at ${width}`);
      assert.ok(p.colors.length >= first.colors.length - 3);
    }
  }
});
