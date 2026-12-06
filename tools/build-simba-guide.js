/* Builds pdfs/simba-corp-prep-guide.pdf (and its library cover image) from
   content/simba-corp-prep-guide.html. Maths is written as HTML (italic variables,
   sub/superscripts, stacked fractions), so the PDF shows real formulas, not LaTeX.
   Run: node tools/build-simba-guide.js   (needs Playwright with Chromium) */
'use strict';
const path = require('path');
const fs = require('fs');

function loadPlaywright() {
    try { return require('playwright'); } catch (e) {
        return require(path.join(require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
    }
}

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'pdfs', 'simba-corp-prep-guide.pdf');
const COVER = path.join(ROOT, 'images', 'pdf-covers', 'simba-corp-prep-guide.jpg');
const b64 = (p) => fs.readFileSync(path.join(ROOT, p)).toString('base64');

// The site's own fonts, embedded so the document looks the same everywhere
const SITE_FONTS = [[400, 'poppins-400'], [500, 'poppins-500'], [600, 'poppins-600'], [700, 'poppins-700'], ['400', 'poppins-400-italic', 'italic']]
    .map(([w, f, st]) => `@font-face { font-family: 'Poppins'; font-weight: ${w}; font-style: ${st || 'normal'}; src: url(data:font/woff2;base64,${b64('fonts/' + f + '.woff2')}) format('woff2'); }`)
    .concat([`@font-face { font-family: 'JetBrains Mono'; font-weight: 100 800; src: url(data:font/woff2;base64,${b64('fonts/jetbrains-mono-latin.woff2')}) format('woff2'); }`,
        // Maths italics: a serif italic reads as maths, like a textbook
        `@font-face { font-family: 'Math Italic'; src: local('STIX Two Math'), local('Cambria Math'), local('Times New Roman Italic'), local('DejaVu Serif Italic'), local('Liberation Serif Italic'); font-style: italic; }`])
    .join('\n');

const body = fs.readFileSync(path.join(ROOT, 'content', 'simba-corp-prep-guide.html'), 'utf8').replace(/^<!--[\s\S]*?-->\s*/, '');
const logo = b64('images/nexus-cad-studio-logo.png');

const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Simba Corp Graduate Engineer Trainee: Interview &amp; Written Prep Guide</title>
<style>${SITE_FONTS}</style>
<style>
@page { size: A4; margin: 16mm 17mm 18mm; }
* { box-sizing: border-box; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0; font: 9.6pt/1.55 'Poppins', 'Segoe UI', Arial, sans-serif; color: #2a2f4a; }
b { font-weight: 600; color: #0c0f2e; }
.doc-head { position: relative; margin: 0 0 8mm; padding: 9mm 10mm 8mm; border-radius: 4mm; color: #fff; overflow: hidden;
  background: linear-gradient(rgba(255,255,255,.06) 1px, transparent 1px) 0 0 / 6mm 6mm, linear-gradient(90deg, rgba(255,255,255,.06) 1px, transparent 1px) 0 0 / 6mm 6mm, radial-gradient(120mm 80mm at 100% 0%, #2e3192, transparent 70%), #0c0f2e; }
.doc-head::after { content: ''; position: absolute; right: 9mm; top: 8mm; width: 14mm; height: 14mm; border-radius: 3.5mm; background: #fff url(data:image/png;base64,${logo}) center / 74% no-repeat; }
.doc-head .kicker { margin: 0; font: 500 7.6pt 'JetBrains Mono', monospace; letter-spacing: .14em; text-transform: uppercase; color: #6fcff2; }
.doc-head h1 { margin: 3mm 0 0; max-width: 135mm; font-size: 21pt; line-height: 1.12; font-weight: 600; letter-spacing: -.02em; }
.doc-head .lede { margin: 2mm 0 0; font-size: 11pt; color: #c9cee6; }
h2 { margin: 7mm 0 3mm; font-size: 13.5pt; font-weight: 600; letter-spacing: -.01em; color: #0c0f2e; break-after: avoid; }
h2.part { break-inside: avoid; margin-top: 9mm; padding-top: 4mm; border-top: 1.5px solid #0c0f2e; }
h2.part span { display: block; margin-bottom: 1mm; font: 500 7.6pt 'JetBrains Mono', monospace; letter-spacing: .14em; text-transform: uppercase; color: #0077a8; }
h3 { margin: 5mm 0 2mm; font-size: 10.8pt; font-weight: 600; color: #2e3192; break-after: avoid; }
h3 small { margin-left: 2mm; font: 500 7.4pt 'JetBrains Mono', monospace; letter-spacing: .06em; text-transform: uppercase; color: #5d6280; }
p { margin: 0 0 2mm; }
ul, ol { margin: 0 0 2mm; padding-left: 5mm; }
li { margin: 0 0 1.4mm; }
ul ul { margin-top: 1.2mm; padding-left: 5mm; list-style: circle; }
li::marker { color: #00a3e0; }
table.info { width: 100%; border-collapse: collapse; margin-bottom: 2mm; font-size: 9.4pt; }
table.info th, table.info td { padding: 2.2mm 3mm; border-bottom: 1px solid #e3e5ef; text-align: left; vertical-align: top; }
table.info th { width: 42mm; font-weight: 600; color: #0c0f2e; background: #f6f7fb; }
table.info tr:first-child th, table.info tr:first-child td { border-top: 1px solid #e3e5ef; }
/* Maths */
i { font-family: 'Math Italic', 'Times New Roman', Georgia, serif; font-style: italic; font-size: 1.08em; }
sub, sup { font-size: .72em; line-height: 0; }
sub i, sup i { font-size: 1em; }
.m, .eq { white-space: nowrap; }
.eq { display: inline-block; margin: .6mm 0; padding: .6mm 2.6mm; border-radius: 1.6mm; background: #f6f7fb; color: #0c0f2e; vertical-align: middle; }
p.eq, li > .eq:only-child { display: table; }
.frac { display: inline-flex; flex-direction: column; align-items: center; vertical-align: middle; margin: 0 .5mm; font-size: .92em; line-height: 1.25; }
.frac > span { padding: 0 1mm; }
.frac > span:first-child { border-bottom: .7pt solid currentColor; }
/* Questions */
.q { margin: 0 0 4mm; padding: 3.5mm 4.5mm; border: 1px solid #e3e5ef; border-radius: 3mm; break-inside: avoid; }
.q h3 { margin-top: 0; }
.opts { margin: 1mm 0 2mm; padding-left: 6mm; }
.opts li.right { font-weight: 600; color: #0c0f2e; }
.opts li.right { position: relative; }
.opts li.right::after { content: '✓'; position: absolute; left: -10.5mm; top: 0; color: #1f9d55; font-weight: 700; }
.frac sup { font-size: .85em; }
.ans { margin: 2mm 0 0; padding: 2.2mm 3mm; border-left: 2.5pt solid #00a3e0; background: #e6f6fc; border-radius: 0 2mm 2mm 0; }
.sol { margin-top: 2mm; padding: 2.2mm 3mm; border-left: 2.5pt solid #2e3192; background: #f6f7fb; border-radius: 0 2mm 2mm 0; }
.sol p { margin: 1.2mm 0; }
.sol .eq { padding: 0; background: none; }
/* Interview Q&A */
.qa { margin: 0 0 3.5mm; break-inside: avoid; }
.qq { margin: 0 0 1.2mm; font-weight: 600; color: #0c0f2e; }
.qq::before { content: 'Q'; display: inline-grid; place-items: center; width: 4.6mm; height: 4.6mm; margin-right: 2mm; border-radius: 1.2mm; background: #0c0f2e; color: #fff; font: 600 7pt 'JetBrains Mono', monospace; vertical-align: .3mm; }
.aa { margin: 0 0 0 6.6mm; padding-left: 3mm; border-left: 1.5px solid #e3e5ef; color: #3a3f5c; }
.aa ol { margin: 1mm 0 0; }
</style></head><body>${body}</body></html>`;

(async () => {
    const browser = await loadPlaywright().chromium.launch();
    const page = await browser.newPage();
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const foot = `<div style="width:100%;padding:0 17mm;font:7pt Arial,sans-serif;color:#8a8fa8;display:flex;justify-content:space-between">
        <span>Simba Corp GET · Interview &amp; written prep guide</span><span>Nexus CAD Studio · <span class="pageNumber"></span> / <span class="totalPages"></span></span></div>`;
    await page.pdf({ path: OUT, format: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: foot,
        margin: { top: '16mm', right: '17mm', bottom: '18mm', left: '17mm' } });
    // Page-1 cover for the library card
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: 794, height: 1123 });
    await page.addStyleTag({ content: 'body { padding: 16mm 17mm; }' });
    await page.screenshot({ path: COVER, type: 'jpeg', quality: 80, clip: { x: 0, y: 0, width: 794, height: 1123 } });
    await browser.close();
    console.log('wrote ' + path.relative(ROOT, OUT));
})();
