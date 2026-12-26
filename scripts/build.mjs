// Bundles src/ into one self-contained HTML file: no server, no network, opens by double-click.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const path = (rel) => fileURLToPath(new URL(`../${rel}`, import.meta.url));

// jsPDF only loads these for HTML-to-PDF, which this page never does.
const stubs = {
  name: 'stub-unused',
  setup(b) {
    b.onResolve({ filter: /^(html2canvas|dompurify|canvg)$/ }, (args) => ({ path: args.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default null;' }));
  },
};

const common = { bundle: true, minify: true, write: false, legalComments: 'none', metafile: true, charset: 'utf8' };
const js = await build({ ...common, entryPoints: [path('src/app.js')], format: 'iife', target: 'es2020', plugins: [stubs] });
const css = await build({ ...common, entryPoints: [path('src/style.css')], target: ['chrome111', 'safari16.4', 'firefox113'] });

const script = js.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const style = css.outputFiles[0].text.replace(/<\/(style)/gi, '<\\/$1');
let html = readFileSync(path('src/index.html'), 'utf8');
for (const [mark, text] of [['/* STYLE */', style], ['/* SCRIPT */', script]]) {
  if (html.split(mark).length !== 2) throw new Error(`src/index.html needs exactly one ${mark}`);
  html = html.replace(mark, () => text);
}

// The page gets passed around on its own, so the licenses of what it contains travel inside it, after the page itself.
const licenses = readFileSync(path('THIRD_PARTY.md'), 'utf8').trim();
if (licenses.includes('--')) throw new Error('THIRD_PARTY.md: "--" is not allowed inside an HTML comment');
for (const file of Object.keys(js.metafile.inputs)) {
  const [folder, name] = /^.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file) || [];
  if (!folder) continue;
  const { version } = JSON.parse(readFileSync(path(`${folder}/package.json`), 'utf8'));
  if (!licenses.toLowerCase().includes(`${name} ${version}`)) throw new Error(`THIRD_PARTY.md does not cover ${name} ${version}`);
}
html = `${html.trim()}\n<!--\nBuilt from src/ by scripts/build.mjs.\n\n${licenses}\n-->\n`;
writeFileSync(path('bead-pattern-maker.html'), html);
console.log(`bead-pattern-maker.html: ${Math.round(html.length / 1024)} KB`);
