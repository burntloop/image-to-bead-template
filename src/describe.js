// Plain names for colours taken straight from a picture, and a hint of which real beads come close.

import { ciede2000, hexToRgb, linearToCielab, srgbToLinear } from './color.js';
import { getPalette } from './palettes.js';

const NAMED = `
Black 000000 0d0d0f 1c1b1d 1d1a25; Soft black 28272b 2b2a2a; Charcoal 36383b 3f4144; Very dark gray 4c4d50; Dark gray 5c5d60 686a6c;
Gray 808080 8a8b8d 767779; Medium gray 9c9d9f; Light gray b4b5b7 c4c5c7; Pale gray d3d4d6 dddee0; White ffffff f7f7f7 f0f0f0; Off-white e9e8e4 f1efe8;
Cool gray 8797a6; Dark slate gray 4a5a68; Slate gray 64788a; Light blue-gray b3c2d0; Pale blue-gray d3dde6; Warm gray 98908a 8a847f; Dark warm gray 645c57 777169;
Light warm gray bdb6ae; Pale warm gray d9d5cc dedace; Brown-black 2b1d18 241a16;
Ivory fbf6e4; Cream f7edcf fbe6c4; Pale yellow fbf3b0; Light yellow fbe983; Yellow fcd92e ffe000 ffff00; Lemon yellow f4ee49; Golden yellow f7bd1f ffc000; Light golden yellow f6ca69;
Mustard d3a02a c79a1e; Dark mustard 9c7a1f; Olive 7c7a2a 808000; Dark olive 4d4d20; Khaki b5ab72; Pale khaki d3cb9c; Beige e6d8bb e3d3b4; Dark beige cdb891;
Sand dcc08f; Tan c9a077 d2b48c c4a07c; Light tan e0c0a0; Peach fbc9a4 ffcba4; Pale peach fde0cd ffe0cc ffdbac; Dark peach f0a67e; Apricot f9b36b f5a168 ffac78;
Light peach f1c9ae f2d0ba; Golden tan d9a07a da9964; Golden brown be6c21 b8702a c68642; Medium brown 936848 9a6a48;
Pale orange fbcb91; Light orange fba94f; Golden orange ee9527 da8c2c; Orange f58220 ff8c00 ff7f00 f87633; Dark orange d9641a cf5a10; Burnt orange b4501d; Red-orange f2512b ff4500; Rust 9c4022;
Terracotta c46a4c; Brown 7e4f2b 8b5a2b 855a30 74482f 7e5446; Light brown a9794b b07d50 a56d49; Reddish brown 7b3b24 7a3b22 8d2a0f; Warm brown 96602f; Dark brown 4c2f1f 53341f;
Very dark brown 37241b; Gray-brown 7d6a5b; Light gray-brown a8937f; Dark gray-brown 55483f;
Red dc1f2e ff0000 e01020 d8202a; Bright red f5333f; Dark red a01822 8b0000; Maroon 6b1a24 800020; Dark maroon 431319; Brick red b23a34; Coral red dd595b e0605a; Coral f97b66 ff7f50; Light coral f9a393;
Salmon pink ef8a86; Dusty rose c5797f; Dark rose b2475c; Pale pink fbdde2; Light pink f9bccb ffb6c1; Pink f48fae ff8fb0; Dusty pink dba3a7; Peachy pink edb8b0 f0bcb4; Bright pink f5569b ff69b4;
Hot pink ea2a80 ff1493; Dark pink c22a6a; Magenta cc2a94 ff00ff d000a0; Dark magenta 8a1d63 8b008b; Plum 713a5b; Dark plum 47223b; Mauve ad8199; Light mauve d1b3c4;
Pale lilac e6dcf2; Lilac c9b0e0; Lavender b3a5dc; Light purple a17fd0; Purple 7d43ab 800080 8a2be2 712297; Dark purple 4f2a76 4b0082; Very dark purple 2c1a42 2a2536; Violet 6a48c4;
Orchid c768c6; Light orchid dda0dd; Gray-purple 7d7291; Dark gray-purple 4d4560;
Pale periwinkle ccd3f5; Periwinkle 8f9ce3; Indigo 3f3a96; Royal blue 2b51bd 4169e1; Blue 1f6fd0 0066cc 3e78d6; Bright blue 1f8ff5 1e90ff; Pure blue 0000ff 1a2ee6; Dark blue 1d3f86 00008b; Navy 1c2a52 000080 1f3057 2f3c55;
Dark navy 121a33 130f4c; Denim blue 4a6e9c; Dusty blue 7d9bbd; Medium blue 5c80c0 4a72b8 6a87c1; Sky blue 63b6ea 87ceeb; Light blue 9dcef0 add8e6; Pale blue cfe6f6; Ice blue e1f1f8; Light grayish blue 93b0bd 8aafc2; Grayish blue 5b7690; Dark grayish blue 34485e 3d4358;
Bright turquoise 20c8d6 00ced1; Cyan 00e5ff 00ffff; Turquoise 35b8b4 40e0d0; Light turquoise 8adbd8; Pale turquoise c6eceb; Teal 078f98 00a3ad; Dark teal 05707a 05808a 006064; Very dark teal 0d434a;
Deep sky blue 0a9bd8; Dark cyan blue 0b6a94; Grayish teal 5f8b8c; Light grayish teal a1bfbd; Dark grayish teal 3a5557;
Pale mint d3f1e0; Mint green 9de0bf 98ffc0; Dark mint green 6cc8ad; Sea green 3fa889 2e8b57; Emerald green 0b9a5b 008f53 027643; Dark sea green 1d6b52; Green 2f9e44 008000 3cb043 297a3b; Bright green 3fd046 00ff00; Light green 8fd68c 90ee90;
Pale green cfecc5; Dark green 1f5f33 006400; Very dark green 17381f; Grass green 5fae3a; Lime green a5d532 a9cf52; Pale lime ddeea0; Yellow-green c3cf2f; Leaf green 6c8f35; Moss green 6f7f46;
Dark moss green 47522c; Sage green 9db08e; Dark sage green 6c8064; Pale sage green c8d3bd; Forest green 305545; Grayish green 7d9384; Dark grayish green 44564b`;

export const toLab = (hex) => {
  const { r, g, b } = hexToRgb(hex);
  return linearToCielab(srgbToLinear(r), srgbToLinear(g), srgbToLinear(b));
};

const ANCHORS = NAMED.trim().split(';').flatMap((entry) => {
  const words = entry.trim().split(/\s+/);
  const first = words.findIndex((w) => /^[0-9a-f]{6}$/.test(w));
  const name = words.slice(0, first).join(' ');
  return words.slice(first).map((hex) => ({ name, lab: toLab(hex) }));
});

/** Nearest names, best first: [{ name, d }]. */
function rank(lab) {
  const best = new Map();
  for (const a of ANCHORS) {
    const d = ciede2000(lab, a.lab);
    if (!(best.get(a.name) <= d)) best.set(a.name, d);
  }
  return [...best].map(([name, d]) => ({ name, d })).sort((a, b) => a.d - b.d);
}

/** The everyday name of one colour, e.g. 'Dark teal'. */
export const colourName = (hex) => rank(toLab(hex))[0].name;

/** Names for a set of colours, no two alike. `taken`: [{ hex, name }] whose names are not to be given out. */
export function uniqueNames(hexes, taken = []) {
  const kept = taken.filter((c) => c.name);
  const labs = [...hexes, ...kept.map((c) => c.hex)].map(toLab);
  const ranks = labs.slice(0, hexes.length).map(rank);
  const names = hexes.map(() => null);
  const holder = new Map(kept.map((c, k) => [c.name, hexes.length + k]));
  // Best fits choose first. A colour whose name is gone may take the next one if that is nearly as fitting.
  const offers = ranks.flatMap((r, i) => r.filter((o) => o.d <= r[0].d + 3.5).map((o) => ({ i, ...o })));
  offers.sort((a, b) => a.d - b.d || a.i - b.i);
  for (const { i, name } of offers) {
    if (names[i] || holder.has(name)) continue;
    names[i] = name;
    holder.set(name, i);
  }
  const used = new Set([...holder.keys(), ...names.filter(Boolean)]);
  names.forEach((done, i) => {
    if (done) return;
    const { name } = ranks[i][0];
    const other = labs[holder.get(name)];
    const dL = labs[i][0] - other[0];
    const dC = Math.hypot(labs[i][1], labs[i][2]) - Math.hypot(other[1], other[2]);
    const ways = [];
    if (Math.abs(dL) > 1.5) ways.push(dL > 0 ? 'lighter' : 'darker');
    if (Math.abs(dC) > 1.5) ways.push(dC > 0 ? 'brighter' : 'duller');
    if (Math.abs(dC) > Math.abs(dL)) ways.reverse();
    let pick = ways.map((w) => `${name}, ${w}`).find((n) => !used.has(n));
    for (let k = 2; !pick; k++) if (!used.has(`${name} ${k}`)) pick = `${name} ${k}`;
    names[i] = pick;
    used.add(pick);
  });
  return names;
}

// Beads sold in each size, first choice first; the third only steps in where the second has nothing as close.
// Mard's extra series (P, Q, R, T, Y, ZG) come without a description and may be clear or glittery.
const HINTS = {
  mini: [
    ['Perler Mini', 'perler_mini'],
    ['Mard', 'mard', (c) => /^[A-HM]\d/.test(c.code)],
    ['Artkal C', 'artkal_c'],
  ],
  standard: [
    ['Perler', 'perler'],
    ['Artkal S', 'artkal_s'],
    ['Hama', 'hama'],
  ],
};
const CLOSE = 4; // CIEDE2000; about what passes for the same colour across two brands
const hintBeads = {};

/** 'Similar to Perler Mini Teal 80-15218, Mard C10', or '' when no real bead of that size is close. */
export function similarBeads(hex, size = 'mini') {
  hintBeads[size] ??= HINTS[size].map(([label, id, plain = () => true]) => ({
    label,
    beads: (getPalette(id)?.colors ?? []).filter((c) => !c.special && plain(c)).map((c) => ({ ...c, lab: toLab(c.hex) })),
  }));
  const lab = toLab(hex);
  const [first, second, third] = hintBeads[size].map(({ label, beads }) => {
    let top = { d: Infinity };
    for (const b of beads) {
      const d = ciede2000(lab, b.lab);
      if (d < top.d) top = { d, text: `${label} ${b.name === b.code ? b.code : `${b.name} ${b.code}`}` };
    }
    return top;
  });
  const near = [first, third.d < second.d - 1.5 ? third : second].filter((b) => b.d <= CLOSE).map((b) => b.text);
  return near.length ? `Similar to ${near.join(', ')}` : '';
}

/** Turns a list of hex colours into bead-list entries. `size` is the bead size the named beads should come in. */
export function describeColours(hexes, { size, taken } = {}) {
  const names = uniqueNames(hexes, taken);
  return hexes.map((hex, i) => ({ code: hex, name: names[i], hex, note: similarBeads(hex, size) }));
}
