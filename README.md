# Bead Pattern Maker

Turns a picture into a fuse bead pattern you can print. You add an image, see it as beads on a pegboard, and download a PDF with a color list and a numbered chart for each board.

It works with mini 50 x 50 pegboards (2.6mm beads) and standard 29 x 29 pegboards (5mm beads). It is a single file that runs in your web browser. There is nothing to install, and your picture is not uploaded anywhere.

![The page showing its sample toucan drawing as beads](docs/screenshot.png)

## Opening it

1. Save `bead-pattern-maker.html` to your computer. You only need this one file.
2. Double-click it. It opens in your web browser and works without an internet connection.

It starts with a sample toucan so you can try the controls. The layout also fits a phone screen, but some phones make it awkward to open a saved web page file, so a computer is the surer choice.

## Making a pattern

1. **Add your picture.** Click "Add your picture", drop a file onto the page, or paste an image. PNG, JPG, WebP, GIF, BMP and SVG are the usual choices.
2. **Pick the pegboard**, "Mini 50 x 50" or "Standard 29 x 29".
3. **Check the preview.** Zoom with the + and - buttons, press "Fit" to see it all again, or tick "Numbers" to zoom in and show the color numbers on the beads.
4. Change the title if you like, then press **Download PDF**.

The starting settings are meant to give a usable result without changing anything.

## Getting a good result

### Choosing the picture

- Cartoons, logos, icons and pixel art with flat colors and clear outlines work best.
- A plain background is easiest. By default it is removed; if the page removes something you wanted, press "Keep it" or set "Background" to "Keep".
- Photos work less well, especially faces and busy scenes. Crop close to the subject first, and try a larger size.
- For pixel art, the page tries to use one bead for each pixel of the original art.

### Size

Unless it recognises pixel art, the page fits your picture onto one board. To change that:

- Use the "Width in beads" box or slider, or a quick button: "Fit 1 board", "2 boards wide", "3 boards wide" (and "1 bead per pixel" for pixel art).
- The line underneath tells you the size in beads, the number of boards and the approximate finished size.

More beads mean more detail, more boards and more work.

### Colors

"Bead colors" starts on **Match the image (any brand)**. The colors come from your picture, each with a plain name such as "Dark teal". Use this if your beads have no color codes or you mix brands: put your closest bead next to each color on the list and go by eye. Where a real bead is very close, it is named too ("Similar to ..."). Those names are a guide only. In particular, the Perler colors come from the full-size (5mm) list, and Perler Mini has far fewer.

You can instead choose one of the brand ranges listed below. The pattern then uses only that range's colors, with their names and codes. Under "My colors" you can tick the ones you own, and this browser remembers them. Clear, glitter, glow and similar finishes start unticked where the color list says what they are. Some lists only have codes (Artkal J, Artkal M, Mard), so check any code you do not recognise.

Other controls:

- **Most colors to use** starts at 16. Lower it for a simpler pattern.
- **Don't use** next to a color takes it out and gives its beads to other colors. It is listed under "Not using", where you can bring it back.
- Press a color's number in the list to find its beads in the preview.
- **Style**: leave on "Automatic", or try "Crisp, for drawings" or "Smooth, for photos".
- **Fine-tune**: "Tidy up stray beads", "Brightness", "Contrast", "Color strength", "Mix colors for shading" and "Crop empty edges". "Reset fine-tuning" puts them back.

## What is in the PDF

- A cover page with a picture of the pattern, its size, and the number of beads, colors and boards.
- A board reference showing how the boards fit together. In a name like "A - B" the first letter is the row and the second is the column.
- A color list: each color's number, name, code and how many beads of it you need.
- One page per board: a grid with a color number on every bead and a light X on every empty peg.

Choose "Letter" or "A4" paper. "Leave out blank boards" is on to begin with, and "Thicker line every 10 pegs" helps with counting.

The board pages are charts to read from, **not actual size**. Do not put them under a clear pegboard and expect the pegs to line up.

## Bead ranges

| Mini beads | Colors | Standard 5mm beads | Colors |
|---|---|---|---|
| Perler Mini | 41 | Perler (full range) | 103 |
| Artkal C (2.6mm, hard) | 174 | Artkal S | 199 |
| Artkal A (2.6mm, soft) | 145 | Artkal R | 89 |
| Artkal M | 220 | Artkal J | 218 |
| Mard | 291 | Hama | 92 |
| Hama Mini | 78 | Nabbi | 30 |
| | | Yant | 119 |

The counts include special finishes. The list offers ranges for the other bead size too, and "Perler (full range)" counts for both boards. The page shows a short note under a range where there is something to check, such as Hama Mini being 2.5mm.

## Known limits

- **Colors are approximate.** The bead color values are community estimates, and screens and printers show color differently. Compare with your real beads before you start a big project.
- The color lists may be incomplete or out of date.
- **HEIC photos** (the default on many iPhones) cannot be opened by many browsers. If yours will not load, save it as a JPG or PNG first.
- The largest pattern is 400 beads on a side.
- The PDF uses basic Latin lettering. Accents are simplified and other characters or emoji are left out of the title.

## For developers

Plain JavaScript modules, no framework. Tested with Node 22.

```sh
npm install
npm run build      # bundles src/ into bead-pattern-maker.html
npm test           # unit tests
npm run test:e2e   # drives the built page in a browser; build first
npm run palettes   # regenerates src/palettes.js from data/palettes/*.csv
npm run fixtures   # regenerates the test images in test/fixtures
```

`test:e2e` and `fixtures` need [Playwright](https://playwright.dev) with Chromium, which `npm install` does not provide. Without `pdftotext` (from Poppler), `test:e2e` skips its checks of the PDF contents.

Edit files in `src/`, not `bead-pattern-maker.html`, and rebuild.

| Path | Contents |
|---|---|
| `src/index.html`, `src/style.css`, `src/app.js` | The page and its controls |
| `src/load-image.js` | Reading picture files |
| `src/convert.js`, `src/color.js` | Picture to bead grid, and color math |
| `src/describe.js` | Color names and similar-bead hints |
| `src/preview.js` | On-screen bead preview |
| `src/boards.js`, `src/pdf.js` | Board layout and PDF |
| `src/engine.js` | Runs conversion and PDF creation in a background worker |
| `src/sample.js` | The toucan sample |
| `src/palettes.js` | Generated bead color data |
| `data/palettes/` | Source color lists (CSV) |
| `scripts/` | Build, palette and fixture scripts |
| `test/` | Tests and generated test images |

### Color data and licences

The files in `data/palettes/` are unchanged copies from the `raw/` folder of [maxcleme/beadcolors](https://github.com/maxcleme/beadcolors) (commit d34a0f0b), MIT licence. Brand names belong to their owners; this project is not affiliated with them. Notices for the color data and the bundled libraries are in [THIRD_PARTY.md](THIRD_PARTY.md).
