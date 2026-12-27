// Drives the built page in a real browser, from file:// as a user would open it. Run `npm run build` first.
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const root = path.join(__dirname, '..');
const PAGE = pathToFileURL(path.join(root, 'bead-pattern-maker.html')).href;
const fixture = (name) => path.join(__dirname, 'fixtures', name);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bead-e2e-'));
const hasPdfText = spawnSync('pdftotext', ['-v']).error === undefined;

const tests = [];
const test = (name, run, options = {}) => tests.push({ name, run, options });

const settled = (page) => page.waitForFunction(() => !document.getElementById('download').disabled && document.getElementById('busy').hidden);

async function upload(page, file, title) {
  await page.setInputFiles('#file', file);
  await page.waitForFunction((t) => document.getElementById('title').value === t, title);
  await settled(page);
}

/** What the page tells the user about the current pattern. */
const readUi = (page) => page.evaluate(() => {
  const int = (s) => +s.replace(/,/g, '');
  const [, w, h, boards] = /^(\d+) x (\d+) beads, ([\d,]+) board/.exec(document.getElementById('size-text').textContent);
  return {
    width: +w,
    height: +h,
    boards: int(boards),
    total: int(document.querySelector('#facts b').textContent.split(' ')[0]),
    colors: [...document.querySelectorAll('#colour-list li')].map((li) => ({
      name: li.querySelector('b').textContent,
      count: int(/- ([\d,]+) bead/.exec(li.querySelector('.what').textContent)[1]),
      detail: li.querySelector('small')?.textContent || '',
      background: li.querySelector('.swatch').style.background,
    })),
  };
});

async function change(page, act) {
  await act();
  await page.waitForTimeout(500);
  await settled(page);
  return readUi(page);
}

async function download(page) {
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#download')]);
  const to = path.join(tmp, file.suggestedFilename());
  await file.saveAs(to);
  await settled(page);
  return to;
}

function checkPdf(file, ui, { boardLabel, title }) {
  const head = fs.readFileSync(file).subarray(0, 5).toString();
  assert.equal(head, '%PDF-');
  if (!hasPdfText) return console.log('    (pdftotext not found: PDF contents not checked)');
  const out = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8', maxBuffer: 1e8 });
  assert.equal(out.status, 0, out.stderr);
  const pages = out.stdout.split('\f').slice(0, -1);
  assert.ok(pages[0].includes(title), `cover shows "${title}"`);
  assert.match(pages[0], new RegExp(`Total Beads:\\s+${ui.total}\\b`));
  assert.match(pages[0], new RegExp(`Total Colors:\\s+${ui.colors.length}\\b`));
  assert.match(pages[0], new RegExp(`Pattern Size:\\s+${ui.width}x${ui.height}\\b`));
  assert.ok(pages[0].includes(`Using ${ui.boards} ${boardLabel} Pegboard${ui.boards === 1 ? '' : 's'}`));
  const listed = pages.filter((p) => /^\s*Colors \d+ - \d+ of/.test(p)).join('\n');
  for (const c of ui.colors) {
    const line = listed.split('\n').find((l) => l.includes(`${c.name} (`) || l.includes(`${c.name} - ${c.count}`));
    assert.ok(line && line.trim().endsWith(`- ${c.count}`), `${c.name} - ${c.count} is in the PDF: ${line}`);
  }
  const boards = pages.filter((p) => /^\s*Board: /.test(p));
  assert.equal(boards.length, ui.boards);
  const printed = ui.colors.map(() => 0);
  for (const page of boards) {
    const grid = page.split('\n').slice(1).filter((l) => /^[\sX\d]+$/.test(l)).join(' ');
    for (const n of grid.match(/\d+/g) || []) printed[n - 1]++;
  }
  assert.deepEqual(printed, ui.colors.map((c) => c.count), 'numbers printed on the boards');
}

test('opens with the sample drawing and gives a matching PDF', async (page) => {
  const ui = await readUi(page);
  assert.equal(ui.width, 50);
  assert.equal(ui.boards, 1);
  assert.ok(ui.colors.length >= 6 && ui.colors.length <= 16);
  assert.equal(await page.inputValue('#beads'), 'image');
  const file = await download(page);
  assert.equal(path.basename(file), 'toucan-mini.pdf');
  checkPdf(file, ui, { boardLabel: 'Mini (50x50)', title: 'Toucan' });
});

test('pixel art becomes one bead per pixel, in its own colours', async (page) => {
  const { spriteColors } = JSON.parse(fs.readFileSync(fixture('manifest.json')));
  for (const [file, title] of [['sprite-13x.png', 'Sprite 13x'], ['sprite-7.4x.png', 'Sprite 7.4x'], ['sprite-bg-q75.jpg', 'Sprite bg q75']]) {
    await upload(page, fixture(file), title);
    const ui = await readUi(page);
    assert.deepEqual([ui.width, ui.height, ui.colors.length], [24, 28, 8], file);
    if (file.endsWith('png')) {
      const codes = ui.colors.map((c) => c.detail.slice(0, 7)).sort();
      assert.deepEqual(codes, Object.values(spriteColors).sort());
    }
  }
});

test('changing the board refits, but never touches a size the user chose', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  let ui = await readUi(page);
  assert.equal(Math.max(ui.width, ui.height), 50);
  ui = await change(page, () => page.check('[name=board][value=standard]'));
  assert.equal(Math.max(ui.width, ui.height), 29);
  assert.equal(ui.boards, 1);
  checkPdf(await download(page), ui, { boardLabel: 'Standard (29x29)', title: 'Cartoon white' });

  ui = await change(page, () => page.fill('#width', '70'));
  assert.equal(ui.width, 70);
  assert.ok(ui.boards >= 6);
  checkPdf(await download(page), ui, { boardLabel: 'Standard (29x29)', title: 'Cartoon white' });
  ui = await change(page, () => page.check('[name=board][value=mini]'));
  assert.equal(ui.width, 70);
  ui = await change(page, () => page.click('text=2 boards wide'));
  assert.equal(ui.width, 100);
  ui = await change(page, () => page.click('text=Fit 1 board'));
  assert.equal(Math.max(ui.width, ui.height), 50);
  ui = await change(page, () => page.evaluate(() => {
    document.querySelector('[name=board][value=standard]').click();
    [...document.querySelectorAll('#sizes button')].find((b) => b.textContent === '2 boards wide').click();
  }));
  assert.equal(ui.width, 58, 'uses the board just chosen');
});

test('52 x 52 boards are mini boards with room for more', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  let ui = await change(page, () => page.check('[name=board][value=mini52]'));
  assert.equal(Math.max(ui.width, ui.height), 52);
  assert.match(await page.textContent('#facts'), /1 mini board$/);
  assert.match(await page.textContent('#beads-note'), /Perler Mini/);
  assert.equal(await page.locator('#beads optgroup').first().getAttribute('label'), 'Mini beads');
  let file = await download(page);
  assert.equal(path.basename(file), 'cartoon-white-mini52.pdf');
  checkPdf(file, ui, { boardLabel: 'Mini (52x52)', title: 'Cartoon white' });
  ui = await change(page, () => page.click('text=2 boards wide'));
  assert.equal(ui.width, 104);
  checkPdf(await download(page), ui, { boardLabel: 'Mini (52x52)', title: 'Cartoon white' });
});

test('an unwanted colour goes to its neighbours and can be brought back', async (page) => {
  await upload(page, fixture('cartoon-transparent.png'), 'Cartoon transparent');
  const before = await readUi(page);
  const cream = before.colors.find((c) => c.name === 'Cream');
  const after = await change(page, () => page.click('[aria-label="Don\u2019t use Cream"]'));
  assert.equal(after.total, before.total);
  assert.equal(after.colors.length, before.colors.length - 1);
  const white = (ui) => ui.colors.find((c) => c.name === 'White').count;
  assert.equal(white(after), white(before) + cream.count);
  checkPdf(await download(page), after, { boardLabel: 'Mini (50x50)', title: 'Cartoon transparent' });
  assert.deepEqual(await change(page, () => page.click('text=Use Cream again')), before);
});

test('bead ranges: names, codes, unwanted colours and My colours', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  assert.ok(await page.isHidden('#owned'));
  let ui = await change(page, () => page.selectOption('#beads', 'perler'));
  assert.ok(ui.colors.every((c) => /^80-\d+$/.test(c.detail)));
  checkPdf(await download(page), ui, { boardLabel: 'Mini (50x50)', title: 'Cartoon white' });
  const first = ui.colors[0].name;
  ui = await change(page, () => page.click('#colour-list li:first-child .drop-colour'));
  assert.ok(!ui.colors.some((c) => c.name === first));

  await page.click('#owned summary');
  assert.match(await page.textContent('#owned-count'), /^102 of 103$/);
  for (const spelling of ['gray', 'Grey']) {
    await page.fill('#owned-search', spelling);
    assert.equal(await page.locator('#owned-list label').count(), 3, spelling);
  }
  await page.fill('#owned-search', '');
  await page.click('#owned-none');
  await page.waitForSelector('#blank:not([hidden])');
  for (const name of ['Black', 'White', 'Cheddar']) {
    await page.fill('#owned-search', name);
    await page.locator('#owned-list label', { hasText: new RegExp(`^${name}\\b`) }).first().locator('input').check();
  }
  await page.waitForTimeout(500);
  await settled(page);
  ui = await readUi(page);
  assert.ok(ui.colors.length <= 3);
  await page.reload();
  await settled(page);
  await change(page, () => page.selectOption('#beads', 'perler'));
  assert.match(await page.textContent('#owned-count'), /^3 of 103$/, 'remembered after a reload');
});

test('sizes, fine-tuning and settings all give a pattern', async (page) => {
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  let ui = await change(page, () => page.fill('#colours', '6'));
  assert.ok(ui.colors.length <= 6);
  await page.click('#fine summary');
  ui = await change(page, async () => {
    await page.check('#dither');
    await page.fill('#contrast', '40');
    await page.selectOption('#background', 'keep');
    await page.selectOption('#sampling', 'crisp');
  });
  assert.equal(ui.total, ui.width * ui.height);
  await page.click('#reset');
  await settled(page);
  assert.equal(await page.isChecked('#dither'), false);
  await page.check('#guides');
  await page.selectOption('#paper', 'a4');
  await page.fill('#title', 'Caf\u00e9 \ud83c\udf38 / hills');
  ui = await change(page, () => page.fill('#width', '120'));
  const file = await download(page);
  assert.equal(path.basename(file), 'cafe-hills-mini.pdf');
  if (hasPdfText) assert.match(spawnSync('pdfinfo', [file], { encoding: 'utf8' }).stdout || 'Page size: 595', /Page size:\s+595/);
});

test('phone photos are upright, SVGs without a size work, odd files do not break anything', async (page) => {
  await upload(page, fixture('exif-orientation-6.jpg'), 'Exif orientation 6');
  let ui = await readUi(page);
  assert.ok(ui.height > ui.width);
  await upload(page, fixture('viewbox-only.svg'), 'Viewbox only');
  ui = await readUi(page);
  assert.ok(ui.width > 45 && ui.colors.length >= 4);
  for (const [file, title] of [['edge-1x1.png', 'Edge 1x1'], ['edge-single-colour.png', 'Edge single colour'], ['edge-strip-2000x20.png', 'Edge strip 2000x20'], ['cartoon-white.webp', 'Cartoon white']]) {
    await upload(page, fixture(file), title);
    assert.ok((await readUi(page)).total > 0, file);
  }
  await page.setInputFiles('#file', fixture('edge-transparent.png'));
  await page.waitForSelector('#blank:not([hidden])');
  assert.ok(await page.isDisabled('#download'));
});

test('a very large pixel picture keeps its grid', async (page) => {
  const big = await page.evaluate(async (src) => {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: 24 * 170, height: 28 * 170 });
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL().split(',')[1];
  }, `data:image/png;base64,${fs.readFileSync(fixture('sprite-1x.png')).toString('base64')}`);
  await upload(page, { name: 'big.png', mimeType: 'image/png', buffer: Buffer.from(big, 'base64') }, 'Big');
  const ui = await readUi(page);
  assert.deepEqual([ui.width, ui.height, ui.colors.length], [24, 28, 8]);
});

test('a file that is not a picture gets a plain explanation and changes nothing', async (page) => {
  const before = await readUi(page);
  await page.setInputFiles('#file', { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await page.waitForSelector('#picture-error:not([hidden])');
  assert.match(await page.textContent('#picture-error'), /JPG or PNG/);
  await page.setInputFiles('#file', { name: 'IMG_1.HEIC', mimeType: 'image/heic', buffer: Buffer.from('ftypheic') });
  await page.waitForFunction(() => /HEIC/.test(document.getElementById('picture-error').textContent));
  assert.match(await page.textContent('#picture-error'), /JPG or PNG/);
  assert.deepEqual(await readUi(page), before);
  await change(page, () => page.fill('#width', '40'));
  assert.equal((await readUi(page)).width, 40);
});

/** A fixture drawn again in the browser: scaled, on white, saved in another format. */
async function redraw(page, name, { width, height = width, type = 'image/png', quality, smooth = true, page: paper = [width, height] }) {
  const base64 = await page.evaluate(async (o) => {
    const img = new Image();
    img.src = o.src;
    await img.decode();
    const c = Object.assign(document.createElement('canvas'), { width: o.paper[0], height: o.paper[1] });
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.imageSmoothingEnabled = o.smooth;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, (c.width - o.width) / 2, (c.height - o.height) / 2, o.width, o.height);
    return c.toDataURL(o.type, o.quality).split(',')[1];
  }, { src: `data:image/png;base64,${fs.readFileSync(fixture(name)).toString('base64')}`, width, height, type, quality, smooth, paper });
  return Buffer.from(base64, 'base64');
}

test('small JPEGs of drawings and pixel art stay clean', async (page) => {
  for (const width of [160, 236, 474]) {
    const buffer = await redraw(page, 'cartoon-white.png', { width, type: 'image/jpeg', quality: 0.75 });
    await upload(page, { name: `cub ${width}.jpg`, mimeType: 'image/jpeg', buffer }, `Cub ${width}`);
    const ui = await readUi(page);
    assert.ok(ui.colors.length >= 6 && ui.colors.length <= 8, `${ui.colors.length} colours at ${width}`);
    assert.ok(!ui.colors.some((c) => /gray/i.test(c.name)), ui.colors.map((c) => c.name).join());
  }
  const buffer = await redraw(page, 'sprite-1x.png', { width: 120, height: 140, page: [160, 180], smooth: false, type: 'image/jpeg', quality: 0.5 });
  await upload(page, { name: 'thumb.jpg', mimeType: 'image/jpeg', buffer }, 'Thumb');
  const ui = await readUi(page);
  assert.deepEqual([ui.width, ui.height, ui.colors.length], [24, 28, 8]);
});

test('changing your mind while a big picture loads: only the last one counts', async (page) => {
  const big = await redraw(page, 'photo-scene.jpg', { width: 6000, height: 4000, type: 'image/jpeg', quality: 0.9 });
  const pick = (file) => page.setInputFiles('#file', file);
  for (const wait of [0, 60, 250]) {
    await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
    await change(page, () => page.fill('#width', '90'));
    await page.click('#colour-list li:first-child .drop-colour');
    await pick({ name: 'big.jpg', mimeType: 'image/jpeg', buffer: big });
    await page.waitForTimeout(wait);
    await pick(fixture('sprite-13x.png'));
    await page.waitForTimeout(2500);
    await settled(page);
    const ui = await change(page, () => page.fill('#colours', '15'));
    assert.equal(await page.inputValue('#title'), 'Sprite 13x');
    assert.deepEqual([ui.width, ui.height, ui.colors.length], [24, 28, 8], `after ${wait} ms`);
    assert.ok(await page.isHidden('#unused'));
  }
});

test('a given-up picture that is still loading does not leave the page looking busy', async (page) => {
  const buffer = fs.readFileSync(fixture('photo-scene.jpg'));
  await page.setInputFiles('#file', { name: 'slow.jpg', mimeType: 'image/jpeg', buffer });
  await upload(page, fixture('sprite-1x.png'), 'Sprite 1x');
  await page.waitForTimeout(3500);
  assert.ok(await page.isHidden('#busy'));
  assert.equal(await page.inputValue('#title'), 'Sprite 1x');
}, {
  // Holds up slow.jpg, and the busy notice too, so that the notice comes due after the second picture is done.
  init: () => {
    const open = window.createImageBitmap.bind(window);
    window.createImageBitmap = async (file, ...rest) => {
      if (file.name === 'slow.jpg') await new Promise((done) => setTimeout(done, 3000));
      return open(file, ...rest);
    };
    const later = window.setTimeout.bind(window);
    window.setTimeout = (run, ms, ...rest) => later(run, ms === 250 ? 1500 : ms, ...rest);
  },
});

test('a picture that cannot be used leaves size and unwanted colours as they were', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  await change(page, () => page.fill('#width', '70'));
  const before = await change(page, () => page.click('#colour-list li:last-child .drop-colour'));
  await page.setInputFiles('#file', { name: 'broken.png', mimeType: 'image/png', buffer: Buffer.from('not a picture') });
  await page.waitForSelector('#picture-error:not([hidden])');
  await change(page, () => page.fill('#colours', '17'));
  assert.deepEqual(await readUi(page), before);
  assert.ok(await page.isVisible('#unused'));
});

test('the file name says which board the PDF is for, even if it is switched meanwhile', async (page) => {
  const [file] = await Promise.all([page.waitForEvent('download'), page.evaluate(() => {
    document.getElementById('download').click();
    document.querySelector('[name=board][value=standard]').click();
  })]);
  assert.equal(file.suggestedFilename(), 'toucan-mini.pdf');
});

test('half-downloaded and see-through pictures are explained', async (page) => {
  const half = (bytes, part) => bytes.subarray(0, Math.round(bytes.length * part));
  const error = () => page.textContent('#picture-error');
  const jpeg = fs.readFileSync(fixture('photo-scene.jpg'));
  const garbled = fs.readFileSync(fixture('cartoon-white.png'));
  garbled.fill(90, 30000, 30040);
  for (const [name, buffer] of [['Half.png', half(fs.readFileSync(fixture('cartoon-white.png')), 0.5)], ['Half 2.jpg', half(jpeg, 0.5)], ['Garbled.png', garbled]]) {
    await upload(page, { name, mimeType: 'image/*', buffer }, name.slice(0, -4));
    assert.match(await error(), /missing or damaged/, name);
  }
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  assert.ok(await page.isHidden('#picture-error'));
  const before = await readUi(page);
  await page.setInputFiles('#file', { name: 'lost.png', mimeType: 'image/png', buffer: half(fs.readFileSync(fixture('cartoon-transparent.png')), 0.01) });
  await page.waitForSelector('#picture-error:not([hidden])');
  assert.match(await error(), /damaged or only half downloaded|couldn\u2019t be opened/);
  assert.deepEqual(await readUi(page), before);
  await page.setInputFiles('#file', fixture('edge-transparent.png'));
  await page.waitForFunction(() => /see-through/.test(document.getElementById('blank').textContent));
  assert.ok(await page.isHidden('#picture-error'));
});

test('says when it removed a plain background, and puts it back', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  assert.match(await page.textContent('#background-gone'), /Removed the plain white background/);
  const cut = await readUi(page);
  const whole = await change(page, () => page.click('#background-keep'));
  assert.equal(whole.total, whole.width * whole.height);
  assert.ok(whole.total > cut.total);
  assert.equal(await page.inputValue('#background'), 'keep');
  assert.ok(await page.isHidden('#background-gone'));
  await upload(page, fixture('sprite-bg-q75.jpg'), 'Sprite bg q75');
  assert.equal(await page.inputValue('#background'), 'auto', 'a new picture starts fresh');
  assert.equal((await readUi(page)).width, 24);
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  assert.ok(await page.isHidden('#background-gone'));
});

test('similar beads are named in the size of the board', async (page) => {
  await upload(page, fixture('sprite-13x.png'), 'Sprite 13x');
  const details = (ui) => ui.colors.map((c) => c.detail).join('\n');
  assert.match(details(await readUi(page)), /Mard|Artkal C/);
  assert.doesNotMatch(details(await readUi(page)), /Perler (?!Mini)/);
  const ui = await change(page, () => page.check('[name=board][value=standard]'));
  assert.doesNotMatch(details(ui), /Mard|Artkal C|Perler Mini/);
  assert.match(details(ui), /Artkal S|Hama/);
  assert.match(await page.textContent('#beads-note'), /Artkal or Hama/);
});

test('dropping and pasting a picture', async (page) => {
  const png = fs.readFileSync(fixture('sprite-13x.png')).toString('base64');
  const send = (type) => page.evaluate(([b64, kind]) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], `${kind}ped.png`, { type: 'image/png' }));
    const event = kind === 'drop' ? new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }) : new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true });
    document.body.dispatchEvent(event);
  }, [png, type]);
  for (const type of ['drop', 'paste']) {
    await send(type);
    await page.waitForFunction((t) => document.getElementById('title').value === t, `${type[0].toUpperCase()}${type.slice(1)}ped`);
    await settled(page);
    assert.equal((await readUi(page)).width, 24);
  }
});

test('works without a background worker', async (page) => {
  await upload(page, fixture('sprite-13x.png'), 'Sprite 13x');
  const ui = await readUi(page);
  assert.deepEqual([ui.width, ui.height], [24, 28]);
  checkPdf(await download(page), ui, { boardLabel: 'Mini (50x50)', title: 'Sprite 13x' });
}, { init: () => { window.Worker = class { constructor() { throw new Error('blocked'); } }; } });

test('claude.ai: saves through the host, survives a decline and a reload', async (page) => {
  await upload(page, fixture('sprite-13x.png'), 'Sprite 13x');
  await change(page, () => page.fill('#width', '30'));
  await page.click('#show-list .swatch:nth-child(3)');
  await page.click('#download');
  await page.waitForFunction(() => /Saved sprite-13x-mini\.pdf/.test(document.getElementById('save-note').textContent));
  assert.deepEqual(await page.evaluate(() => window.saved), [{ filename: 'sprite-13x-mini.pdf', type: 'application/pdf', big: true }]);
  await page.evaluate(() => (window.decline = true));
  await page.click('#download');
  await page.waitForFunction(() => /wasn\u2019t saved/.test(document.getElementById('save-note').textContent));
  await page.evaluate(() => sessionStorage.setItem('hot', JSON.stringify(window.takeSnapshot())));
  const before = await readUi(page);
  await page.reload();
  await page.waitForFunction(() => document.getElementById('title').value === 'Sprite 13x');
  await settled(page);
  assert.deepEqual(await readUi(page), before);
  assert.equal(await page.getAttribute('#show-list .swatch:nth-child(3)', 'aria-pressed'), 'true');
  // A page saved before colors could be picked.
  await page.evaluate(() => {
    const old = JSON.parse(sessionStorage.getItem('hot'));
    delete old.state.picked;
    delete old.state.fade;
    sessionStorage.setItem('hot', JSON.stringify(old));
  });
  await page.reload();
  await page.waitForFunction(() => document.getElementById('title').value === 'Sprite 13x');
  await settled(page);
  assert.deepEqual(await readUi(page), before);
  assert.equal(await page.locator('#show-list [aria-pressed=true]').count(), 0);
}, {
  init: () => {
    window.saved = [];
    window.claude = {
      use: async (name) => (name !== 'downloads' ? null : {
        async save({ filename, data }) {
          if (window.decline) throw new Error('declined');
          window.saved.push({ filename, type: data.type, big: data.size > 5000 });
        },
      }),
      hot: { snapshot: (fn) => (window.takeSnapshot = fn), ready: (fn) => fn(JSON.parse(sessionStorage.getItem('hot') || '{}')) },
    };
  },
});

test('claude.ai: someone who may not save files is told where they can', async (page) => {
  await page.click('#download');
  await page.waitForFunction(() => /web link or the file version/.test(document.getElementById('save-note').textContent));
}, { init: () => { window.claude = { use: async () => null }; } });

test('fits a small phone; preview zoom, numbers and highlight respond', async (page) => {
  for (const width of [360, 390, 720, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const wide = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(wide <= width, `no sideways scroll at ${width}: ${wide}`);
  }
  const shot = () => page.locator('#preview').screenshot();
  const plain = await shot();
  await page.check('#numbers');
  await page.waitForTimeout(100);
  assert.ok(!(await shot()).equals(plain));
  assert.ok(await page.isEnabled('#zoom-out'));
  await page.uncheck('#numbers');
  await page.click('#zoom-fit');
  await page.waitForTimeout(100);
  assert.ok((await shot()).equals(plain));
  await page.click('#colour-list li:nth-child(2) .swatch');
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(100);
  assert.ok(!(await shot()).equals(plain));
});

/** Which colours are on, by number, after checking that both sets of buttons agree. */
async function shown(page) {
  const [row, list] = await page.evaluate(() => ['#show-list', '#colour-list'].map((id) => [...document.querySelectorAll(`${id} .swatch`)]
    .filter((s) => s.getAttribute('aria-pressed') === 'true').map((s) => +s.textContent)));
  assert.deepEqual(row, list);
  assert.equal(await page.isVisible('#show-all'), row.length > 0);
  return row;
}

/** The two most common colours in a small square around each of these places (0 to 1) in the preview. */
const beadColors = (page, places) => page.evaluate((all) => {
  const canvas = document.getElementById('preview');
  const copy = Object.assign(document.createElement('canvas'), { width: canvas.width, height: canvas.height });
  const ctx = copy.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(canvas, 0, 0);
  return all.map(([x, y]) => {
    const { data } = ctx.getImageData(canvas.width * x - 20, canvas.height * y - 20, 40, 40);
    const counts = {};
    for (let i = 0; i < data.length; i += 4) counts[data.slice(i, i + 3)] = (counts[data.slice(i, i + 3)] || 0) + 1;
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 2).map((c) => c.split(',').map(Number));
  });
}, places);

test('Show only: any number of colors, from the row or the list, without moving the preview', async (page) => {
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  const { colors } = await readUi(page);
  const names = await page.$$eval('#show-list .swatch', (all) => all.map((s) => s.getAttribute('aria-label')));
  assert.deepEqual(names, colors.map((c, i) => `${i + 1}, ${c.name}`));
  assert.deepEqual(await shown(page), []);
  const shot = async () => {
    await page.mouse.move(5, 5);
    await page.waitForTimeout(100);
    return page.locator('#preview').screenshot();
  };
  await page.click('#zoom-in');
  await page.click('#zoom-in');
  const plain = await shot();
  await page.click('#show-list .swatch:nth-child(2)');
  assert.deepEqual(await shown(page), [2]);
  const two = await shot();
  assert.ok(!two.equals(plain));
  await page.click('#colour-list li:nth-child(4) .swatch');
  assert.deepEqual(await shown(page), [2, 4]);
  assert.ok(!(await shot()).equals(two));
  await page.click('#show-list .swatch:nth-child(4)');
  assert.ok((await shot()).equals(two), 'the same view, however colors are picked');
  await page.click('#show-all');
  assert.deepEqual(await shown(page), []);
  assert.ok((await shot()).equals(plain), 'same zoom and place as before');
});

test('Show only: unpicked beads fade, picked ones keep their color', async (page) => {
  const flat = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 1000, height: 1000 });
    const ctx = c.getContext('2d');
    for (const [i, fill] of ['#ffffff', '#000000', '#e02020', '#d3d4d6'].entries()) {
      ctx.fillStyle = fill;
      ctx.fillRect((i % 2) * 500, i > 1 ? 500 : 0, 500, 500);
    }
    return c.toDataURL().split(',')[1];
  });
  await upload(page, { name: 'four.png', mimeType: 'image/png', buffer: Buffer.from(flat, 'base64') }, 'Four');
  await change(page, () => page.selectOption('#background', 'keep'));
  await change(page, () => page.fill('#width', '100'));
  const spots = [[0.42, 0.3], [0.58, 0.3], [0.42, 0.7], [0.58, 0.7]];
  const before = await beadColors(page, spots);
  const { colors } = await readUi(page);
  for (let i = 0; i < colors.length; i++) {
    await page.click(`#show-list .swatch:nth-child(${i + 1})`);
    await page.waitForTimeout(100);
    const after = await beadColors(page, spots);
    const faded = after.filter(([c], k) => String(c) !== String(before[k][0]));
    assert.equal(faded.length, 3, `${colors[i].name}: ${after.join(' | ')}`);
    // Small dots with board around them, so that they cannot pass for picked beads of a similar colour.
    for (const [board, dot] of faded) {
      assert.deepEqual(board, [237, 237, 235]);
      assert.ok(Math.min(...dot) > 170 && Math.max(...dot) < 225, String(dot));
    }
    await page.click('#show-all');
  }
});

test('Show only: picks survive a new size or board, not a new picture or bead range', async (page) => {
  await upload(page, fixture('sprite-13x.png'), 'Sprite 13x');
  const pressed = () => page.$$eval('#show-list [aria-pressed=true]', (all) => all.map((s) => s.style.background));
  await page.click('#show-list .swatch:nth-child(3)');
  await page.click('#show-list .swatch:nth-child(5)');
  const picks = (await pressed()).sort();
  for (const act of [
    () => page.click('text=2 boards wide'),
    () => page.check('[name=board][value=standard]'),
    () => page.fill('#title', 'Other'),
    () => page.click('text=1 bead per pixel'),
  ]) {
    await change(page, act);
    assert.deepEqual((await pressed()).sort(), picks);
    assert.equal((await shown(page)).length, 2);
  }
  // On a photo the colors themselves shift a little with the size.
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  await change(page, () => page.check('[name=board][value=mini]'));
  const rgb = (all) => all.map((s) => s.match(/\d+/g).map(Number)).sort((a, b) => a[0] - b[0]);
  await page.click('#show-list .swatch:nth-child(1)');
  await page.click('#show-list .swatch:nth-child(2)');
  await page.check('#fade');
  const first = rgb(await pressed());
  for (const act of [() => page.check('[name=board][value=mini52]'), () => page.fill('#width', '60'), () => page.check('[name=board][value=mini]'), () => page.click('text=Fit 1 board')]) {
    await change(page, act);
    const now = rgb(await pressed());
    assert.equal(now.length, 2);
    now.forEach((c, i) => c.forEach((v, k) => assert.ok(Math.abs(v - first[i][k]) < 20, `${first} became ${now}`)));
    assert.ok(await page.isChecked('#fade'));
  }
  assert.deepEqual(rgb(await pressed()), first);
  await page.click('#colour-list li:nth-child(2) .drop-colour');
  await page.waitForTimeout(500);
  await settled(page);
  assert.equal((await shown(page)).length, 1, 'a color not to use is not replaced by its neighbor');
  await change(page, () => page.selectOption('#beads', 'perler'));
  assert.deepEqual(await shown(page), []);
  await page.click('#show-list .swatch:nth-child(1)');
  await upload(page, fixture('cartoon-white.png'), 'Cartoon white');
  assert.deepEqual(await shown(page), []);
});

test('Fade the other colors: only on request, and only while some are picked', async (page) => {
  const ui = await readUi(page);
  assert.ok(await page.isHidden('#fade'));
  await page.click('#show-list .swatch:nth-child(2)');
  await page.click('#show-list .swatch:nth-child(5)');
  assert.equal(await page.isChecked('#fade'), false);
  let file = await download(page);
  assert.equal(path.basename(file), 'toucan-mini.pdf');
  checkPdf(file, ui, { boardLabel: 'Mini (50x50)', title: 'Toucan' });
  await page.check('#fade');
  assert.equal(await page.textContent('#save-note'), '');
  file = await download(page);
  assert.equal(path.basename(file), 'toucan-mini-some-colors.pdf');
  if (hasPdfText) {
    const text = spawnSync('pdftotext', ['-layout', file, '-'], { encoding: 'utf8' }).stdout;
    assert.match(text, /Showing colors 2, 5\. Others are faded\./);
    const grid = text.split('\f').find((p) => /^\s*Board: /.test(p)).split('\n').filter((l) => /^[\sX\d]+$/.test(l)).join(' ').match(/\d+/g);
    assert.deepEqual([2, 5].map((n) => grid.filter((g) => +g === n).length), [ui.colors[1].count, ui.colors[4].count]);
    assert.equal(grid.length, ui.colors[1].count + ui.colors[4].count);
  }
  await page.click('#show-all');
  assert.ok(await page.isHidden('#fade'));
  await page.click('#show-list .swatch:nth-child(1)');
  assert.equal(await page.isChecked('#fade'), false, 'has to be asked for again');
});

test('Show all from the keyboard leaves the focus on a color in view', async (page) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  await change(page, () => page.fill('#colours', '60'));
  const press = async () => {
    await page.keyboard.press('Tab');
    await page.keyboard.press('Enter');
    return page.evaluate(() => {
      const [row, now] = [document.getElementById('show-list'), document.activeElement].map((n) => n.getBoundingClientRect());
      return [document.activeElement.textContent, document.activeElement.className, now.left >= row.left && now.right <= row.right];
    });
  };
  await page.click('#show-list .swatch:last-child');
  const [number, ...rest] = await press();
  assert.deepEqual(rest, ['swatch', true]);
  assert.ok(+number > 5);
  await page.evaluate(() => (document.getElementById('show-list').scrollLeft = 0));
  await page.click('#show-list .swatch:first-child');
  await page.focus('#show-list .swatch:last-child');
  await page.evaluate(() => (document.getElementById('show-list').scrollLeft = 0));
  assert.deepEqual(await press(), ['1', 'swatch', true]);
});

const PHONE = { viewport: { width: 375, height: 553 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 };

/** One finger from (x, y), moved by (dx, dy), as the browser itself sees it. */
async function swipe(page, x, y, dx, dy) {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', { x, y });
  for (let i = 1; i <= 10; i++) {
    await touch('touchMove', { x: x + (dx * i) / 10, y: y + (dy * i) / 10 });
    await page.waitForTimeout(16);
  }
  await touch('touchEnd');
  await page.waitForTimeout(500);
  await settled(page);
  await cdp.detach();
}

test('phone: scrolling with a finger on a slider changes nothing, sliding sideways does', async (page) => {
  await page.evaluate(() => (document.getElementById('fine').open = true));
  const before = await readUi(page);
  const values = () => page.$$eval('input[type=range]', (all) => all.map((s) => s.value));
  const start = await values();
  const at = async (id) => {
    await page.evaluate((i) => scrollBy(0, document.getElementById(i).getBoundingClientRect().top - innerHeight * 0.7), id);
    await page.waitForTimeout(100);
    const box = await page.locator(`#${id}`).boundingBox();
    return [box.x + box.width * 0.8, box.y + box.height / 2];
  };
  for (const id of ['width-slider', 'colours', 'cleanup', 'brightness', 'contrast', 'saturation']) {
    const spot = await at(id);
    const top = await page.evaluate(() => scrollY);
    await swipe(page, ...spot, 0, -120);
    assert.ok(await page.evaluate(() => scrollY) > top + 50, `${id}: the page scrolls`);
    assert.deepEqual(await values(), start, id);
    assert.deepEqual(await readUi(page), before, id);
  }
  const refit = await change(page, () => page.check('[name=board][value=standard]'));
  assert.equal(Math.max(refit.width, refit.height), 29, 'the size is still automatic');
  await swipe(page, ...await at('width-slider'), -60, 2);
  const slid = await readUi(page);
  assert.ok(slid.width > 40, `sideways sets the width: ${slid.width}`);
  assert.equal(await page.inputValue('#width'), String(slid.width));
}, { context: PHONE });

test('phone: adding a picture comes first, then Download stays in reach', async (page) => {
  const reachable = (id) => page.evaluate((i) => {
    const { left, right, top, bottom } = document.getElementById(i).getBoundingClientRect();
    const hit = document.elementFromPoint((left + right) / 2, bottom - 1);
    return top >= 0 && bottom <= innerHeight && !!hit?.closest('.drop, .go');
  }, id);
  for (const [width, height] of [[320, 568], [360, 560], [375, 553], [375, 629], [390, 664]]) {
    await page.setViewportSize({ width, height });
    assert.ok(await reachable('drop-title'), `${width}x${height}`);
  }
  assert.equal(await page.innerText('#drop-hint'), 'Tap to choose one');
  await upload(page, fixture('sprite-13x.png'), 'Sprite 13x');
  await page.evaluate(() => scrollTo(0, 0));
  assert.ok(await reachable('download'));
}, { context: PHONE });

test('phone: a long row of colors scrolls by itself and shows that there is more', async (page) => {
  await upload(page, fixture('photo-scene.jpg'), 'Photo scene');
  await change(page, () => page.fill('#colours', '60'));
  const row = () => page.evaluate(() => {
    const list = document.getElementById('show-list');
    return { left: list.scrollLeft, height: list.offsetHeight, classes: list.className, page: [scrollX, scrollY], wide: document.documentElement.scrollWidth };
  });
  for (const width of [320, 375]) {
    await page.setViewportSize({ width, height: 553 });
    await page.evaluate(() => scrollTo(0, 0));
    await page.check('#numbers'); // zoomed in
    const start = await row();
    assert.match(start.classes, /after/);
    assert.ok(start.height <= 64);
    assert.ok(start.wide <= width);
    const box = await page.locator('#show-list .swatch').first().boundingBox();
    assert.ok(box.width >= 44 && box.height >= 44 && box.y + box.height < 553);
    await swipe(page, width - 40, box.y + 22, -200, 0);
    const moved = await row();
    assert.ok(moved.left > 100, `scrolled by ${moved.left}`);
    assert.match(moved.classes, /before/);
    assert.deepEqual(moved.page, start.page);
    const [number, x] = await page.evaluate(() => [...document.querySelectorAll('#show-list .swatch')]
      .map((s) => [+s.textContent, s.getBoundingClientRect().left + 22]).find(([, middle]) => middle > innerWidth * 0.55));
    await page.touchscreen.tap(x, box.y + 22);
    assert.deepEqual(await shown(page), [number]);
    assert.equal((await row()).left, moved.left, 'stays where it was');
    assert.ok(await page.isChecked('#numbers'));
    await page.tap('#show-all');
    await page.uncheck('#numbers');
    await page.evaluate(() => (document.getElementById('show-list').scrollLeft = 0));
  }
}, { context: PHONE });

test('phone on its side: the page still scrolls below a zoomed preview', async (page) => {
  await page.check('#numbers');
  await page.evaluate(() => scrollTo(0, document.getElementById('preview').getBoundingClientRect().top + scrollY));
  const top = await page.evaluate(() => scrollY);
  await swipe(page, 375, 250, 0, -80);
  assert.ok(await page.evaluate(() => scrollY) > top + 30);
}, { context: { ...PHONE, viewport: { width: 750, height: 342 } } });

test('the note about a saved PDF goes away once the pattern or the PDF settings change', async (page) => {
  const note = () => page.textContent('#save-note');
  for (const [what, act] of [
    ['size', () => page.click('text=2 boards wide')],
    ['board', () => page.check('[name=board][value=standard]')],
    ['colors', () => page.click('.drop-colour')],
    ['title', () => page.fill('#title', 'Bird')],
    ['paper', () => page.selectOption('#paper', 'a4')],
    ['blank boards', () => page.uncheck('#skip')],
    ['guides', () => page.check('#guides')],
    ['picture', () => upload(page, fixture('sprite-13x.png'), 'Sprite 13x')],
  ]) {
    await download(page);
    await page.waitForFunction(() => /is in your downloads/.test(document.getElementById('save-note').textContent));
    await act();
    assert.equal(await note(), '', what);
    await settled(page);
  }
});

(async () => {
  const only = process.argv[2]; // part of a test's name
  const picked = tests.filter((t) => !only || t.name.includes(only));
  const browser = await chromium.launch();
  let failed = 0;
  for (const { name, run, options } of picked) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, ...options.context });
    const page = await context.newPage();
    const trouble = [];
    page.on('console', (m) => ['error', 'warning'].includes(m.type()) && trouble.push(`console: ${m.text()}`));
    page.on('pageerror', (e) => trouble.push(`page error: ${e.message}`));
    page.on('request', (r) => /^(https?|wss?|ftp):/.test(r.url()) && trouble.push(`network request: ${r.url()}`));
    page.on('request', (r) => r.url().startsWith('file:') && r.url() !== PAGE && trouble.push(`file request: ${r.url()}`));
    try {
      if (options.init) await page.addInitScript(options.init);
      await page.goto(PAGE);
      await settled(page);
      await run(page);
      assert.deepEqual(trouble, []);
      console.log(`ok   ${name}`);
    } catch (error) {
      failed++;
      console.log(`FAIL ${name}\n     ${error.stack.split('\n').slice(0, 12).join('\n     ')}`);
      if (trouble.length) console.log(`     ${trouble.join('\n     ')}`);
    }
    await context.close();
  }
  await browser.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`\n${picked.length - failed} of ${picked.length} passed`);
  process.exit(failed ? 1 : 0);
})();
