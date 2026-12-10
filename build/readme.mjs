// Draws the profile README's windows (art/*.svg) from the real fonts.
//
// GitHub strips fonts and styles from a README, so nothing there can use CLAUDE or Standard directly. Here
// every character is shaped with its font (fontkit) and drawn as an SVG path, so the pictures need no font:
// the ASCII art in DejaVu Sans Mono, the Claudemojim in CLAUDE, the flags in Standard.
//
// Each run takes each project's latest release (the same as the site does): its tag from the repo's
// releases.atom, its files through jsDelivr. Posts come from the blog's RSS feed. Dates are the site's own
// calendar (Intl's Hebrew calendar, as the site's build uses). Two pictures per window: the site's Light theme
// and its Dark theme, each only its two colours; the README picks one with <picture> by GitHub's theme.
//
//   npm run build        writes art/*.svg
//   LOCAL_FONTS=dir      takes CLAUDE.otf, CLAUDE.json and Standard.otf from dir instead of the releases

import fs from 'node:fs/promises';
import path from 'node:path';
import * as fontkit from 'fontkit';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CACHE = path.join(ROOT, '.cache');
const OUT = path.join(ROOT, 'art');
const SITE = 'https://pelmeniboiler.github.io';

const THEMES = {
    light: { bg: '#ffffff', fg: '#000000' },   // the site's Light
    dark: { bg: '#000000', fg: '#ffffff' },    // the site's Dark
};

// ── fetching ──────────────────────────────────────────────────────────────────────────────────────────────
async function get(url) {
    for (let i = 0; ; i++) {
        try {
            const r = await fetch(url);
            if (!r.ok) throw new Error(`${r.status} ${url}`);
            return Buffer.from(await r.arrayBuffer());
        } catch (e) { if (i >= 3) throw e; await new Promise((ok) => setTimeout(ok, 1000 * 2 ** i)); }
    }
}
async function cached(name, url) {
    const file = path.join(CACHE, name);
    try { return await fs.readFile(file); } catch { /* not yet */ }
    const buf = await get(url);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, buf);
    return buf;
}
async function latestRelease(repo) {
    const xml = (await get(`https://github.com/${repo}/releases.atom`)).toString();
    const entry = xml.split('<entry>')[1] || '';
    const tag = decodeURIComponent((entry.match(/\/releases\/tag\/([^"<]+)/) || [])[1] || '');
    const date = (entry.match(/<updated>([^<]+)/) || [])[1];
    if (!tag) throw new Error(`${repo} has no release`);
    return { repo, tag, date };
}
async function releaseFile(rel, file) {
    if (process.env.LOCAL_FONTS) return fs.readFile(path.join(process.env.LOCAL_FONTS, path.basename(file)));
    return cached(`${rel.repo.replace('/', '_')}@${rel.tag}/${file}`, `https://cdn.jsdelivr.net/gh/${rel.repo}@${rel.tag}/${file}`);
}

// ── the calendar ──────────────────────────────────────────────────────────────────────────────────────────
const heb = (t) => new Intl.DateTimeFormat('en-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(t));

// ── drawing text ──────────────────────────────────────────────────────────────────────────────────────────
const FS = 15;   // the cell font size, px

class Canvas {
    constructor() { this.defs = new Map(); this.body = []; }
    // A glyph's outline, once, in font units; then placed where it's used.
    glyph(font, glyph) {
        const key = `${font.postscriptName}:${glyph.id}`;
        if (!this.defs.has(key)) this.defs.set(key, { id: `g${this.defs.size}`, d: glyph.path.toSVG() });
        return this.defs.get(key).id;
    }
    use(id, x, y, s, fill) {
        this.body.push(`<use href="#${id}" transform="translate(${r(x)} ${r(y)}) scale(${r(s, 5)} ${r(-s, 5)})" fill="${fill}"/>`);
    }
    rect(x, y, w, h, attrs) { this.body.push(`<rect x="${r(x)}" y="${r(y)}" width="${r(w)}" height="${r(h)}" ${attrs}/>`); }
    svg(w, h, label) {
        const defs = [...this.defs.values()].map((g) => `<path id="${g.id}" d="${g.d}"/>`).join('');
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${r(w)} ${r(h)}" width="${r(w)}" height="${r(h)}" role="img" aria-label="${esc(label)}">`
            + `<title>${esc(label)}</title><defs>${defs}</defs>${this.body.join('')}</svg>\n`;
    }
}
const r = (n, p = 2) => +n.toFixed(p);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const BLOCKS = { '█': [0, 0, 1, 1], '▀': [0, 0, 1, 0.5], '▄': [0, 0.5, 1, 0.5], '▌': [0, 0, 0.5, 1], '▐': [0.5, 0, 0.5, 1] };
const isFlag =(s) => /^[\u{1F1E6}-\u{1F1FF}]{2}$/u.test(s) || /^\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}$/u.test(s);

class Type {
    constructor(fonts) {
        Object.assign(this, fonts);
        this.cellW = FS * this.mono.glyphForCodePoint(0x2588).advanceWidth / this.mono.unitsPerEm;
        const full = this.mono.glyphForCodePoint(0x2588).bbox;   // █: a line is exactly its height, so blocks join
        this.cellH = FS * (full.maxY - full.minY) / this.mono.unitsPerEm;
        this.baseline = FS * full.maxY / this.mono.unitsPerEm;
        this.seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
    }
    // Which font draws a cluster, and how many cells it takes (emoji and flags two, as in a terminal).
    pick(c) {
        const cps = [...c].map((x) => x.codePointAt(0)).filter((x) => x !== 0xFE0F && x !== 0xFE0E);
        const has = (f) => cps.every((x) => f.hasGlyphForCodePoint(x));
        if (isFlag(c) && this.standard.layout(c).glyphs.length === 1) return { font: this.standard, w: 2, flag: true };
        if (has(this.claude) && !has(this.mono)) return { font: this.claude, w: 2 };
        if (has(this.mono)) return { font: this.mono, w: 1 };
        if (has(this.claude)) return { font: this.claude, w: 2 };
        if (has(this.symbols)) {
            const g = this.symbols.layout(c).glyphs[0];
            return { font: this.symbols, w: g.advanceWidth / this.symbols.unitsPerEm > 0.75 ? 2 : 1 };
        }
        return { font: this.mono, w: 1 };   // .notdef, visibly
    }
    clusters(s) { return [...this.seg.segment(s)].map((x) => ({ c: x.segment, ...this.pick(x.segment) })); }
    width(s) { return this.clusters(s).reduce((n, x) => n + x.w, 0); }
    pad(s, n, align = 'left') {
        const gap = Math.max(0, n - this.width(s));
        if (align === 'right') return ' '.repeat(gap) + s;
        if (align === 'center') return ' '.repeat(gap >> 1) + s + ' '.repeat(gap - (gap >> 1));
        return s + ' '.repeat(gap);
    }
    cut(s, n) {   // to n cells, with an ellipsis if it's longer
        if (this.width(s) <= n) return s;
        let out = '', w = 0;
        for (const x of this.clusters(s)) { if (w + x.w > n - 1) break; out += x.c; w += x.w; }
        return out + '…';
    }

    // One line of text in cells at (x, y top), k times the cell size; colours from the theme.
    line(cv, s, x, y, k, t, { bold = false, color } = {}) {
        let col = 0;
        const mono = bold ? this.monoBold : this.mono;
        for (const cl of this.clusters(s)) {
            const cx = x + col * this.cellW * k, cw = cl.w * this.cellW * k, ch = this.cellH * k;
            const block = BLOCKS[cl.c];
            if (block) {   // block elements fill exact parts of the cell, as a terminal draws them, so they join
                const [bx, by, bw, bh] = block;
                cv.rect(cx + bx * cw, y + by * ch, bw * cw, bh * ch, `fill="${color || t.fg}" shape-rendering="crispEdges"`);
            } else if (cl.c !== ' ') {
                if (cl.font === this.mono) {
                    const g = mono.glyphForCodePoint(cl.c.codePointAt(0));
                    cv.use(cv.glyph(mono, g), cx, y + this.baseline * k, FS * k / mono.unitsPerEm, color || t.fg);
                } else this.wide(cv, cl, cx, y, cw, ch, t, color);
            }
            col += cl.w;
        }
    }
    // An emoji or a flag, centred on its ink in its cells.
    wide(cv, cl, x, y, w, h, t, color) {
        const run = cl.font.layout(cl.c);
        const g = run.glyphs[0];
        const b = g.bbox;
        if (!isFinite(b.minX)) return;
        const s = Math.min((w * 0.92) / (b.maxX - b.minX), (h * 0.86) / (b.maxY - b.minY));
        const gx = x + (w - (b.maxX - b.minX) * s) / 2 - b.minX * s;
        const gy = y + (h - (b.maxY - b.minY) * s) / 2 + b.maxY * s;
        if (cl.flag) {
            // A flag is the same in every theme: its light in the theme's light colour, its ink in the dark
            // (the site's --flag-light and --flag-dark). Its field is the box the flag is drawn in.
            const light = t.fg === '#000000' ? t.bg : t.fg, dark = t.fg === '#000000' ? t.fg : t.bg;
            cv.rect(gx + b.minX * s, gy - b.maxY * s, (b.maxX - b.minX) * s, (b.maxY - b.minY) * s, `fill="${light}"`);
            cv.use(cv.glyph(cl.font, g), gx, gy, s, dark);
        } else cv.use(cv.glyph(cl.font, g), gx, gy, s, color || t.fg);
    }
}

// ── ASCII art ─────────────────────────────────────────────────────────────────────────────────────────────
// A little pixel alphabet, drawn in half blocks: two pixel rows to a line.
const PIX = {
    A: ['.#.', '#.#', '###', '#.#', '#.#'], B: ['##.', '#.#', '##.', '#.#', '##.'], C: ['.##', '#..', '#..', '#..', '.##'],
    D: ['##.', '#.#', '#.#', '#.#', '##.'], E: ['###', '#..', '##.', '#..', '###'], G: ['.##', '#..', '#.#', '#.#', '.##'],
    I: ['###', '.#.', '.#.', '.#.', '###'], L: ['#..', '#..', '#..', '#..', '###'], M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
    N: ['#..#', '##.#', '#.##', '#..#', '#..#'], O: ['###', '#.#', '#.#', '#.#', '###'], P: ['##.', '#.#', '##.', '#..', '#..'],
    R: ['##.', '#.#', '##.', '#.#', '#.#'], S: ['.##', '#..', '.#.', '..#', '##.'], T: ['###', '.#.', '.#.', '.#.', '.#.'],
    U: ['#.#', '#.#', '#.#', '#.#', '###'], ' ': ['.', '.', '.', '.', '.'],
};
function pixelWord(word) {
    const rows = ['', '', '', '', '', ''];
    [...word].forEach((ch, i) => {
        const g = PIX[ch] || PIX[' '];
        for (let y = 0; y < 6; y++) rows[y] += (g[y] || '.'.repeat(g[0].length)) + (i < word.length - 1 ? '.' : '');
    });
    const out = [];
    for (let y = 0; y < 6; y += 2) {
        out.push([...rows[y]].map((a, x) => {
            const b = rows[y + 1][x];
            return a === '#' ? (b === '#' ? '█' : '▀') : (b === '#' ? '▄' : ' ');
        }).join(''));
    }
    return out;
}

// ── a window ──────────────────────────────────────────────────────────────────────────────────────────────
// Wendoes 8: the window in front has its title bar filled in the text colour and a 6px solid shadow.
// rows: [{ text, k (cell scale, default 1), bold, center }]
function windowSVG(T, theme, { title, cols, rows, label }) {
    const t = THEMES[theme];
    const cv = new Canvas();
    const pad = 14, bar = 30, border = 2, shadow = 6;
    const innerW = cols * T.cellW;
    const heights = rows.map((row) => T.cellH * (row.k || 1));
    const W = innerW + 2 * pad + 2 * border, H = bar + heights.reduce((a, b) => a + b, 0) + 2 * pad + 2 * border;
    cv.rect(shadow, shadow, W, H, `fill="${t.fg}"`);
    cv.rect(border / 2, border / 2, W - border, H - border, `fill="${t.bg}" stroke="${t.fg}" stroke-width="${border}"`);
    cv.rect(0, 0, W, bar + border, `fill="${t.fg}"`);
    // The title, then the window's buttons, in the bar's colour on the text colour.
    const ty = (bar + border - T.cellH) / 2;
    T.line(cv, title, border + pad, ty, 1, t, { bold: true, color: t.bg });
    const buttons = '[_][□][×]';
    T.line(cv, buttons, W - border - pad - T.width(buttons) * T.cellW, ty, 1, t, { bold: true, color: t.bg });
    let y = bar + border + pad;
    rows.forEach((row, i) => {
        const k = row.k || 1;
        const n = Math.floor(cols / k);
        const text = T.pad(row.text, n, row.center ? 'center' : row.right ? 'right' : 'left');
        T.line(cv, text, border + pad, y, k, t, { bold: row.bold });
        y += heights[i];
    });
    return cv.svg(W + shadow, H + shadow, label);
}

// ── the windows ───────────────────────────────────────────────────────────────────────────────────────────
const COLS = 76;

function frame(T, lines, cols) {   // an ASCII box round lines of text
    const inner = cols - 4;
    return [
        { text: `┌${'─'.repeat(cols - 2)}┐` },
        ...lines.map((l) => ({ ...l, text: `│ ${T.pad(T.cut(l.text, inner), inner, l.center ? 'center' : 'left')} │` })),
        { text: `└${'─'.repeat(cols - 2)}┘` },
    ];
}
const headline = (word) => pixelWord(word).map((text) => ({ text, center: true }));
const blank = { text: '' };

async function blogWindow(T) {
    const xml = (await get(`${SITE}/rss/en/feed.xml`)).toString();
    const items = xml.split('<item>').slice(1).map((it) => ({
        title: decode((it.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || ''),
        date: (it.match(/<pubDate>([^<]+)/) || [])[1],
    })).filter((x) => x.title);
    items.sort((a, b) => new Date(b.date) - new Date(a.date));
    const dw = Math.max(...items.map((x) => T.width(heb(x.date))));
    const posts = items.slice(0, 8).map((x) => ({ text: `${T.pad(heb(x.date), dw, 'right')}  ·  ${x.title}` }));
    return {
        name: 'blog', title: 'blog.txt — pelmeniboiler.github.io',
        label: `Pelmeniboiler, the blog: ${items.slice(0, 8).map((x) => x.title).join('; ')}`,
        cols: COLS,
        rows: [
            ...headline('PELMENIBOILER'),
            blank,
            ...frame(T, [{ text: `latest posts${' '.repeat(4)}rss: ${SITE.replace('https://', '')}/rss/` }, { text: '' }, ...posts], COLS),
        ],
    };
}

async function claudeWindow(T, rel, faces) {
    const per = COLS / 4;   // faces at twice the size: two cells each
    const rows = [];
    for (let i = 0; i < faces.length; i += per) rows.push({ text: faces.slice(i, i + per).join(''), k: 2, center: true });
    return {
        name: 'claude-emoji', title: 'CLAUDE.otf — pelmeniboiler/claude-emoji',
        label: `CLAUDE: Cute Little Avatars, Unicode, Dichromatic Emoticons. ${faces.length} faces, ${rel.tag}.`,
        cols: COLS,
        rows: [
            ...headline('CLAUDE'),
            { text: 'Cute Little Avatars, Unicode, Dichromatic Emoticons', center: true },
            blank,
            ...rows,
            blank,
            ...frame(T, [{ text: `${faces.length} faces · ${rel.tag} · ${heb(rel.date)} · the Claude sun wearing any face` }], COLS),
        ],
    };
}

async function standardWindow(T, rel, flags) {
    const per = COLS / 4;
    const rows = [];
    for (let i = 0; i < flags.length; i += per) rows.push({ text: flags.slice(i, i + per).join(''), k: 2, center: true });
    return {
        name: 'standard-flags', title: 'Standard-Mini.otf — pelmeniboiler/standard-flags',
        label: `Standard: Standard Typeface Alternative Non-color Display Approach for Regional Designators. ${rel.tag}.`,
        cols: COLS,
        rows: [
            ...headline('STANDARD'),
            { text: 'Standard Typeface Alternative Non-color Display', center: true },
            { text: 'Approach for Regional Designators', center: true },
            blank,
            ...rows,
            blank,
            ...frame(T, [{ text: `${flags.length} of its flags · ${rel.tag} · ${heb(rel.date)} · two colours and hatching` }], COLS),
        ],
    };
}

function decode(s) {
    return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
        .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').trim();
}

// Every flag the font draws, as the sequence that asks for it; a fixed sample of them, spread over the alphabet.
function flagsOf(font, n) {
    const seqs = [];
    const RI = (ch) => String.fromCodePoint(0x1F1E6 + ch.charCodeAt(0) - 97);
    const TAG = (ch) => String.fromCodePoint(0xE0000 + ch.charCodeAt(0));
    for (let id = 0; id < font.numGlyphs; id++) {
        const name = font.getGlyph(id).name || '';
        const m = name.match(/^flag_([a-z]{2})$/);
        if (m) seqs.push([...m[1]].map(RI).join(''));
    }
    const ok = seqs.filter((s) => font.layout(s).glyphs.length === 1).sort();
    const step = ok.length / n;
    return Array.from({ length: Math.min(n, ok.length) }, (_, i) => ok[Math.floor(i * step)]);
}

// ── main ──────────────────────────────────────────────────────────────────────────────────────────────────
const [claudeRel, standardRel] = await Promise.all([latestRelease('pelmeniboiler/claude-emoji'), latestRelease('pelmeniboiler/standard-flags')]);
const open = (buf) => fontkit.create(buf);
const T = new Type({
    mono: open(await cached('DejaVuSansMono.ttf', 'https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSansMono.ttf')),
    monoBold: open(await cached('DejaVuSansMono-Bold.ttf', 'https://cdn.jsdelivr.net/npm/dejavu-fonts-ttf@2.37.3/ttf/DejaVuSansMono-Bold.ttf')),
    symbols: open(await cached('Symbola-ModifiedNoRI.ttf', `${SITE}/styles/fonts/Symbola-ModifiedNoRI.ttf`)),
    claude: open(await releaseFile(claudeRel, 'dist/CLAUDE.otf')),
    standard: open(await releaseFile(standardRel, 'dist/Standard-Mini.otf')),   // the cut for small sizes
});
const faces = JSON.parse(await releaseFile(claudeRel, 'dist/CLAUDE.json')).faces.map((cp) => String.fromCodePoint(cp));
const flags = flagsOf(T.standard, 76);

const windows = [await blogWindow(T), await claudeWindow(T, claudeRel, faces), await standardWindow(T, standardRel, flags)];
await fs.mkdir(OUT, { recursive: true });
for (const w of windows) {
    for (const theme of Object.keys(THEMES)) {
        const file = path.join(OUT, `${w.name}-${theme}.svg`);
        const svg = windowSVG(T, theme, w);
        await fs.writeFile(file, svg);
        console.log(`${path.relative(ROOT, file)}  ${(svg.length / 1024).toFixed(0)} KB`);
    }
}
