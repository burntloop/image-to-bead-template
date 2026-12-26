import test from 'node:test';
import assert from 'node:assert/strict';
import { BOARDS, layoutBoards } from '../src/boards.js';

const blank = (width, height) => ({ width, height, cells: new Int16Array(width * height).fill(-1) });

test('board sizes', () => {
  assert.equal(BOARDS.mini.size, 50);
  assert.equal(BOARDS.mini52.size, 52);
  assert.equal(BOARDS.standard.size, 29);
});

test('board count changes exactly at the board edge', () => {
  for (const { id, size } of Object.values(BOARDS)) {
    const grid = (w, h) => { const l = layoutBoards(blank(w, h), id); return [l.cols, l.rows, l.boards.length]; };
    assert.deepEqual(grid(1, 1), [1, 1, 1]);
    assert.deepEqual(grid(size, size), [1, 1, 1]);
    assert.deepEqual(grid(size + 1, size), [2, 1, 2]);
    assert.deepEqual(grid(size, size + 1), [1, 2, 2]);
  }
});

test('labels are row letter then column letter, in row-major order', () => {
  const { boards } = layoutBoards(blank(120, 60), 'mini');
  assert.deepEqual(boards.map((b) => b.label), ['A - A', 'A - B', 'A - C', 'B - A', 'B - B', 'B - C']);
  assert.deepEqual(boards.map((b) => [b.x0, b.y0]), [[0, 0], [50, 0], [100, 0], [0, 50], [50, 50], [100, 50]]);
});

test('labels continue after Z', () => {
  const labels = layoutBoards(blank(29 * 53, 1), 'standard').boards.map((b) => b.label);
  assert.equal(labels[25], 'A - Z');
  assert.equal(labels[26], 'A - AA');
  assert.equal(labels[27], 'A - AB');
  assert.equal(labels[52], 'A - BA');
});

test('beads are counted on the board they sit on', () => {
  const pattern = blank(60, 60);
  for (const [x, y] of [[0, 0], [49, 49], [50, 49], [49, 50], [59, 59], [50, 50]]) pattern.cells[y * 60 + x] = 0;
  assert.deepEqual(layoutBoards(pattern, 'mini').boards.map((b) => b.beadCount), [2, 1, 1, 2]);
});

test('unknown boards are rejected', () => {
  assert.throws(() => layoutBoards(blank(1, 1), 'huge'), /Unknown board/);
  assert.throws(() => layoutBoards(blank(1, 1), 'toString'), /Unknown board/);
});
