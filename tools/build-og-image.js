/* Builds og-image.jpg (1200×630), the picture shown when the site link is shared
   on WhatsApp, LinkedIn, Facebook, X, etc.  Run: node tools/build-og-image.js */
const path = require('path');
const fs = require('fs');
const { chromium } = require(require('child_process').execSync('npm root -g').toString().trim() + '/playwright');

// The site's own fonts, embedded so the document looks the same everywhere (no Google Fonts needed)
const SITE_FONTS = [[300, 'poppins-300'], [400, 'poppins-400'], [500, 'poppins-500'], [600, 'poppins-600'], [700, 'poppins-700'], [800, 'poppins-800']]
    .map(([w, file]) => ['Poppins', file + '.woff2', String(w)]).concat([['JetBrains Mono', 'jetbrains-mono-latin.woff2', '100 800']])
    .map(([f, file, w]) => `@font-face { font-family: '${f}'; font-weight: ${w}; src: url(data:font/woff2;base64,${require('fs').readFileSync(require('path').join(__dirname, '..', 'fonts', file)).toString('base64')}) format('woff2'); }`).join('\n');

const ROOT = path.join(__dirname, '..');
const img = (p) => 'data:image/jpeg;base64,' + fs.readFileSync(path.join(ROOT, p)).toString('base64');

const html = `<!doctype html><html><head><meta charset="utf-8">
<style>${SITE_FONTS}</style>
<style>
* { box-sizing: border-box; margin: 0; }
body { width: 1200px; height: 630px; overflow: hidden; font-family: 'Poppins', sans-serif; color: #fff; position: relative;
  background: linear-gradient(rgba(255,255,255,.05) 1px, transparent 1px) 0 0 / 30px 30px,
              linear-gradient(90deg, rgba(255,255,255,.05) 1px, transparent 1px) 0 0 / 30px 30px,
              radial-gradient(800px 560px at 100% 0%, #2e3192 0%, transparent 65%), #0c0f2e; }
.left { position: absolute; left: 72px; top: 64px; width: 660px; }
.brand { display: flex; align-items: center; gap: 16px; }
.mark { width: 64px; height: 64px; border-radius: 16px; background: #fff; display: grid; place-items: center; }
.mark img { width: 76%; height: 76%; object-fit: contain; }
.brand b { font-size: 26px; font-weight: 700; letter-spacing: -.01em; }
.brand small { display: block; font: 500 14px 'JetBrains Mono', monospace; letter-spacing: .12em; color: #6fcff2; margin-top: 3px; }
h1 { margin-top: 46px; font-weight: 700; font-size: 70px; line-height: 1.02; letter-spacing: -.03em; }
h1 span { color: #00a3e0; }
.role { margin-top: 22px; font-size: 25px; font-weight: 500; color: #c9cee6; line-height: 1.35; }
.foot { position: absolute; left: 72px; bottom: 50px; display: flex; gap: 12px; align-items: center; font: 500 17px 'JetBrains Mono', monospace; color: #c9cee6; letter-spacing: .04em; }
.dot { width: 6px; height: 6px; background: #00a3e0; }
.shot { position: absolute; border-radius: 18px; overflow: hidden; border: 3px solid rgba(255,255,255,.9); box-shadow: 0 24px 50px rgba(0,0,0,.45); background: #222; }
.shot img { width: 100%; height: 100%; object-fit: cover; display: block; }
.s1 { width: 340px; height: 230px; right: 56px; top: 70px; }
.s2 { width: 300px; height: 210px; right: 150px; top: 330px; }
.tag { position: absolute; right: 40px; top: 470px; padding: 10px 16px; border-radius: 12px; background: #fff; color: #0c0f2e; font-weight: 700; font-size: 16px; line-height: 1.2; box-shadow: 0 12px 30px rgba(0,0,0,.35); }
.tag small { display: block; font-weight: 500; font-size: 13px; color: #5d6280; }
</style></head><body>
<div class="left">
  <div class="brand"><span class="mark"><img src="${'data:image/png;base64,' + fs.readFileSync(path.join(ROOT, 'images', 'nexus-cad-studio-logo.png')).toString('base64')}" alt=""></span><div><b>Nexus CAD Studio</b><small>NAIROBI, KENYA</small></div></div>
  <h1>CAD design, drawings &amp; <span>training</span> that get built.</h1>
  <p class="role">3D models, manufacturing drawings, simulation and branding. Pay by M-Pesa, track it online.</p>
</div>
<div class="foot">3D CAD<span class="dot"></span>SIMULATION<span class="dot"></span>DRAWINGS<span class="dot"></span>TRAINING</div>
<div class="shot s1"><img src="${img('images/engineering/designathon/designathon-hub-01.jpg')}"></div>
<div class="shot s2"><img src="${img('images/engineering/coffee-machine/coffee-machine-01-800.jpg')}"></div>
<div class="tag">Autodesk Designathon<small>2025 Honorable Mention</small></div>
</body></html>`;

(async () => {
    const b = await chromium.launch();
    const p = await b.newPage({ viewport: { width: 1200, height: 630 } });
    await p.setContent(html, { waitUntil: 'networkidle' });
    await p.evaluate(() => document.fonts.ready);
    await p.screenshot({ path: path.join(ROOT, 'og-image.jpg'), type: 'jpeg', quality: 86 });
    await b.close();
    console.log('wrote og-image.jpg');
})();
