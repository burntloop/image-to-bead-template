import { BOARDS, layoutBoards } from './boards.js';
import { ciede2000 } from './color.js';
import { toLab } from './describe.js';
import { createEngine, serveAsWorker } from './engine.js';
import { loadImage, PictureError } from './load-image.js';
import { PALETTES, getPalette } from './palettes.js';
import { createPreview, inkOn, patternPicture } from './preview.js';
import { SAMPLE_SVG, SAMPLE_TITLE } from './sample.js';

// The same script runs as the page and, started again from its own text, as the background worker.
if (typeof document === 'undefined') serveAsWorker();
else main(document.currentScript?.textContent);

function main(ownSource) {
  const $ = (id) => document.getElementById(id);
  const PITCH_CM = { mini: 0.26, standard: 0.5 };
  const MATCH = 'image';
  const FINE = { brightness: 0, contrast: 0, saturation: 0, cleanup: 1, dither: false, trim: true };
  const SLIDERS = [
    ['cleanup', 'Tidy up stray beads', 0, 3, ['Off', 'Light', 'Medium', 'Strong']],
    ['brightness', 'Brightness', -100, 100],
    ['contrast', 'Contrast', -100, 100],
    ['saturation', 'Color strength', -100, 100],
  ];
  const SAME_COLOUR = 8; // CIEDE2000; about as close as two colours of one pattern get
  const KEPT_IMAGE = 1.5e6; // longest data URL worth carrying over a page reload

  const state = {
    board: 'mini',
    beads: MATCH,
    size: { mode: 'auto', width: 0 }, // auto | fit (one board) | native | width
    maxColors: 16,
    background: 'auto',
    sampling: 'auto',
    ...FINE,
    unused: {}, // palette id -> [{ code, name, hex }]
    title: SAMPLE_TITLE,
    paper: 'letter',
    skip: true,
    guides: false,
    picked: [], // codes of the colours to show; none = all
    fade: false, // the others, in the PDF
  };
  let picture = null; // { width, height, data, blank }
  let kept = null; // { name, dataUrl } of the user's own picture
  let analysis = null;
  let pattern = null;

  const engine = createEngine(ownSource);
  const preview = createPreview($('preview'), {
    onView({ canZoomIn, canZoomOut, readable }) {
      $('zoom-in').disabled = !canZoomIn;
      $('zoom-out').disabled = !canZoomOut;
      if ($('numbers').checked && !readable) $('numbers').checked = false;
    },
  });

  // --- Small helpers -------------------------------------------------------------------------

  function el(tag, props = {}, ...children) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  }
  const count = (n, one, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;
  const palette = () => (state.beads === MATCH ? null : getPalette(state.beads));
  const beadSize = () => BOARDS[state.board].beads;
  const unused = () => state.unused[state.beads] || [];
  function show(node, message) {
    node.textContent = message;
    node.hidden = !message;
  }

  // --- The colours someone owns, per bead range -----------------------------------------------

  const ownedCache = new Map();
  const ownedKey = (id) => `bead-pattern-maker:owned:${id}`;
  function owned(id) {
    if (!ownedCache.has(id)) {
      let codes = null;
      try {
        codes = JSON.parse(localStorage.getItem(ownedKey(id)));
      } catch { /* storage is off or damaged: start from the usual set */ }
      const usual = getPalette(id).colors.filter((c) => !c.special).map((c) => c.code);
      ownedCache.set(id, new Set(Array.isArray(codes) ? codes : usual));
    }
    return ownedCache.get(id);
  }
  function saveOwned(id) {
    try {
      localStorage.setItem(ownedKey(id), JSON.stringify([...owned(id)]));
    } catch { /* remembered until the page closes */ }
  }

  // --- Making the pattern ---------------------------------------------------------------------

  function sizeOptions() {
    const { mode, width } = state.size;
    const one = BOARDS[state.board].size;
    if (mode === 'width') return { width };
    const native = analysis?.pixelGrid && Math.max(analysis.suggested.width, analysis.suggested.height) <= 200;
    if (mode === 'native' || (mode === 'auto' && native)) return {};
    return { width: one, height: one };
  }

  function convertOptions() {
    const { maxColors, background, sampling, cleanup, dither, trim, brightness, contrast, saturation } = state;
    const options = { ...sizeOptions(), beadSize: beadSize(), maxColors, background, sampling, cleanup, dither, trim, brightness, contrast, saturation };
    const range = palette();
    if (!range) return { ...options, colors: MATCH, exclude: unused().map(({ hex, name }) => ({ hex, name })) };
    const mine = owned(range.id);
    const out = new Set(unused().map((c) => c.code));
    return { ...options, colors: range.colors.filter((c) => mine.has(c.code) && !out.has(c.code)).map(({ code, name, hex }) => ({ code, name, hex })) };
  }

  let timer = 0;
  let running = false;
  let again = false;
  function update(delay = 0) {
    clearTimeout(timer);
    say(''); // what was saved is no longer what is on screen
    $('download').disabled = true;
    timer = setTimeout(convert, delay);
  }

  async function convert() {
    if (!picture) return;
    if (running) {
      again = true;
      return;
    }
    const options = convertOptions();
    if (Array.isArray(options.colors) && !options.colors.length) {
      show($('blank'), 'No colors left to use. Tick some under My colors, or bring one back.');
      return;
    }
    running = true;
    again = false;
    const slow = setTimeout(() => ($('busy').hidden = false), 250);
    try {
      const next = await engine.convert(options);
      if (!again) {
        pattern = next;
        render();
      }
    } catch (error) {
      console.error(error);
      show($('blank'), 'Something went wrong with this picture. Try another size or picture.');
    } finally {
      clearTimeout(slow);
      running = false;
      if (again) convert();
      else $('busy').hidden = true;
    }
  }

  // --- Showing it -----------------------------------------------------------------------------

  const usedBoards = () => {
    const { boards } = layoutBoards(pattern, state.board);
    const filled = boards.filter((b) => b.beadCount > 0).length;
    return state.skip && filled ? filled : boards.length;
  };

  function render() {
    const nothing = picture.blank ? 'This picture is completely see-through, so there is nothing to bead. Try another one.' : 'Nothing left to bead here. Try Background: Keep, or another picture.';
    show($('blank'), pattern.totalBeads ? '' : nothing);
    preview.show(pattern, BOARDS[state.board].size);
    $('download').disabled = !pattern.totalBeads;
    renderSize();
    renderBackground();
    renderColours();
    renderFacts();
  }

  function renderBackground() {
    const names = state.background === 'auto' ? pattern.info.background?.names : null;
    $('background-gone').hidden = !names;
    if (names) $('background-text').textContent = `Removed the plain ${names.join(' and ').toLowerCase()} background.`;
  }

  function renderFacts() {
    const boards = usedBoards();
    $('facts').replaceChildren(
      el('b', { textContent: count(pattern.totalBeads, 'bead') }),
      `${count(pattern.colors.length, 'color')}, ${count(boards, `${beadSize()} board`)}`,
    );
  }

  function renderSize() {
    const { width, height } = pattern;
    const one = BOARDS[state.board].size;
    const tallest = Math.max(1, Math.min(400, Math.floor((400 * width) / height)));
    $('width').max = tallest;
    if (document.activeElement !== $('width')) $('width').value = width;
    $('width-slider').max = Math.min(tallest, Math.max(one * 4, width));
    if (!sliding) $('width-slider').value = width;

    const cm = [width, height].map((n) => n * PITCH_CM[beadSize()]);
    const round = (v) => (v < 10 ? Math.round(v * 10) / 10 : Math.round(v));
    const measure = (sides, unit) => `${round(sides[0])}\u00a0x\u00a0${round(sides[1])}\u00a0${unit}`;
    const capped = state.size.mode === 'width' && width < state.size.width ? ' This is as big as this picture can go.' : '';
    $('size-text').textContent = `${width} x ${height} beads, ${count(usedBoards(), 'board')}, about ${measure(cm, 'cm')} (${measure(cm.map((v) => v / 2.54), 'in')}).${capped}`;

    const native = analysis?.pixelGrid ? analysis.suggested : null;
    const picks = [
      ['Fit 1 board', { mode: 'fit' }, Math.max(width, height) === one || (state.size.mode === 'fit')],
      ['2 boards wide', { mode: 'width', boards: 2 }, width === one * 2],
      ['3 boards wide', { mode: 'width', boards: 3 }, width === one * 3],
    ];
    if (native && Math.max(native.width, native.height) <= 200) {
      picks.unshift(['1 bead per pixel', { mode: 'native' }, width === native.width && height === native.height]);
    }
    const focus = [...$('sizes').children].indexOf(document.activeElement);
    $('sizes').replaceChildren(...picks.map(([text, size, on]) => {
      const button = el('button', { type: 'button', className: 'pill', textContent: text });
      button.setAttribute('aria-pressed', String(on));
      button.onclick = () => {
        // The board may have changed since these buttons were drawn.
        state.size = { mode: size.mode, width: (size.boards || 0) * BOARDS[state.board].size };
        update();
      };
      return button;
    }));
    $('sizes').children[focus]?.focus();
  }

  /** Where a picked colour is in this pattern, or -1. The picture's own colours shift a little with the size, so there the closest will do. */
  function indexOfPick(code) {
    const exact = pattern.colors.findIndex((c) => c.code === code);
    if (exact >= 0 || state.beads !== MATCH || unused().some((c) => c.code === code)) return exact;
    const gaps = pattern.colors.map((c) => ciede2000(toLab(c.hex), toLab(code)));
    const least = Math.min(...gaps);
    return least < SAME_COLOUR ? gaps.indexOf(least) : -1;
  }
  /** The picked colours that this pattern has, as indexes. */
  const picked = () => new Set(state.picked.map(indexOfPick).filter((i) => i >= 0));

  function pick(codes) {
    state.picked = codes;
    if (state.fade) say('');
    renderPicked();
  }

  function renderPicked() {
    const on = picked();
    for (const id of ['show-list', 'colour-list']) {
      $(id).querySelectorAll('.swatch').forEach((swatch, i) => swatch.setAttribute('aria-pressed', String(on.has(i))));
    }
    $('show').classList.toggle('on', on.size > 0);
    const others = on.size > 0 && on.size < pattern.colors.length;
    if (!others) state.fade = false; // so that a later pick does not quietly give an incomplete PDF
    $('fade').checked = state.fade;
    $('fade-row').hidden = !others;
    preview.showOnly(others ? on : new Set());
  }

  function colourSwatch(c, i, label = `${i + 1}, ${c.name}`) {
    const swatch = el('button', { type: 'button', className: 'swatch', textContent: i + 1, title: label });
    swatch.style.background = c.hex;
    swatch.style.color = inkOn(c.hex);
    swatch.setAttribute('aria-label', label);
    swatch.onclick = () => {
      const on = picked();
      if (!on.delete(i)) on.add(i);
      pick([...on].map((n) => pattern.colors[n].code));
    };
    return swatch;
  }

  function renderColours() {
    $('list-title').textContent = count(pattern.colors.length, 'color');
    $('list-hint').hidden = !pattern.colors.length;
    $('colour-list').replaceChildren(...pattern.colors.map((c, i) => {
      const what = el('div', { className: 'what' }, el('b', { textContent: c.name }), ` - ${count(c.count, 'bead')}`);
      const code = c.code === c.name ? '' : c.code;
      const detail = [code, c.note].filter(Boolean).join('. ');
      if (detail) what.append(el('small', { textContent: detail }));
      const drop = el('button', { type: 'button', className: 'drop-colour', textContent: 'Don\u2019t use', disabled: pattern.colors.length < 2 });
      drop.setAttribute('aria-label', `Don\u2019t use ${c.name}`);
      drop.hidden = pattern.colors.length < 2;
      drop.onclick = () => {
        state.unused[state.beads] = [...unused(), { code: c.code, name: c.name, hex: c.hex }];
        renderUnused();
        update();
        $('unused-list').lastElementChild?.querySelector('button')?.focus({ preventScroll: true });
      };
      return el('li', {}, colourSwatch(c, i, `${i + 1}, ${c.name}: show in the preview`), what, drop);
    }));
    $('show-list').replaceChildren(...pattern.colors.map((c, i) => colourSwatch(c, i)));
    renderPicked();
    showMore();
  }

  function renderUnused() {
    $('unused').hidden = !unused().length;
    $('unused-list').replaceChildren(...unused().map((c) => {
      const dot = el('span', { className: 'dot' });
      dot.style.background = c.hex;
      const back = el('button', { type: 'button', className: 'pill' }, dot, `Use ${c.name} again`);
      back.onclick = () => {
        state.unused[state.beads] = unused().filter((u) => u.code !== c.code);
        renderUnused();
        update();
      };
      return el('li', {}, back);
    }));
  }

  function renderBeads() {
    const fits = (p) => p.beadSize === beadSize() || p.beadSize === 'both';
    const option = (p) => el('option', { value: p.id, textContent: p.name });
    const group = (label, list) => {
      const node = el('optgroup', { label });
      node.append(...list.map(option));
      return node;
    };
    const [here, other] = beadSize() === 'mini' ? ['Mini beads', 'Standard 5mm beads'] : ['Standard 5mm beads', 'Mini beads'];
    $('beads').replaceChildren(
      el('option', { value: MATCH, textContent: 'Match the image (any brand)' }),
      group(here, PALETTES.filter(fits)),
      group(other, PALETTES.filter((p) => !fits(p))),
    );
    $('beads').value = state.beads;
    const range = palette();
    show($('beads-note'), range ? range.note || '' : `Uses the picture\u2019s own colors, so you can pick your closest bead by eye. A similar ${beadSize() === 'mini' ? 'Perler Mini, Mard or Artkal' : 'Perler, Artkal or Hama'} bead is named where there is one.`);
    $('owned').hidden = !range;
    if (range) renderOwned();
    renderUnused();
  }

  function renderOwned() {
    const range = palette();
    const mine = owned(range.id);
    const plain = (text) => text.toLowerCase().replaceAll('grey', 'gray'); // brands spell it either way
    const find = plain($('owned-search').value.trim());
    countOwned();
    const shown = range.colors.filter((c) => plain(`${c.name} ${c.code}`).includes(find));
    $('owned-list').replaceChildren(...shown.map((c) => {
      const box = el('input', { type: 'checkbox', checked: mine.has(c.code), value: c.code });
      box.onchange = () => {
        if (box.checked) mine.add(c.code);
        else mine.delete(c.code);
        ownedChanged();
      };
      const dot = el('span', { className: 'dot' });
      dot.style.background = c.hex;
      const text = el('span', {}, c.name, ' ', el('small', { textContent: [c.code === c.name ? '' : c.code, c.special ? 'special finish' : ''].filter(Boolean).join(', ') }));
      return el('label', {}, box, dot, text);
    }));
    if (!shown.length) $('owned-list').append(el('p', { className: 'note', textContent: 'No color matches that.' }));
    return shown;
  }

  function countOwned() {
    const { id, colors } = palette();
    $('owned-count').textContent = `${colors.filter((c) => owned(id).has(c.code)).length} of ${colors.length}`;
  }

  function ownedChanged() {
    saveOwned(state.beads);
    countOwned();
    update(250);
  }

  function renderOriginal() {
    const full = el('canvas', { width: picture.width, height: picture.height });
    full.getContext('2d').putImageData(new ImageData(picture.data, picture.width, picture.height), 0, 0);
    const scale = Math.min(1, 340 / picture.width, 220 / picture.height);
    const small = $('original');
    small.width = Math.max(1, Math.round(picture.width * scale));
    small.height = Math.max(1, Math.round(picture.height * scale));
    const ctx = small.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(full, 0, 0, small.width, small.height);
  }

  /** Puts every control in line with `state`. */
  function syncControls() {
    for (const input of document.querySelectorAll('[name=board]')) input.checked = input.value === state.board;
    $('colours').value = state.maxColors;
    $('colours-out').textContent = state.maxColors;
    for (const id of ['background', 'sampling', 'paper', 'title']) $(id).value = state[id];
    for (const id of ['dither', 'trim', 'skip', 'guides']) $(id).checked = state[id];
    for (const [id, , , , words] of SLIDERS) {
      $(id).value = state[id];
      $(`${id}-out`).textContent = words?.[state[id]] ?? state[id];
    }
    $('drop-title').textContent = kept ? 'Change picture' : 'Add your picture';
    $('drop').classList.toggle('has', !!kept);
    renderBeads();
  }

  // --- Getting a picture ----------------------------------------------------------------------

  const titleFrom = (name) => {
    const words = (name || '').replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_\s-]+/g, ' ').trim();
    return words ? words[0].toUpperCase() + words.slice(1) : 'My pattern';
  };

  let latest = 0;
  /** `fresh`: start with the picture's own size and background, and no colours ruled out for the last one. */
  async function openPicture(file, { mine = true, title, fresh = false } = {}) {
    const turn = ++latest;
    show($('picture-error'), '');
    const slow = setTimeout(() => {
      if (turn === latest) $('busy').hidden = false; // a picture given up on must not say so after its successor is done
    }, 250);
    try {
      const { damaged, ...next } = await loadImage(file);
      if (turn !== latest) return false; // someone picked another file meanwhile; the engine must not get this one
      const found = await engine.setImage(next);
      if (turn !== latest) return false;
      picture = next;
      analysis = found;
      kept = mine ? { name: file.name || '' } : null;
      if (title !== undefined) state.title = title;
      if (fresh) Object.assign(state, { size: { mode: 'auto', width: 0 }, unused: {}, background: 'auto', picked: [] });
      if (damaged) show($('picture-error'), 'Part of this picture seems to be missing or damaged, as if it was only half downloaded. The pattern shows what could be read. Try saving the picture again.');
      if (mine) keepForReload(file, kept);
      renderOriginal();
      syncControls();
      update();
      return true;
    } catch (error) {
      if (turn !== latest) return false;
      if (!(error instanceof PictureError)) console.error(error);
      show($('picture-error'), error instanceof PictureError ? error.message : 'This picture couldn\u2019t be used. Try saving it as a JPG or PNG.');
      $('picture-error').scrollIntoView({ block: 'nearest' });
      // The engine may already hold the new picture; put the one on screen back.
      if (picture) engine.setImage(picture).catch(() => {});
      return false;
    } finally {
      clearTimeout(slow);
      if (!running && turn === latest) $('busy').hidden = true;
    }
  }

  const addPicture = (file) => openPicture(file, { title: titleFrom(file.name), fresh: true });

  function keepForReload(file, entry) {
    if (!window.claude?.hot || file.size > KEPT_IMAGE * 0.74) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result.length <= KEPT_IMAGE) entry.dataUrl = reader.result;
    };
    reader.readAsDataURL(file);
  }

  const sampleFile = () => new File([SAMPLE_SVG], 'toucan.svg', { type: 'image/svg+xml' });

  $('file').onchange = () => {
    const [file] = $('file').files;
    $('file').value = '';
    if (file) addPicture(file);
  };
  const carriesFile = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  let dragTimer = 0;
  addEventListener('dragover', (e) => {
    if (!carriesFile(e)) return;
    e.preventDefault();
    $('over').hidden = false;
    clearTimeout(dragTimer);
    dragTimer = setTimeout(() => ($('over').hidden = true), 400); // dragover repeats while the file is over the page
  });
  addEventListener('drop', (e) => {
    if (e.target.matches?.('input[type=text], input[type=search]') && !carriesFile(e)) return;
    e.preventDefault();
    $('over').hidden = true;
    const [file] = e.dataTransfer?.files || [];
    if (file) addPicture(file);
    else show($('picture-error'), 'That wasn\u2019t a picture file. Save the picture to your device first, then drop it here.');
  });
  addEventListener('paste', (e) => {
    const file = [...(e.clipboardData?.files || [])][0];
    if (!file) return;
    e.preventDefault();
    addPicture(file.name && file.name !== 'image.png' ? file : new File([file], '', { type: file.type }));
  });

  // --- Controls -------------------------------------------------------------------------------

  $('sliders').append(...SLIDERS.map(([id, label, min, max, words]) => {
    const input = el('input', { type: 'range', id, min, max, step: 1 });
    const row = el('div', { className: 'title-row' }, el('label', { className: 'title', htmlFor: id, textContent: label }), el('output', { id: `${id}-out` }));
    input.oninput = () => {
      state[id] = +input.value;
      $(`${id}-out`).textContent = words?.[state[id]] ?? state[id];
      update(150);
    };
    return el('div', {}, row, input);
  }));

  for (const input of document.querySelectorAll('[name=board]')) {
    input.onchange = () => {
      state.board = input.value;
      renderBeads();
      update();
    };
  }
  $('beads').onchange = () => {
    state.beads = $('beads').value;
    state.picked = [];
    $('owned-search').value = '';
    renderBeads();
    update();
  };
  $('owned-search').oninput = renderOwned;
  for (const [id, on] of [['owned-all', true], ['owned-none', false]]) {
    $(id).onclick = () => {
      const mine = owned(state.beads);
      for (const c of renderOwned()) {
        if (on) mine.add(c.code);
        else mine.delete(c.code);
      }
      renderOwned();
      ownedChanged();
    };
  }

  let sliding = false;
  function setWidth(value, delay) {
    const width = Math.round(value);
    if (!(width >= 1)) return;
    state.size = { mode: 'width', width: Math.min(400, width) };
    update(delay);
  }
  $('width-slider').oninput = () => {
    sliding = true;
    $('width').value = $('width-slider').value;
    setWidth(+$('width-slider').value, 120);
  };
  $('width-slider').onchange = () => (sliding = false);
  $('width').oninput = () => setWidth(+$('width').value, 400);
  $('width').onblur = () => pattern && !again && !running && (state.size.mode !== 'width' || state.size.width === pattern.width || $('width').value === '') && ($('width').value = pattern.width);

  $('colours').oninput = () => {
    state.maxColors = +$('colours').value;
    $('colours-out').textContent = state.maxColors;
    update(150);
  };
  for (const id of ['background', 'sampling']) {
    $(id).onchange = () => {
      state[id] = $(id).value;
      update();
    };
  }
  $('background-keep').onclick = () => {
    state.background = 'keep';
    $('background').value = 'keep';
    $('background-gone').hidden = true;
    $('background').focus({ preventScroll: true });
    update();
  };
  for (const id of ['dither', 'trim']) {
    $(id).onchange = () => {
      state[id] = $(id).checked;
      update();
    };
  }
  $('reset').onclick = () => {
    Object.assign(state, FINE);
    syncControls();
    update();
  };
  $('title').oninput = () => {
    state.title = $('title').value;
    say('');
  };
  $('paper').onchange = () => {
    state.paper = $('paper').value;
    say('');
  };
  $('guides').onchange = () => {
    state.guides = $('guides').checked;
    say('');
  };
  $('fade').onchange = () => {
    state.fade = $('fade').checked;
    say('');
  };
  $('skip').onchange = () => {
    state.skip = $('skip').checked;
    say('');
    if (pattern) {
      renderSize();
      renderFacts();
    }
  };

  // A finger that lands on a slider to scroll the page moves the slider first, then the browser cancels the touch.
  for (const slider of document.querySelectorAll('input[type=range]')) {
    let before = {};
    slider.addEventListener('pointerdown', () => (before = { value: slider.value, size: state.size }));
    slider.addEventListener('pointercancel', () => {
      if (slider.value !== before.value) {
        slider.value = before.value;
        slider.dispatchEvent(new Event('input'));
        state.size = before.size; // an automatic size stays automatic
      }
      sliding = false;
    });
  }

  $('zoom-in').onclick = preview.zoomIn;
  $('zoom-out').onclick = preview.zoomOut;
  $('zoom-fit').onclick = preview.fit;
  $('show-all').onclick = () => {
    pick([]);
    const list = $('show-list');
    const edge = list.getBoundingClientRect().left + (list.scrollLeft > 2 ? 32 : 0); // clear of the fading end
    [...list.children].find((swatch) => swatch.getBoundingClientRect().left >= edge)?.focus({ preventScroll: true });
  };
  /** Fades the row of colours out at the ends where there are more. */
  function showMore() {
    const { scrollLeft, scrollWidth, clientWidth, classList } = $('show-list');
    classList.toggle('before', scrollLeft > 2);
    classList.toggle('after', scrollLeft + clientWidth < scrollWidth - 2);
  }
  $('show-list').onscroll = showMore;
  new ResizeObserver(showMore).observe($('show-list'));
  $('show-list').addEventListener('wheel', (e) => {
    // A mouse wheel only turns up and down.
    const before = $('show-list').scrollLeft;
    if (e.deltaX || e.ctrlKey) return;
    $('show-list').scrollLeft += e.deltaY * (e.deltaMode === 1 ? 24 : 1);
    if ($('show-list').scrollLeft !== before) e.preventDefault();
  }, { passive: false });
  $('numbers').onchange = () => preview.setNumbers($('numbers').checked);

  // --- Saving ---------------------------------------------------------------------------------

  // On claude.ai the page may only save files through the host, which can take a minute to answer.
  const host = { asked: false, downloads: null, ready: Promise.resolve(null) };
  if (window.claude?.use) {
    host.asked = true;
    host.ready = Promise.resolve(window.claude.use('downloads')).then((d) => (host.downloads = d), () => null);
  }

  function say(message, bad = false) {
    $('save-note').textContent = message;
    $('save-note').classList.toggle('bad', bad);
  }

  async function save(filename, blob) {
    if (host.asked) {
      const patience = new Promise((resolve) => setTimeout(resolve, 5000, 'waiting'));
      const answer = host.downloads || await Promise.race([host.ready, patience]);
      if (answer === 'waiting') return say('Saving isn\u2019t ready yet. Try again in a moment.', true);
      if (!answer) return say('PDFs can\u2019t be saved from this view. Ask whoever shared this page for the web link or the file version. Download PDF works in both.', true);
      try {
        await answer.save({ filename, data: blob });
      } catch {
        return say('The PDF wasn\u2019t saved. Press Download PDF to try again.', true);
      }
      return say(`Saved ${filename}.`);
    }
    const url = URL.createObjectURL(blob);
    const link = el('a', { href: url, download: filename });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return say(`${filename} is in your downloads.`);
  }

  $('download').onclick = async () => {
    const button = $('download');
    if (!pattern?.totalBeads || button.dataset.busy) return;
    button.dataset.busy = '1';
    button.textContent = 'Making your PDF';
    say('');
    try {
      const title = state.title.trim() || 'Bead pattern';
      const boardId = state.board; // it can be switched while the PDF is being made
      const some = state.fade;
      const bytes = await engine.pdf({
        pattern, title, boardId, brand: palette()?.brand || '', paper: state.paper,
        skipEmptyBoards: state.skip, guides: state.guides, previewImage: patternPicture(pattern),
        picked: some ? [...picked()] : null,
      });
      const slug = title.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
      await save(`${slug || 'bead-pattern'}-${boardId}${some ? '-some-colors' : ''}.pdf`, new Blob([bytes], { type: 'application/pdf' }));
    } catch (error) {
      console.error(error);
      say('The PDF couldn\u2019t be made. Try a smaller size.', true);
    } finally {
      delete button.dataset.busy;
      button.textContent = 'Download PDF';
    }
  };

  // --- Start ----------------------------------------------------------------------------------

  // claude.ai reloads the page when it is republished; carry the work across.
  window.claude?.hot?.snapshot?.(() => ({ v: 1, state, picture: kept?.dataUrl ? kept : null, mine: !!kept }));

  async function start(saved) {
    if (saved?.v === 1) {
      for (const key of Object.keys(state)) if (typeof saved.state?.[key] === typeof state[key]) state[key] = saved.state[key];
      if (state.beads !== MATCH && !getPalette(state.beads)) state.beads = MATCH;
      if (!BOARDS[state.board]) state.board = 'mini';
      for (const c of state.unused[MATCH] || []) c.name = c.name.replace('rey', 'ray'); // names from before 'gray' was spelled this way
    }
    syncControls();
    if (saved?.picture?.dataUrl) {
      try {
        const [head, body] = saved.picture.dataUrl.split(',');
        const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
        const file = new File([bytes], saved.picture.name, { type: /^data:([^;,]*)/.exec(head)[1] });
        if (await openPicture(file)) return;
      } catch (error) {
        console.error(error);
      }
    }
    if (saved?.mine) {
      Object.assign(state, { size: { mode: 'auto', width: 0 }, unused: {}, picked: [] });
      openPicture(sampleFile(), { mine: false, title: SAMPLE_TITLE })
        .then(() => show($('picture-error'), 'The page was updated and your picture was too big to keep. Please add it again.'));
    } else openPicture(sampleFile(), { mine: false });
  }
  if (window.claude?.hot?.ready) window.claude.hot.ready(start);
  else start({});
}
