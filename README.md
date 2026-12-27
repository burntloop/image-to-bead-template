# Bead Pattern Maker

Turns a picture into a fuse bead pattern you can print, for mini 50 x 50 or 52 x 52 pegboards (2.6mm beads) or standard 29 x 29 pegboards (5mm beads). It is a single file that runs in your web browser. There is nothing to install, and your picture is not uploaded anywhere.

![The page showing its sample toucan drawing as beads](docs/screenshot.png)

## Using it

Save `bead-pattern-maker.html` to your computer and double-click it. It opens in your web browser and works without an internet connection. It starts with a sample toucan so you can try the controls.

1. **Add your picture.** Click "Add your picture", drop a file onto the page, or paste an image (PNG, JPG, WebP, GIF, BMP or SVG).
2. **Pick the pegboard**, "Mini 50 x 50", "Mini 52 x 52" or "Standard 29 x 29". Count the pegs on yours if you are not sure: on patterns that span several boards, the wrong choice leaves gaps.
3. **Check the preview.** Zoom with + and -, press "Fit" to see it all again, or tick "Numbers" to show the color numbers on the beads.
4. Change the title if you like, then press **Download PDF**.

The starting settings are meant to give a usable result without changing anything.

It has been tested in Chromium, Firefox 153 and WebKitGTK (the engine Safari uses), not on real phones. The layout fits a phone screen, but some phones make it awkward to open a saved web page file.

## Sharing it

It is one file, so you can send `bead-pattern-maker.html` as it is, or put it on any static web host, named `index.html`. Either way, everyone's pictures stay on their own device.

## Getting a good result

- Cartoons, logos, icons and pixel art with flat colors and clear outlines work best. Photos work less well: crop close to the subject and try a larger size.
- A plain background is removed by default. If the page removes something you wanted, press "Keep it" or set "Background" to "Keep".
- **Size.** Pixel art usually gets one bead per pixel; other pictures are fitted onto one board. Change it with "Width in beads" or the quick buttons. More beads mean more detail, more boards and more work.
- **Simpler pattern.** Lower "Most colors to use" (it starts at 16), or press "Don't use" next to a color. You can bring it back under "Not using".
- **Finding beads.** If a detailed pattern is hard to read, press one or more numbers in the "Show only" row under the preview, or in the color list: the other colors fade until you press "Show all".
- **Other adjustments.** "Style" switches between drawings and photos. "Fine-tune" has tidying, brightness, contrast, color strength, shading and edge cropping.

## Bead colors

The page starts on **Match the image (any brand)**: the colors come from your picture, each with a plain name such as "Dark teal". Use this if your beads have no color codes or you mix brands, and pick your closest bead by eye. Where a real bead is very close it is named too ("Similar to ..."), as a guide only.

Or choose a brand range. The pattern then uses only its colors, with their names and codes. Under "My colors" you can tick the ones you own, and this browser remembers them.

| Mini beads | Colors | Standard 5mm beads | Colors |
|---|---|---|---|
| Perler Mini | 41 | Perler (full range) | 103 |
| Artkal C (2.6mm, hard) | 174 | Artkal S | 199 |
| Artkal A (2.6mm, soft) | 145 | Artkal R | 89 |
| Artkal M | 220 | Artkal J | 218 |
| Mard | 291 | Hama | 92 |
| Hama Mini | 78 | Nabbi | 30 |
| | | Yant | 119 |

The counts include special finishes (clear, glitter, glow and so on), which start unticked where the color list says what they are. Some lists only have codes (Artkal J, Artkal M, Mard), so check any code you do not recognize. The list also offers ranges for the other bead size, and "Perler (full range)" counts for both boards.

## What is in the PDF

- A cover with a picture of the pattern, its size, and the number of beads, colors and boards.
- A board reference showing how the boards fit together. In a name like "A - B" the first letter is the row and the second the column.
- A color list with each color's number, name, code and bead count.
- One page per board: a grid with a color number on every bead and a light X on every empty peg.

You can choose Letter or A4 paper and add a thicker line every 10 pegs. Blank boards are left out unless you untick "Leave out blank boards". While some colors are picked under "Show only", you can also tick "Fade the other colors": the board pages then print the picked colors in full with their numbers, and the other beads pale without one. The board pages are charts to read from, **not actual size**, so do not put them under a clear pegboard.

## Known limits

- **Colors are approximate.** Bead color values are community estimates, and screens and printers differ. Compare with your real beads before a big project.
- The color lists may be incomplete or out of date.
- Many browsers cannot open **HEIC photos** (the default on many iPhones). Save it as a JPG or PNG first.
- The largest pattern is 400 beads on a side.
- The PDF uses basic Latin lettering: accents are simplified, and other characters and emoji are left out of the title.

## For developers

Plain JavaScript modules, no framework. Tested with Node 22.

```sh
npm install
npm run build      # bundles src/ into bead-pattern-maker.html
npm test           # unit tests
npm run test:e2e   # drives the built page in Chromium; build first
npm run palettes   # regenerates src/palettes.js from data/palettes/*.csv
npm run fixtures   # regenerates the test images in test/fixtures
```

`test:e2e` and `fixtures` need [Playwright](https://playwright.dev) with Chromium, which `npm install` does not provide. Without `pdftotext` (from Poppler), `test:e2e` skips its checks of the PDF contents. Edit files in `src/`, not `bead-pattern-maker.html`, and rebuild.

| Path | Contents |
|---|---|
| `bead-pattern-maker.html` | The built tool, the one file to share |
| `index.html` | Entry page for GitHub Pages; forwards to the tool |
| `src/index.html`, `src/style.css`, `src/app.js` | The page and its controls |
| `src/load-image.js` | Reading picture files |
| `src/convert.js` | Entry point for turning a picture into a bead grid |
| `src/convert/`, `src/color.js` | The conversion steps and color math |
| `src/describe.js` | Color names and similar-bead hints |
| `src/preview.js` | On-screen bead preview |
| `src/boards.js`, `src/pdf.js` | Board layout and PDF |
| `src/engine.js` | Runs conversion and PDF creation in a background worker |
| `src/sample.js` | The toucan sample |
| `src/palettes.js` | Generated bead color data |
| `data/palettes/` | Source color lists (CSV) |
| `scripts/` | Build, palette and fixture scripts |
| `test/` | Tests and generated test images |
| `docs/` | The screenshot above |

### Color data and licenses

The files in `data/palettes/` are unchanged copies from the `raw/` folder of [maxcleme/beadcolors](https://github.com/maxcleme/beadcolors) (commit d34a0f0b), MIT license. Brand names belong to their owners; this project is not affiliated with them. Notices for the color data and the bundled libraries are in [THIRD_PARTY.md](THIRD_PARTY.md), and a copy travels inside the built file.
