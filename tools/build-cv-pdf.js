#!/usr/bin/env node
/* =========================================================================
   Makes pdfs/edison-ochieng-cv.pdf (the "Download CV (PDF)" button) from the
   online CV page, cv/index.html, so the two always say the same thing.
   Chromium prints the page with its print styles: the PDF has real text (it
   can be searched and copied, and stays sharp at any zoom) and working links
   (View credential, LinkedIn, email, website).

   It only rebuilds when the CV page or the site styles changed since the last
   PDF (fingerprint in pdfs/edison-ochieng-cv.version).

   Run:  node tools/build-cv-pdf.js            rebuild if needed
         node tools/build-cv-pdf.js --check    only report (exit 2 = needs rebuilding)
         node tools/build-cv-pdf.js --force    rebuild anyway
   ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.join(ROOT, 'pdfs/edison-ochieng-cv.pdf');
const STAMP = path.join(ROOT, 'pdfs/edison-ochieng-cv.version');
const CHECK = process.argv.includes('--check');
const FORCE = process.argv.includes('--force');

function loadPlaywright() {
    try { return require('playwright'); } catch (e) {
        return require(path.join(require('child_process').execSync('npm root -g').toString().trim(), 'playwright'));
    }
}

// What the PDF depends on: the CV page, the styles and this script
const hash = crypto.createHash('sha1');
['cv/index.html', 'css/style.css', 'tools/build-cv-pdf.js', 'images/profile/edison.jpg']
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
    .forEach((f) => hash.update(f).update(fs.readFileSync(path.join(ROOT, f))));
const version = hash.digest('hex').slice(0, 12);
const current = fs.existsSync(STAMP) ? fs.readFileSync(STAMP, 'utf8').trim() : '';

if (!FORCE && current === version && fs.existsSync(OUT)) { console.log('CV PDF is up to date.'); process.exit(0); }
if (CHECK) { console.log('pdfs/edison-ochieng-cv.pdf needs rebuilding'); process.exit(2); }

// A tiny local web server, so the page loads its styles, fonts and photo as it does online
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png',
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json', '.ico': 'image/x-icon' };
const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/\/$/, '/index.html');
    const file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
});

(async () => {
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const browser = await loadPlaywright().chromium.launch();
    try {
        const page = await browser.newPage();
        // Only the site's own files: no analytics, widgets or other outside requests
        await page.route('**/*', (route) => (route.request().url().startsWith(base) ? route.continue() : route.abort()));
        await page.goto(base + '/cv/index.html', { waitUntil: 'networkidle' });
        // Links inside the site (e.g. "Email me" → the contact form) point at the live site in the PDF
        await page.evaluate((site) => document.querySelectorAll('a[href]').forEach((a) => {
            const href = a.getAttribute('href');
            if (!/^(https?:|mailto:|tel:|#)/i.test(href)) a.href = new URL(href, site + 'cv/').href;
        }), 'https://nexuscadstudio.github.io/');
        await page.emulateMedia({ media: 'print' });
        await page.evaluate(() => document.fonts.ready);
        await page.pdf({ path: OUT, format: 'A4', printBackground: true, preferCSSPageSize: true, displayHeaderFooter: false, tagged: true, outline: true });
    } finally {
        await browser.close();
        server.close();
    }
    fs.writeFileSync(STAMP, version + '\n');
    console.log('wrote pdfs/edison-ochieng-cv.pdf (' + Math.round(fs.statSync(OUT).size / 1024) + ' KB)');
})().catch((err) => { console.error(err); server.close(); process.exit(1); });
