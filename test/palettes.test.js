import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PALETTES, getPalette } from '../src/palettes.js';
import { buildPalettes, renderModule, parseCsv, isSpecial } from '../scripts/build-palettes.mjs';

const ids = ['perler', 'perler_mini', 'artkal_c', 'artkal_a', 'artkal_m', 'mard', 'hama_mini',
  'artkal_s', 'artkal_r', 'artkal_j', 'hama', 'nabbi', 'yant'];

test('has every range once, with the right bead size', () => {
  assert.deepEqual(PALETTES.map((p) => p.id), ids);
  for (const p of PALETTES) {
    assert.equal(p.beadSize, p.id === 'perler' ? 'both' : ids.indexOf(p.id) < 7 ? 'mini' : 'standard', p.id);
    assert.equal(getPalette(p.id), p);
    assert.ok(p.brand && p.name && p.colors.length >= 20, p.id);
    assert.doesNotMatch(`${p.name} ${p.note}`, /colour|grey|recognise/i, p.id);
  }
  assert.equal(getPalette('nope'), undefined);
});

test('every colour row is valid', () => {
  for (const p of PALETTES) {
    const codes = new Set();
    for (const c of p.colors) {
      assert.match(c.hex, /^#[0-9a-f]{6}$/);
      for (const s of [c.code, c.name]) {
        assert.ok(s && s === s.trim() && !/\s\s/.test(s), `${p.id} ${c.code}`);
        assert.doesNotMatch(s, /\uFFFD|Ã|â€/);
      }
      assert.ok(!codes.has(c.code), `${p.id} duplicate ${c.code}`);
      codes.add(c.code);
    }
  }
});

test('special beads are flagged, plain lookalikes are not', () => {
  const special = (id, code) => !!getPalette(id).colors.find((c) => c.code === code).special;
  for (const [id, code] of [['hama', 'H19'], ['hama', 'H61'], ['hama', 'H64'], ['hama', 'H55'], ['artkal_s', 'S63'],
    ['artkal_s', 'SP8'], ['artkal_s', 'ST1'], ['artkal_s', 'SG1'], ['perler', '80-15089'], ['hama_mini', 'H32']]) {
    assert.ok(special(id, code), `${id} ${code}`);
  }
  for (const [id, code] of [['artkal_c', 'C63'], ['artkal_c', 'C01'], ['hama', 'H77'], ['nabbi', 'N29']]) {
    assert.ok(!special(id, code), `${id} ${code}`);
  }
  assert.equal(isSpecial('Perler', 'Striped Red'), true);
});

test('code-only ranges keep code as name and say so', () => {
  for (const id of ['artkal_j', 'artkal_m', 'mard']) {
    const p = getPalette(id);
    assert.ok(p.colors.every((c) => c.name === c.code));
    assert.match(p.note, /cannot be told apart/);
  }
});

test('parser drops or repairs bad rows and reports them', () => {
  const log = [];
  const out = parseCsv('\uFEFFA1, Sky  Blue ,0,10,255,x\r\nA1,Dup,0,0,0\nA2,Bad,256,0,0\nA3,CafÃ©,1,1,1\nA4,,1,1,1\n\n', 'X', (m) => log.push(m));
  assert.deepEqual(out, [{ code: 'A1', name: 'Sky Blue', hex: '#000aff' }]);
  assert.equal(log.length, 5);
});

test('src/palettes.js matches the CSV data', () => {
  assert.equal(readFileSync(new URL('../src/palettes.js', import.meta.url), 'utf8'), renderModule(buildPalettes()));
});
