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

const common = { bundle: true, minify: true, write: false, legalComments: 'none', charset: 'utf8' };
const js = await build({ ...common, entryPoints: [path('src/app.js')], format: 'iife', target: 'es2020', plugins: [stubs] });
const css = await build({ ...common, entryPoints: [path('src/style.css')], target: ['chrome111', 'safari16.4', 'firefox113'] });

const script = js.outputFiles[0].text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
const style = css.outputFiles[0].text.replace(/<\/(style)/gi, '<\\/$1');
let html = readFileSync(path('src/index.html'), 'utf8');
for (const [mark, text] of [['/* STYLE */', style], ['/* SCRIPT */', script]]) {
  if (html.split(mark).length !== 2) throw new Error(`src/index.html needs exactly one ${mark}`);
  html = html.replace(mark, () => text);
}
const notice = 'Includes jsPDF (MIT) and bead colours from github.com/maxcleme/beadcolors (MIT). See THIRD_PARTY.md.';
html = html.replace('<html lang="en">', (tag) => `${tag}\n<!-- ${notice} Built from src/ by scripts/build.mjs. -->`);
writeFileSync(path('bead-pattern-maker.html'), html);
console.log(`bead-pattern-maker.html: ${Math.round(html.length / 1024)} KB`);
