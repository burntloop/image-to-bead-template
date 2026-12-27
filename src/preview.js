// Draws the pattern as beads on pegboards, on a canvas that can be zoomed and moved around.

const BOARD = '#ededeb';
const BOARD_EDGE = '#bdbdb9';
const PEG = '#d0d0cc';
const RIM = '#111111';
const NUMBERS_FROM = 13; // pixels per bead from which a number is readable
const MAX_CELL = 44;

function rgbOf(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Black or white, whichever reads better on this colour. */
export function inkOn(hex) {
  const [r, g, b] = rgbOf(hex).map((v) => (v / 255) ** 2.2);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? '#111' : '#fff';
}

/** What is left of a colour that is not picked: a pale hint of it. */
const fade = (hex) => `#${rgbOf(PEG).map((v, i) => Math.round(v * 0.85 + rgbOf(hex)[i] * 0.15).toString(16).padStart(2, '0')).join('')}`;

/** One bead (or an empty peg when hex is null) as a small picture, `size` device pixels wide. */
function beadSprite(hex, size, label, full, faded) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const c = size / 2;
  const disc = (r, fill) => {
    ctx.beginPath();
    ctx.arc(c, c, r, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  if (!hex) {
    disc(size * 0.19, PEG);
    return canvas;
  }
  if (faded) {
    // Small, flat and without a hole: a gap among picked beads has to show even where the colours are alike.
    disc(size * 0.32, fade(hex));
    return canvas;
  }
  const ink = inkOn(hex);
  const light = ink === '#111';
  if (label) {
    ctx.fillStyle = hex;
    ctx.beginPath();
    ctx.roundRect(size * 0.02, size * 0.02, size * 0.96, size * 0.96, size * 0.2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,.22)';
    ctx.lineWidth = Math.max(1, size * 0.03);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = `600 ${size * (label.length > 1 ? 0.52 : 0.6)}px system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, c, c + size * 0.03);
    return canvas;
  }
  if (full) {
    // Seen from afar beads read as solid colour; round ones would let too much board shine through.
    ctx.fillStyle = hex;
    ctx.beginPath();
    ctx.roundRect(0, 0, size, size, size * 0.28);
    ctx.fill();
    if (size > 5) disc(size * 0.17, light ? 'rgba(0,0,0,.24)' : 'rgba(255,255,255,.26)');
    return canvas;
  }
  disc(size * 0.5, hex);
  ctx.strokeStyle = light ? 'rgba(0,0,0,.2)' : 'rgba(255,255,255,.18)';
  ctx.lineWidth = Math.max(0.5, size * 0.05);
  ctx.beginPath();
  ctx.arc(c, c, size * 0.5 - ctx.lineWidth / 2, 0, Math.PI * 2);
  ctx.stroke();
  disc(size * 0.2, light ? 'rgba(0,0,0,.28)' : 'rgba(0,0,0,.45)');
  disc(size * 0.13, PEG);
  return canvas;
}

/**
 * Paints pattern cells into ctx. `cell` is the bead size in device pixels, (ox, oy) where bead 0,0 starts.
 * Only what falls inside w x h is drawn. With `picked` colours (a set of indexes), all others are faded.
 */
function paintBeads(ctx, pattern, cell, ox, oy, w, h, { extentW, extentH, numbers, picked = new Set(), full = cell < 11 }) {
  const x0 = Math.max(0, Math.floor(-ox / cell));
  const y0 = Math.max(0, Math.floor(-oy / cell));
  const x1 = Math.min(extentW, Math.ceil((w - ox) / cell));
  const y1 = Math.min(extentH, Math.ceil((h - oy) / cell));
  const at = (x, y) => (x < pattern.width && y < pattern.height ? pattern.cells[y * pattern.width + x] : -1);
  const shows = (c) => !picked.size || picked.has(c);
  const rim = Math.max(1, Math.round(cell * 0.09)); // dark, around picked beads: white ones would be lost without it

  if (cell < 4) {
    // Too small for round beads: one flat pixel per bead, scaled up.
    const tiny = document.createElement('canvas');
    tiny.width = pattern.width;
    tiny.height = pattern.height;
    const tinyCtx = tiny.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const paint = (which, colorOf, shifts = [[0, 0]]) => {
      const img = tinyCtx.createImageData(pattern.width, pattern.height);
      const colors = pattern.colors.map((c) => [...rgbOf(colorOf(c.hex)), 255]);
      pattern.cells.forEach((c, i) => {
        if (c >= 0 && which(c)) img.data.set(colors[c], i * 4);
      });
      tinyCtx.putImageData(img, 0, 0);
      for (const [dx, dy] of shifts) ctx.drawImage(tiny, ox + dx, oy + dy, pattern.width * cell, pattern.height * cell);
    };
    if (picked.size) {
      paint((c) => !shows(c), fade);
      if (cell >= 2) {
        // Bits of board between them, as around the larger faded beads.
        ctx.fillStyle = BOARD;
        for (let x = x0; x < x1; x++) ctx.fillRect(Math.round(ox + x * cell), oy, 1, pattern.height * cell);
        for (let y = y0; y < y1; y++) ctx.fillRect(ox, Math.round(oy + y * cell), pattern.width * cell, 1);
      }
      paint(shows, () => RIM, [[-rim, -rim], [rim, -rim], [-rim, rim], [rim, rim]]);
    }
    paint(shows, (hex) => hex);
    return;
  }

  const size = Math.max(1, Math.round(cell));
  const empty = beadSprite(null, size);
  const beads = pattern.colors.map((c, i) => (shows(i) ? beadSprite(c.hex, size, numbers ? String(i + 1) : '', full) : beadSprite(c.hex, size, '', full, true)));
  const paint = (which, draw) => {
    for (let y = y0; y < y1; y++) {
      const top = Math.round(oy + y * cell);
      for (let x = x0; x < x1; x++) {
        const c = at(x, y);
        if (which(c)) draw(c, Math.round(ox + x * cell), top);
      }
    }
  };
  if (picked.size) {
    paint((c) => !shows(c), (c, x, y) => ctx.drawImage(beads[c] || empty, x, y));
    ctx.fillStyle = RIM;
    ctx.beginPath();
    const radius = (size / 2 + rim) * (full ? 0.56 : numbers ? 0.4 : 1);
    paint(shows, (c, x, y) => ctx.roundRect(x - rim, y - rim, size + rim * 2, size + rim * 2, radius));
    ctx.fill();
  }
  paint(picked.size ? shows : () => true, (c, x, y) => ctx.drawImage(beads[c] || empty, x, y));
}

/** The pattern on its own as a picture, for the PDF's first page. */
export function patternPicture(pattern) {
  const cell = Math.max(3, Math.min(20, Math.floor(1300 / Math.max(pattern.width, pattern.height))));
  const canvas = document.createElement('canvas');
  canvas.width = pattern.width * cell;
  canvas.height = pattern.height * cell;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  paintBeads(ctx, pattern, cell, 0, 0, canvas.width, canvas.height, { extentW: pattern.width, extentH: pattern.height, full: true });
  return { dataUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height };
}

export function createPreview(canvas, { onView }) {
  let pattern = null;
  let boardSize = 50;
  let numbers = false;
  let picked = new Set();
  let zoom = 1;
  let centre = null; // in beads; null = middle of the pattern
  let frame = 0;

  const pixelRatio = () => Math.min(3, window.devicePixelRatio || 1);
  const box = () => ({ w: canvas.clientWidth, h: canvas.clientHeight });

  function extent() {
    return {
      w: Math.max(1, Math.ceil(pattern.width / boardSize)) * boardSize,
      h: Math.max(1, Math.ceil(pattern.height / boardSize)) * boardSize,
    };
  }

  // Whole device pixels per bead, or uneven rounding shows up as false grid lines.
  function snap(cell) {
    const dpr = pixelRatio();
    return cell * dpr >= 4 ? Math.floor(cell * dpr + 0.01) / dpr : cell;
  }

  // What "fit" shows: whole boards, unless the pattern uses so little of them that it would look small.
  function home() {
    const { w: W, h: H } = box();
    const pad = Math.min(W, H) < 420 ? 14 : 28;
    const fit = (w, h) => ({ cell: Math.min((W - pad * 2) / w, (H - pad * 2) / h), x: w / 2, y: h / 2 });
    const e = extent();
    const boards = fit(e.w, e.h);
    const close = fit(Math.min(e.w, pattern.width + 2), Math.min(e.h, pattern.height + 2));
    const best = boards.cell >= close.cell * 0.6 ? boards : close;
    return { ...best, cell: snap(Math.min(MAX_CELL, Math.max(0.5, best.cell))) };
  }

  function view() {
    const fit = home();
    const cell = snap(Math.min(MAX_CELL, fit.cell * zoom));
    const { w: W, h: H } = box();
    const e = extent();
    const c = centre || { x: fit.x, y: fit.y };
    // Keep the pattern from being dragged out of sight.
    const keep = (v, side, full, middle) => (full * cell <= side ? (zoom === 1 ? middle : full / 2) : Math.min(Math.max(v, side / cell / 2 - 2), full - side / cell / 2 + 2));
    return {
      cell,
      x: zoom === 1 ? fit.x : keep(c.x, W, e.w, fit.x),
      y: zoom === 1 ? fit.y : keep(c.y, H, e.h, fit.y),
      maxZoom: Math.max(1, MAX_CELL / fit.cell),
      fit,
    };
  }

  function draw() {
    frame = 0;
    const { w: W, h: H } = box();
    if (!W || !H) return;
    const dpr = pixelRatio();
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!pattern) return;
    const v = view();
    const cell = v.cell * dpr;
    const ox = Math.round(canvas.width / 2 - v.x * cell);
    const oy = Math.round(canvas.height / 2 - v.y * cell);
    const e = extent();
    const line = Math.max(1, dpr);
    const labels = e.w > boardSize || e.h > boardSize;

    const gap = Math.min(cell * 0.12, 3 * dpr);
    for (let by = 0; by < e.h; by += boardSize) {
      for (let bx = 0; bx < e.w; bx += boardSize) {
        const side = boardSize * cell;
        ctx.beginPath();
        ctx.roundRect(ox + bx * cell + gap / 2 - (bx ? 0 : cell * 0.3), oy + by * cell + gap / 2 - (by ? 0 : cell * 0.3),
          side - gap + (bx ? 0 : cell * 0.3) + (bx + boardSize < e.w ? 0 : cell * 0.3),
          side - gap + (by ? 0 : cell * 0.3) + (by + boardSize < e.h ? 0 : cell * 0.3), Math.min(6 * dpr, cell));
        ctx.fillStyle = BOARD;
        ctx.fill();
        ctx.strokeStyle = BOARD_EDGE;
        ctx.lineWidth = line;
        ctx.stroke();
      }
    }
    paintBeads(ctx, pattern, cell, ox, oy, canvas.width, canvas.height, {
      extentW: e.w, extentH: e.h, numbers: numbers && v.cell >= NUMBERS_FROM, picked,
    });
    if (labels) {
      // Where one board ends and the next begins, over the beads.
      ctx.strokeStyle = '#111';
      ctx.lineWidth = line * 3;
      const lines = () => {
        ctx.beginPath();
        for (let x = boardSize; x < e.w; x += boardSize) {
          ctx.moveTo(ox + x * cell + 0.5, oy - cell * 0.3);
          ctx.lineTo(ox + x * cell + 0.5, oy + (e.h + 0.3) * cell);
        }
        for (let y = boardSize; y < e.h; y += boardSize) {
          ctx.moveTo(ox - cell * 0.3, oy + y * cell + 0.5);
          ctx.lineTo(ox + (e.w + 0.3) * cell, oy + y * cell + 0.5);
        }
        ctx.stroke();
      };
      lines();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = line;
      lines();
    }
    onView({ canZoomIn: zoom < v.maxZoom - 0.01, canZoomOut: zoom > 1.01, readable: v.cell >= NUMBERS_FROM });
  }

  const redraw = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };

  // Zoom, keeping the bead under (px, py) where it is.
  function zoomTo(next, px, py) {
    if (!pattern) return;
    const { w: W, h: H } = box();
    const before = view();
    const dx = (px ?? W / 2) - W / 2;
    const dy = (py ?? H / 2) - H / 2;
    const bead = { x: before.x + dx / before.cell, y: before.y + dy / before.cell };
    zoom = Math.min(before.maxZoom, Math.max(1, next));
    if (zoom < 1.02) {
      zoom = 1;
      centre = null;
    } else {
      const cell = snap(Math.min(MAX_CELL, before.fit.cell * zoom));
      centre = { x: bead.x - dx / cell, y: bead.y - dy / cell };
    }
    canvas.classList.toggle('zoomed', zoom > 1);
    redraw();
  }

  function moveBy(dx, dy) {
    const v = view();
    centre = { x: v.x - dx / v.cell, y: v.y - dy / v.cell };
    const kept = view();
    centre = { x: kept.x, y: kept.y };
    redraw();
  }

  const fingers = new Map();
  canvas.addEventListener('pointerdown', (e) => {
    fingers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    if (zoom > 1 || fingers.size > 1) canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', (e) => {
    const was = fingers.get(e.pointerId);
    if (!was || !pattern) return;
    const now = { x: e.offsetX, y: e.offsetY };
    if (fingers.size === 1) {
      if (zoom > 1) moveBy(now.x - was.x, now.y - was.y);
    } else {
      const other = [...fingers].find(([id]) => id !== e.pointerId)[1];
      const spread = (p) => Math.hypot(p.x - other.x, p.y - other.y) || 1;
      zoomTo((zoom * spread(now)) / spread(was), (now.x + other.x) / 2, (now.y + other.y) / 2);
    }
    fingers.set(e.pointerId, now);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    canvas.addEventListener(type, (e) => fingers.delete(e.pointerId));
  }
  // Pinching a phone would otherwise scroll or zoom the whole page.
  canvas.addEventListener('touchmove', (e) => {
    if (e.touches.length > 1 && e.cancelable) e.preventDefault();
  }, { passive: false });
  canvas.addEventListener('wheel', (e) => {
    const step = e.deltaMode === 1 ? 24 : 1;
    const out = e.deltaY > 0;
    if (!pattern || (out && zoom === 1)) return; // nothing further out: let the page scroll
    e.preventDefault();
    zoomTo(zoom * Math.exp((-e.deltaY * step) / (e.ctrlKey ? 120 : 420)), e.offsetX, e.offsetY);
  }, { passive: false });
  canvas.addEventListener('dblclick', (e) => zoomTo(zoom > 1 ? 1 : 3, e.offsetX, e.offsetY));
  canvas.addEventListener('keydown', (e) => {
    const move = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (e.key === '+' || e.key === '=') zoomTo(zoom * 1.5);
    else if (e.key === '-') zoomTo(zoom / 1.5);
    else if (e.key === '0') zoomTo(1);
    else if (move && zoom > 1) moveBy(...move);
    else return;
    e.preventDefault();
  });
  new ResizeObserver(redraw).observe(canvas);

  return {
    show(next, size) {
      const same = pattern && pattern.width === next.width && pattern.height === next.height && boardSize === size;
      pattern = next;
      boardSize = size;
      if (!same) {
        zoom = 1;
        centre = null;
        canvas.classList.remove('zoomed');
      }
      redraw();
    },
    zoomIn: () => zoomTo(zoom * 1.6),
    zoomOut: () => zoomTo(zoom / 1.6),
    fit: () => zoomTo(1),
    /** Turning numbers on also zooms in far enough to read them. */
    setNumbers(on) {
      numbers = on;
      if (on && pattern) {
        const { cell } = view();
        if (cell < NUMBERS_FROM) return zoomTo((zoom * (NUMBERS_FROM + 3)) / cell);
      }
      redraw();
    },
    /** Fades all colours but these (a set of indexes); an empty set shows everything. */
    showOnly(next) {
      picked = next;
      redraw();
    },
  };
}
