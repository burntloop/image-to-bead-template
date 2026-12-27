import { jsPDF } from 'jspdf';
import { BOARDS, layoutBoards } from './boards.js';

// All measurements are points from the top-left of the page.
const CONTENT_WIDTH = 532;
const PREVIEW = { top: 108.8, maxHeight: 350 };
const REFERENCE_TOP = 110;
const SWATCH = { top: 60, width: 60, height: 35, pitch: 40, textX: 75 };
const GRID_TOP = 90;
const FOOTER = { x: 30, fromBottom: 30, clearance: 42 };
const CAP_HEIGHT = 0.716; // Helvetica capital/digit height, as a fraction of the font size
const FALLBACK_TITLE = 'Bead Pattern';

const BLACK = [0, 0, 0];
const WHITE = [255, 255, 255];
const FOOTER_GREY = [100, 100, 100];
const EMPTY_GREY = [200, 200, 200];
const FADED = [244, 244, 244]; // what beads fade towards when only some colours are picked

// Letters and punctuation that Unicode decomposition does not reduce to ASCII.
const TRANSLITERATE = {
  ß: 'ss', ẞ: 'SS', æ: 'ae', Æ: 'AE', œ: 'oe', Œ: 'OE', ø: 'o', Ø: 'O', đ: 'd', Đ: 'D', ð: 'd', Ð: 'D',
  þ: 'th', Þ: 'Th', ł: 'l', Ł: 'L', ħ: 'h', Ħ: 'H', ı: 'i', ŋ: 'n', Ŋ: 'N',
  '‘': "'", '’': "'", '‚': "'", '“': '"', '”': '"', '„': '"', '«': '"', '»': '"',
  '‐': '-', '‑': '-', '‒': '-', '–': '-', '—': '-', '−': '-', '×': 'x', '•': '-', '·': '-',
};

/** The built-in PDF fonts only cover Latin text, so reduce to plain ASCII; '' when no letter or digit survives. */
function printable(text) {
  const ascii = String(text ?? '')
    .replace(/[^\x00-\x7f]/g, (ch) => TRANSLITERATE[ch] ?? ch)
    .normalize('NFKD')
    .replace(/\s+/g, ' ')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/ +/g, ' ')
    .trim();
  return /[a-z0-9]/i.test(ascii) ? ascii : '';
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(rgb) {
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Black or white, whichever has the higher WCAG contrast on `rgb`. */
function textColorOn(rgb) {
  const l = luminance(rgb);
  return (l + 0.05) / 0.05 >= 1.05 / (l + 0.05) ? BLACK : WHITE;
}

export function buildPatternPdf({
  pattern, title, boardId, brand, previewImage, paper = 'letter', skipEmptyBoards = true, guides = false,
  picked = null, // indexes of the only colours to print in full on the board pages; null = all
}) {
  const layout = layoutBoards(pattern, boardId);
  const board = BOARDS[boardId];
  const doc = new jsPDF({
    unit: 'pt', format: paper === 'a4' ? 'a4' : 'letter', compress: true, putOnlyUsedFonts: true, floatPrecision: 3,
  });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const left = (pageWidth - CONTENT_WIDTH) / 2; // 40 on Letter

  const heading = printable(title) || FALLBACK_TITLE;
  const maker = printable(brand);
  const colors = pattern.colors.map((c) => {
    const rgb = hexToRgb(c.hex);
    return { ...c, rgb, textColor: textColorOn(rgb) };
  });
  const isFaded = (color) => !!picked && color >= 0 && !picked.includes(color);
  const boardFills = colors.map((c, i) => (isFaded(i) ? c.rgb.map((v, k) => FADED[k] * 0.89 + v * 0.11) : c.rgb));

  // A pattern without any bead still gets its (blank) boards rather than no pages at all.
  const skipping = skipEmptyBoards && layout.boards.some((b) => b.beadCount > 0);
  const isSkipped = (b) => skipping && b.beadCount === 0;
  const usedBoards = layout.boards.filter((b) => !isSkipped(b));
  const boardsText = `${usedBoards.length} ${board.label} Pegboard${usedBoards.length === 1 ? '' : 's'}`;

  const font = (size, style = 'normal') => doc.setFont('helvetica', style).setFontSize(size);
  // jsPDF measures with kerning but writes text without it, so add up single characters instead.
  const charWidths = new Map();
  const textWidth = (text) => {
    const { fontStyle } = doc.getFont();
    let units = 0;
    for (const ch of text) {
      const key = fontStyle + ch;
      if (!charWidths.has(key)) charWidths.set(key, doc.getStringUnitWidth(ch));
      units += charWidths.get(key);
    }
    return units * doc.getFontSize();
  };
  const shorten = (text, maxWidth) => {
    if (textWidth(text) <= maxWidth) return text;
    let end = text.length;
    while (end > 0 && textWidth(`${text.slice(0, end).trimEnd()}...`) > maxWidth) end--;
    return `${text.slice(0, end).trimEnd()}...`;
  };
  const centredText = (text, cx, cy, size) => {
    doc.text(text, cx - textWidth(text) / 2, cy + (CAP_HEIGHT * size) / 2);
  };

  drawCover();
  doc.addPage();
  drawBoardReference();
  drawColorPages();
  const boardPages = new Map();
  for (const b of usedBoards) {
    doc.addPage();
    boardPages.set(doc.getNumberOfPages(), b);
    drawBoard(b);
  }
  drawFooters();
  doc.setProperties({ title: heading, subject: `Fuse bead pattern, ${boardsText}`, creator: 'Bead Pattern Maker' });
  return doc;

  function drawCover() {
    font(16, 'bold');
    doc.setTextColor(...BLACK);
    doc.text('Bead Pattern', left, 60);

    const source = previewImage ?? pattern;
    const scale = Math.min(CONTENT_WIDTH / source.width, PREVIEW.maxHeight / source.height);
    const width = source.width * scale;
    const height = source.height * scale;
    if (previewImage) {
      doc.addImage(previewImage.dataUrl, left, PREVIEW.top, width, height, undefined, 'FAST');
    } else {
      drawVectorPreview(scale, width, height);
    }
    doc.setDrawColor(120).setLineWidth(1);
    const radius = Math.min(3, width / 2, height / 2);
    doc.roundedRect(left, PREVIEW.top, width, height, radius, radius, 'S');

    let y = PREVIEW.top + height + 18.9;
    font(13.5, 'bold');
    doc.setTextColor(...BLACK);
    doc.text(shorten(heading, CONTENT_WIDTH), left, y);
    const facts = [
      ['Total Beads: ', String(pattern.totalBeads)],
      ['Total Colors: ', String(colors.length)],
      ['Pattern Size: ', `${pattern.width}x${pattern.height}`],
      [`Using ${boardsText}`, ''],
    ];
    for (const [label, value] of facts) {
      y += 28.8;
      font(12);
      doc.text(label, left, y);
      if (value) {
        const x = left + textWidth(label);
        font(12, 'bold');
        doc.text(value, x, y);
      }
    }
  }

  function drawVectorPreview(pitch, width, height) {
    const showPegs = pitch >= 2.5;
    if (showPegs) {
      // A round-capped dash of near-zero length is a dot: one stroke draws a whole row of pegs.
      doc.setDrawColor(...EMPTY_GREY).setLineWidth(pitch * 0.35);
      doc.setLineCap('round').setLineDashPattern([0.001, pitch - 0.001], 0);
      for (let y = 0; y < pattern.height; y++) {
        const cy = PREVIEW.top + (y + 0.5) * pitch;
        doc.line(left + pitch / 2, cy, left + width - pitch / 2 + 0.01, cy);
      }
      doc.setLineCap('butt').setLineDashPattern([], 0);
    }
    fillCells(0, 0, pattern.width, pattern.height, left, PREVIEW.top, pitch);
    if (showPegs) {
      doc.setDrawColor(...WHITE).setLineWidth(pitch * 0.06);
      for (let x = 1; x < pattern.width; x++) {
        doc.line(left + x * pitch, PREVIEW.top, left + x * pitch, PREVIEW.top + height);
      }
      for (let y = 1; y < pattern.height; y++) {
        doc.line(left, PREVIEW.top + y * pitch, left + width, PREVIEW.top + y * pitch);
      }
    }
  }

  /** Pegs beyond the pattern's edge are empty pegs. */
  function cellAt(x, y) {
    return x < pattern.width && y < pattern.height ? pattern.cells[y * pattern.width + x] : -1;
  }

  /** Fills beads, one rectangle per horizontal run of a colour to keep files small. */
  function fillCells(x0, y0, columns, rowCount, left_, top, pitch, fills = colors.map((c) => c.rgb)) {
    for (let y = 0; y < rowCount; y++) {
      for (let x = 0; x < columns;) {
        const color = cellAt(x0 + x, y0 + y);
        let end = x + 1;
        while (end < columns && cellAt(x0 + end, y0 + y) === color) end++;
        if (color >= 0) {
          doc.setFillColor(...fills[color]);
          doc.rect(left_ + x * pitch, top + y * pitch, (end - x) * pitch, pitch, 'F');
        }
        x = end;
      }
    }
  }

  function drawBoardReference() {
    font(12);
    doc.setTextColor(...BLACK);
    doc.text(`Board Reference - ${boardsText}`, left, 68.8);

    const room = pageHeight - FOOTER.clearance - 18 - REFERENCE_TOP;
    const side = Math.min(CONTENT_WIDTH / layout.cols, room / layout.rows);
    doc.setDrawColor(80).setLineWidth(1);
    for (const b of layout.boards) {
      const x = left + b.col * side;
      const y = REFERENCE_TOP + b.row * side;
      const skipped = isSkipped(b);
      if (skipped) doc.setFillColor(245).rect(x, y, side, side, 'FD');
      else doc.rect(x, y, side, side, 'S');

      font(10);
      const widest = Math.max(textWidth(b.label), skipped ? textWidth('(empty)') * 0.75 : 0);
      const size = Math.min(16, (10 * side * 0.8) / widest, side * 0.3);
      font(size);
      doc.setTextColor(...(skipped ? FOOTER_GREY : BLACK));
      centredText(b.label, x + side / 2, y + side / 2 - (skipped ? size * 0.6 : 0), size);
      if (skipped) {
        font(size * 0.75);
        centredText('(empty)', x + side / 2, y + side / 2 + size * 0.6, size * 0.75);
      }
    }
  }

  function drawColorPages() {
    const lastBottom = pageHeight - FOOTER.clearance;
    const perPage = Math.floor((lastBottom - SWATCH.top - SWATCH.height) / SWATCH.pitch) + 1;
    for (let first = 0; first < colors.length; first += perPage) {
      const last = Math.min(first + perPage, colors.length);
      doc.addPage();
      font(12);
      doc.setTextColor(...BLACK);
      doc.text(`Colors ${first + 1} - ${last} of ${colors.length}`, left, 40);
      for (let i = first; i < last; i++) drawColorRow(i, SWATCH.top + (i - first) * SWATCH.pitch);
    }
  }

  function drawColorRow(index, top) {
    const color = colors[index];
    doc.setFillColor(...color.rgb);
    doc.rect(left, top, SWATCH.width, SWATCH.height, 'F');
    if (luminance(color.rgb) > 0.85) { // otherwise a white bead's swatch vanishes into the paper
      doc.setDrawColor(...EMPTY_GREY).setLineWidth(0.5);
      doc.rect(left, top, SWATCH.width, SWATCH.height, 'S');
    }
    font(13);
    doc.setTextColor(...color.textColor);
    centredText(String(index + 1), left + SWATCH.width / 2, top + SWATCH.height / 2, 13);

    const code = printable(color.code);
    const name = printable(color.name) || code || color.hex;
    const count = ` - ${color.count}`;
    const suffix = code && code !== name ? ` (${code})${count}` : count;
    const x = left + SWATCH.textX;
    font(12);
    doc.setTextColor(...BLACK);
    doc.text(shorten(name, left + CONTENT_WIDTH - x - textWidth(suffix)) + suffix, x, top + 15);
    const detail = printable(color.note) || maker;
    if (detail) {
      font(10);
      doc.setTextColor(...FOOTER_GREY);
      doc.text(shorten(detail, left + CONTENT_WIDTH - x), x, top + 28);
    }
  }

  function drawBoard(b) {
    const { size } = layout;
    const pitch = CONTENT_WIDTH / size;
    const right = left + CONTENT_WIDTH;
    const bottom = GRID_TOP + CONTENT_WIDTH;

    font(12);
    doc.setTextColor(...BLACK);
    doc.text(`Board: ${b.label}`, left, 40);
    if (picked) {
      font(10);
      doc.text(pickedText(), left, 56);
    }

    fillCells(b.x0, b.y0, size, size, left, GRID_TOP, pitch, boardFills);

    doc.setDrawColor(...BLACK).setLineWidth(0.2);
    for (let i = 1; i < size; i++) {
      doc.line(left + i * pitch, GRID_TOP, left + i * pitch, bottom);
      doc.line(left, GRID_TOP + i * pitch, right, GRID_TOP + i * pitch);
    }
    doc.rect(left, GRID_TOP, CONTENT_WIDTH, CONTENT_WIDTH, 'S');
    if (guides) drawGuides(size, pitch, right, bottom);

    // 8pt on a 50 board, 12pt on a 29 board; two digits shrink a little so they stay clear of the lines.
    const oneDigit = Math.min(12, pitch * 0.752);
    font(oneDigit);
    const twoDigits = Math.min(oneDigit, (oneDigit * pitch * 0.78) / textWidth('00'));
    const marks = [...colors, { textColor: EMPTY_GREY }].map((c, i) => {
      const text = i < colors.length ? String(i + 1) : 'X';
      const fontSize = text.length > 1 ? twoDigits : oneDigit;
      font(fontSize);
      return {
        text, fontSize, color: c.textColor,
        dx: (pitch - textWidth(text)) / 2,
        dy: (pitch + CAP_HEIGHT * fontSize) / 2,
      };
    });
    const emptyMark = marks[colors.length];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const color = cellAt(b.x0 + x, b.y0 + y);
        if (isFaded(color)) continue;
        const mark = color >= 0 ? marks[color] : emptyMark;
        doc.setFontSize(mark.fontSize).setTextColor(...mark.color);
        doc.text(mark.text, left + x * pitch + mark.dx, GRID_TOP + y * pitch + mark.dy);
      }
    }
  }

  /** 'Showing colors 1, 4, 7. Others are faded.', listing no more numbers than fit on the line. */
  function pickedText() {
    const numbers = picked.map((i) => i + 1).sort((a, b) => a - b);
    const text = (n) => {
      const more = n < numbers.length ? ` and ${numbers.length - n} more` : '';
      return `Showing color${numbers.length === 1 ? '' : 's'} ${numbers.slice(0, n).join(', ')}${more}. Others are faded.`;
    };
    let n = numbers.length;
    while (n > 1 && textWidth(text(n)) > CONTENT_WIDTH) n--;
    return text(n);
  }

  function drawGuides(size, pitch, right, bottom) {
    font(7);
    doc.setTextColor(...FOOTER_GREY).setLineWidth(1);
    for (let i = 10; i <= size; i += 10) {
      const offset = i * pitch;
      doc.line(left + offset, GRID_TOP - 4, left + offset, bottom);
      doc.line(left - 4, GRID_TOP + offset, right, GRID_TOP + offset);
      const label = String(i);
      const width = textWidth(label);
      doc.text(label, left + offset - width / 2, GRID_TOP - 7);
      doc.text(label, left - 7 - width, GRID_TOP + offset + (CAP_HEIGHT * 7) / 2);
    }
  }

  function drawFooters() {
    const total = doc.getNumberOfPages();
    const y = pageHeight - FOOTER.fromBottom;
    for (let page = 1; page <= total; page++) {
      doc.setPage(page);
      font(8);
      doc.setTextColor(...FOOTER_GREY);
      const count = `${page} / ${total}`;
      const countWidth = textWidth(count);
      const countX = (pageWidth - countWidth) / 2;
      doc.text(shorten(heading, countX - FOOTER.x - 20), FOOTER.x, y);
      doc.text(count, countX, y);
      const b = boardPages.get(page);
      if (b) {
        const label = `Board ${b.label}`;
        doc.text(label, pageWidth - FOOTER.x - textWidth(label), y);
      }
    }
  }
}
