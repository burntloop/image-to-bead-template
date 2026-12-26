/** `beads` is the bead size a board takes: 'mini' (2.6mm) or 'standard' (5mm). */
export const BOARDS = {
  mini: { id: 'mini', beads: 'mini', size: 50, label: 'Mini (50x50)' },
  mini52: { id: 'mini52', beads: 'mini', size: 52, label: 'Mini (52x52)' },
  standard: { id: 'standard', beads: 'standard', size: 29, label: 'Standard (29x29)' },
};

/** 0 -> A, 25 -> Z, 26 -> AA, 27 -> AB ... */
function letters(index) {
  let out = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    out = String.fromCharCode(65 + ((n - 1) % 26)) + out;
  }
  return out;
}

/**
 * Splits a pattern over pegboards, starting at the top-left corner.
 * Boards are row-major; the first letter of a label is the row, the second the column.
 */
export function layoutBoards(pattern, boardId) {
  const board = Object.hasOwn(BOARDS, boardId) ? BOARDS[boardId] : null;
  if (!board) throw new Error(`Unknown board: ${boardId}`);
  const { size } = board;
  const cols = Math.max(1, Math.ceil(pattern.width / size));
  const rows = Math.max(1, Math.ceil(pattern.height / size));

  const boards = [];
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      boards.push({
        row, col, label: `${letters(row)} - ${letters(col)}`, x0: col * size, y0: row * size, beadCount: 0,
      });
    }
  }
  for (let y = 0; y < pattern.height; y++) {
    for (let x = 0; x < pattern.width; x++) {
      if (pattern.cells[y * pattern.width + x] >= 0) {
        boards[Math.floor(y / size) * cols + Math.floor(x / size)].beadCount++;
      }
    }
  }
  return { cols, rows, size, boards };
}
