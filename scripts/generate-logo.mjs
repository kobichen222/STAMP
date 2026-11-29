#!/usr/bin/env node
/**
 * Generates the stamp2go logo as fixed SVG paths, so the site logo never depends on webfont loading.
 *
 * Everything is set in IBM Plex Sans Hebrew (WOFF, from @fontsource on jsDelivr), downloaded once and cached in
 * scripts/.logo-fonts/ (git-ignored).
 *
 * Full lockup: two lines that share one big dark "2" (weight 600). The top line is "stamp" (blue) 2 "go" (dark),
 * weight 700 at 56 with -0.02em letter-spacing. The bottom line is the Hebrew "חותמות תוך 2 דקות" at 80 (weight 500,
 * larger than the English): "דקות" left of the 2, "תוך חותמות" right of it, with "חותמות" blue. The 2 stands on the
 * Hebrew baseline and its top meets the top of the Latin x-height letters, so the "t" rises above it. Words are
 * placed by their advance boxes, 8 units from the 2's advance box on each side.
 * Compact lockup: plain one-line "stamp2go" at 56 ("stamp" blue 700, "2" dark 600, "go" dark 700).
 * Icon: the blue "2" (weight 700) centered in a square 1.18x its ink height.
 *
 * Outputs:
 *   src/components/logo-paths.ts   LOGO_FULL and LOGO_COMPACT ({ viewBox, width, height, paths: [{ d, fill }] })
 *   public/logo.svg                standalone full lockup
 *   public/favicon.svg, icon.svg   the blue "2" icon
 *   [optional] preview copies into the folder given by LOGO_PREVIEW_DIR (or the first CLI argument)
 *
 * Run: node scripts/generate-logo.mjs [previewDir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import opentypeModule from 'opentype.js';

const opentype = opentypeModule.parse ? opentypeModule : opentypeModule.default;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const CACHE = path.join(HERE, '.logo-fonts');
const PREVIEW = process.argv[2] || process.env.LOGO_PREVIEW_DIR || '';

const PLEX = 'https://cdn.jsdelivr.net/npm/@fontsource/ibm-plex-sans-hebrew@5/files/ibm-plex-sans-hebrew';
const FONTS = {
  latin700: `${PLEX}-latin-700-normal.woff`, // "stamp", "go", the icon's 2
  latin600: `${PLEX}-latin-600-normal.woff`, // the lockups' 2
  hebrew500: `${PLEX}-hebrew-500-normal.woff`, // the Hebrew words
};

const BLUE = '#2457ff';
const DARK = '#0b1426';
const HEBREW = '#1c2a44';

// Design-size constants (design units; y grows downward).
const L = 56; // Latin font size
const H = 80; // Hebrew font size
const LS = -0.02; // Latin letter-spacing in em, added after every glyph (as CSS/SVG do)
const LINE = 73; // Hebrew baseline below the Latin baseline (0.125*L + 6 + 0.95*H - 16)
const GAP = 8; // gap between the 2's advance box and the advance box of each neighbouring word

async function loadFont(key) {
  fs.mkdirSync(CACHE, { recursive: true });
  const url = FONTS[key];
  const file = path.join(CACHE, path.basename(new URL(url).pathname));
  if (!fs.existsSync(file)) {
    console.log(`Downloading ${url}`);
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Font download failed (${res.status}): ${url}`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
  }
  const buf = fs.readFileSync(file);
  const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  // Plain cmap mapping, no shaping: opentype.js 2.x always runs its own ccmp/bidi pass, which can throw on Hebrew
  // lookups. The logo text needs no shaping; kerning is still applied by getPath/getPaths.
  // This also guarantees glyph order == string order, so the reversed Hebrew strings stay in visual order.
  font.stringToGlyphs = (s) => [...s].map((ch) => font.charToGlyph(ch));
  return font;
}

/** opentype.js has no bidi: Hebrew is passed in visual (reversed) order. */
const rev = (s) => [...s].reverse().join('');

/** Applies x' = x + dx, y' = y + dy to every point of the path; returns a new Path. */
function transform(p, dx, dy) {
  const out = new opentype.Path();
  for (const c of p.commands) {
    const n = { ...c };
    for (const k of ['x', 'x1', 'x2']) if (k in n) n[k] = n[k] + dx;
    for (const k of ['y', 'y1', 'y2']) if (k in n) n[k] = n[k] + dy;
    out.commands.push(n);
  }
  return out;
}

/**
 * SVG path data rounded to 1 decimal (same output as toPathData(1)). Written here because opentype.js 2.x's
 * toPathData emits NaN for some coordinates. Zero-length L commands (2.x outlines repeat on-curve points) are dropped.
 */
function pathData(p) {
  const num = (v) => {
    const s = (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');
    return s === '-0' ? '0' : s;
  };
  const pack = (...vs) => vs.map((v, i) => (i > 0 && !num(v).startsWith('-') ? ' ' : '') + num(v)).join('');
  let d = '';
  let cx = NaN, cy = NaN;
  for (const c of p.commands) {
    if (c.type === 'L' && Math.abs(c.x - cx) < 1e-6 && Math.abs(c.y - cy) < 1e-6) continue;
    if (c.type === 'M' || c.type === 'L') d += c.type + pack(c.x, c.y);
    else if (c.type === 'Q') d += 'Q' + pack(c.x1, c.y1, c.x, c.y);
    else if (c.type === 'C') d += 'C' + pack(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
    else if (c.type === 'Z') d += 'Z';
    if ('x' in c) { cx = c.x; cy = c.y; }
  }
  if (d.includes('NaN')) throw new Error('NaN in path data');
  return d;
}

const bbox = (p) => p.getBoundingBox();
const r2 = (n) => Math.round(n * 100) / 100;
const ceil1 = (n) => Math.ceil(n * 10 - 1e-9) / 10;

/** Concatenates paths into one. */
function join(paths) {
  const out = new opentype.Path();
  for (const p of paths) out.extend(p);
  return out;
}

/** Ink bbox of several paths, skipping empty ones (spaces). */
function inkBox(paths) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const p of paths) {
    if (!p.commands.length) continue;
    const b = bbox(p);
    x1 = Math.min(x1, b.x1); y1 = Math.min(y1, b.y1);
    x2 = Math.max(x2, b.x2); y2 = Math.max(y2, b.y2);
  }
  return { x1, y1, x2, y2 };
}

/**
 * Lays out text as one run from origin x by advances, with kerning and letter-spacing (em) added after every glyph,
 * the last one included. Returns the per-glyph paths and the x where the advance run ends.
 */
function run(font, text, x, y, size, ls = 0) {
  const opts = { kerning: true, letterSpacing: ls };
  const glyphs = font.getPaths(text, x, y, size, opts);
  const end = font.forEachGlyph(text, x, y, size, opts, () => {});
  return { glyphs, end, path: join(glyphs) };
}

/** A run whose advance end lands on x. */
function runEndingAt(font, text, x, y, size, ls = 0) {
  const width = run(font, text, 0, y, size, ls).end;
  return run(font, text, x - width, y, size, ls);
}

/** Moves the union bbox to (0,0), merges paths by fill and returns the lockup record. */
function finish(parts) {
  const { x1, y1, x2, y2 } = inkBox(parts.map((p) => p.path));
  const W = ceil1(x2 - x1), H = ceil1(y2 - y1);
  const byFill = new Map();
  for (const { path: p, fill } of parts) {
    const d = pathData(transform(p, -x1, -y1));
    byFill.set(fill, (byFill.get(fill) ?? '') + d);
  }
  return { viewBox: `0 0 ${W} ${H}`, width: W, height: H, paths: [...byFill].map(([fill, d]) => ({ d, fill })) };
}

function svgFile(l) {
  const paths = l.paths.map((p) => `<path fill="${p.fill}" d="${p.d}"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${l.viewBox}" width="${l.width}" height="${l.height}">${paths}</svg>\n`;
}

function check(ok, msg) {
  if (!ok) throw new Error(`Check failed: ${msg}`);
}

async function main() {
  const latin700 = await loadFont('latin700');
  const latin600 = await loadFont('latin600');
  const hebrew500 = await loadFont('hebrew500');
  check(hebrew500.charToGlyph(' ').index !== 0, 'the Hebrew font has no space glyph');

  const yL = 0;
  const yH = yL + LINE;

  // A. Full lockup. The 2's ink runs from the top of the Latin x-height letters ("sam", overshoot included)
  // down to the Hebrew baseline.
  const samTop = bbox(latin700.getPath('sam', 0, yL, L)).y1;
  const twoRise = -bbox(latin600.getPath('2', 0, 0, 1000)).y1 / 1000; // ink above the baseline per unit of size
  const fs2 = (yH - samTop) / twoRise;
  const x2 = 0;
  const two = run(latin600, '2', x2, yH, fs2);
  const adv2 = two.end - x2;
  const right = x2 + adv2 + GAP;
  const left = x2 - GAP;

  const stamp = runEndingAt(latin700, 'stamp', left, yL, L, LS);
  const go = run(latin700, 'go', right, yL, L, LS);
  const heLeft = runEndingAt(hebrew500, rev('דקות'), left, yH, H);
  const heRightText = rev('חותמות תוך'); // visual order: ך ו ת ␠ ת ו מ ת ו ח
  const heRight = run(hebrew500, heRightText, right, yH, H);
  const heChars = [...heRightText];
  check(heChars.length === 10 && heChars[3] === ' ', 'unexpected Hebrew right-hand run');
  const tokh = heRight.glyphs.slice(0, 4); // "תוך" and the space after it
  const hotamot = heRight.glyphs.slice(4); // "חותמות"

  const full = finish([
    { path: stamp.path, fill: BLUE },
    { path: two.path, fill: DARK },
    { path: go.path, fill: DARK },
    { path: heLeft.path, fill: HEBREW },
    { path: join(tokh), fill: HEBREW },
    { path: join(hotamot), fill: BLUE },
  ]);

  // Checks on the full lockup (design units, before finish() moves it to the origin).
  const b2 = bbox(two.path);
  const tTop = bbox(stamp.glyphs[1]).y1;
  const latinBottom = inkBox([stamp.path, go.path]).y2;
  const hebrewTop = inkBox([heLeft.path, heRight.path]).y1;
  const gaps = {
    stamp_2: b2.x1 - bbox(stamp.path).x2,
    two_go: bbox(go.path).x1 - b2.x2,
    dakot_2: b2.x1 - bbox(heLeft.path).x2,
    two_tokh: inkBox(tokh).x1 - b2.x2,
  };
  const allGlyphs = [stamp, two, go, heLeft, heRight].flatMap((r) => r.glyphs).filter((p) => p.commands.length);
  const rightmost = allGlyphs.reduce((a, p) => (bbox(p).x2 > bbox(a).x2 ? p : a));
  const rightRun = heRight.glyphs.filter((p) => p.commands.length);
  const leftmostOfRight = rightRun.reduce((a, p) => (bbox(p).x1 < bbox(a).x1 ? p : a));
  check(Math.abs(b2.y1 - samTop) <= 0.2, `2 top ${b2.y1} vs sam top ${samTop}`);
  check(Math.abs(b2.y2 - yH) <= 1, `2 bottom ${b2.y2} vs Hebrew baseline ${yH}`);
  check(tTop < b2.y1, 't does not rise above the 2');
  check(hebrewTop - latinBottom > 0, `Latin descenders touch the Hebrew (${hebrewTop - latinBottom})`);
  for (const [k, v] of Object.entries(gaps)) check(v > 0, `ink overlap ${k} (${v})`);
  check(rightmost === heRight.glyphs[9], 'the rightmost glyph is not the ח of חותמות');
  check(leftmostOfRight === heRight.glyphs[0], 'the ך is not the leftmost glyph of the right-hand run');
  check(full.paths.length === 3, `full lockup has ${full.paths.length} fills`);

  // B. Compact lockup: plain "stamp2go" set as text on one baseline.
  const stampC = run(latin700, 'stamp', 0, yL, L, LS);
  const twoC = run(latin600, '2', stampC.end, yL, L, LS);
  const goC = run(latin700, 'go', twoC.end, yL, L, LS);
  const compact = finish([
    { path: stampC.path, fill: BLUE },
    { path: twoC.path, fill: DARK },
    { path: goC.path, fill: DARK },
  ]);
  check(compact.paths.length === 2, `compact lockup has ${compact.paths.length} fills`);

  // C. Icon
  const iconRaw = latin700.getPath('2', 0, 0, 100);
  const ib = bbox(iconRaw);
  const side = ceil1((ib.y2 - ib.y1) * 1.18);
  const iconPath = transform(iconRaw, side / 2 - (ib.x1 + ib.x2) / 2, side / 2 - (ib.y1 + ib.y2) / 2);
  const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}"><path fill="${BLUE}" d="${pathData(iconPath)}"/></svg>\n`;

  console.log('Computed values:');
  console.log({
    yL, yH, samTop: r2(samTop), tTop: r2(tTop),
    full: {
      fs2: r2(fs2), adv2: r2(adv2), twoBox: { x1: r2(b2.x1), y1: r2(b2.y1), x2: r2(b2.x2), y2: r2(b2.y2) },
      latinBottom: r2(latinBottom), hebrewTop: r2(hebrewTop), lineInkGap: r2(hebrewTop - latinBottom),
      inkGaps: Object.fromEntries(Object.entries(gaps).map(([k, v]) => [k, r2(v)])),
      viewBox: full.viewBox,
    },
    compact: { viewBox: compact.viewBox },
    icon: { viewBox: `0 0 ${side} ${side}` },
  });

  const ts = `// Generated by scripts/generate-logo.mjs – do not edit by hand; edit the script and re-run.

export const LOGO_FULL = ${JSON.stringify(full, null, 2)} as const;

export const LOGO_COMPACT = ${JSON.stringify(compact, null, 2)} as const;
`;
  fs.writeFileSync(path.join(ROOT, 'src/components/logo-paths.ts'), ts);
  fs.writeFileSync(path.join(ROOT, 'public/logo.svg'), svgFile(full));
  fs.writeFileSync(path.join(ROOT, 'public/favicon.svg'), icon);
  fs.writeFileSync(path.join(ROOT, 'public/icon.svg'), icon);
  console.log('Wrote src/components/logo-paths.ts, public/logo.svg, public/favicon.svg, public/icon.svg');

  if (PREVIEW) {
    fs.mkdirSync(PREVIEW, { recursive: true });
    fs.writeFileSync(path.join(PREVIEW, 'full.svg'), svgFile(full));
    fs.writeFileSync(path.join(PREVIEW, 'compact.svg'), svgFile(compact));
    fs.writeFileSync(path.join(PREVIEW, 'icon.svg'), icon);
    console.log(`Wrote previews to ${PREVIEW}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
