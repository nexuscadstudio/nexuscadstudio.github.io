/* =========================================================================
   LIBRARY: flipbook viewer for PDFs (PDF.js + StPageFlip)
   - Cards: any element with id="pdf-grid" (or data-pdf-grid) gets one card
     per document. data-limit="2" shows only the first few (homepage),
     data-filters="pdf-filters" points at a box for category buttons.
   - Viewer: page-turn book (one page on phones), page thumbnails, zoom,
     full screen, print, download and a share link that opens the same
     document on the same page (#read=<id>&p=<page>).
   - The viewer builds its own markup, so it works on any page.
   ========================================================================= */
(function () {
    'use strict';

    /* ---------- EDIT THIS LIST TO ADD YOUR PDFs ----------
       id:       short name used in share links (letters, numbers, dashes)
       file:     path to the PDF from the site root (case-sensitive, no spaces)
       cover:    image for the card (much lighter than drawing page 1 of the PDF)
       category: groups the cards on the Library page (e.g. Reports, Guides, Profiles) */
    const PDF_WORKS = [
        { id: 'kirdi-report', title: 'Industrial Attachment Report: KIRDI', subtitle: 'Sheet metal, CNC & fabrication · 2025', category: 'Reports',
          description: 'Twelve weeks designing and fabricating sheet-metal components at the Kenya Industrial Research and Development Institute.',
          file: 'pdfs/kirdi-industrial-attachment-report.pdf', cover: 'images/pdf-covers/kirdi-industrial-attachment-report.jpg' },
        { id: 'simba-corp-guide', title: 'Simba Corp Graduate Engineer Trainee: Prep Guide', subtitle: 'Interview & written test prep', category: 'Guides',
          description: 'How to prepare for the graduate engineer trainee interview and written test.',
          file: 'pdfs/simba-corp-prep-guide.pdf', cover: 'images/pdf-covers/simba-corp-prep-guide.jpg' },
        { id: 'portfolio', title: 'Engineering Portfolio', subtitle: 'Selected projects', category: 'Profiles',
          description: 'Selected engineering and design projects, from concept to manufacture.',
          file: 'pdfs/edison-ochieng-portfolio.pdf', cover: 'images/pdf-covers/edison-ochieng-portfolio.jpg' },
        { id: 'rate-card', title: 'Nexus CAD Studio Rate Card', subtitle: 'Services & starting prices', category: 'Profiles',
          description: 'Every service with its starting price, on one printable page.',
          file: 'pdfs/nexus-cad-studio-rate-card.pdf', cover: 'images/pdf-covers/nexus-cad-studio-rate-card.jpg' },
        // { id: 'company-profile', title: 'Company Profile', subtitle: 'Brochure', category: 'Profiles', file: 'pdfs/company-profile.pdf', cover: 'images/pdf-covers/company-profile.jpg' },
    ];
    window.PDF_WORKS = PDF_WORKS;

    const me = document.currentScript;
    const ROOT = me ? me.src.replace(/js\/pdf-viewer\.js.*$/, '') : '';
    const url = (f) => (/^https?:/.test(f) ? f : ROOT + String(f).replace(/^\.?\//, ''));
    const $ = (id) => document.getElementById(id);
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

    /* How much of the available screen the book fills (0.6 smaller, 0.95 bigger) */
    const FIT = 0.96;
    const WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const LIBS = ['https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'https://cdn.jsdelivr.net/npm/page-flip@2.0.7/dist/js/page-flip.browser.js'];
    // The PDF libraries (~120 KB) are only downloaded when a document is opened
    let libs = null;
    function loadLibs() {
        if (window.pdfjsLib && window.St) return Promise.resolve();
        if (!libs) {
            libs = Promise.all(LIBS.map((src) => new Promise((resolve, reject) => {
                const s = document.createElement('script');
                s.src = src; s.onload = resolve; s.onerror = reject;
                document.head.appendChild(s);
            }))).then(() => { pdfjsLib.GlobalWorkerOptions.workerSrc = WORKER; }).catch((e) => { libs = null; throw e; });
        }
        return libs;
    }

    /* ---------- Viewer markup ---------- */
    const I = {
        close: '<path d="M6 6l12 12M18 6 6 18"/>',
        grid: '<rect x="4" y="4" width="6" height="6"/><rect x="14" y="4" width="6" height="6"/><rect x="4" y="14" width="6" height="6"/><rect x="14" y="14" width="6" height="6"/>',
        zoom: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5M8 11h6M11 8v6"/>',
        minus: '<path d="M6 12h12"/>', plus: '<path d="M12 6v12M6 12h12"/>',
        print: '<path d="M7 9V4h10v5"/><rect x="4" y="9" width="16" height="8" rx="1"/><rect x="7" y="14" width="10" height="6"/>',
        down: '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"/>',
        share: '<path d="M12 3v12M7 8l5-5 5 5M5 14v6h14v-6"/>',
        full: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
        prev: '<path d="M15 18 9 12l6-6"/>', next: '<path d="m9 18 6-6-6-6"/>'
    };
    const ico = (k) => '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + I[k] + '</svg>';
    function ensureViewer() {
        const old = $('pdf-viewer');
        if (old) old.remove();   // pages from before the redesign carry their own copy
        const v = document.createElement('div');
        v.id = 'pdf-viewer'; v.className = 'pdf-viewer';
        v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true'); v.setAttribute('aria-label', 'Document viewer'); v.setAttribute('aria-hidden', 'true');
        v.innerHTML = `
            <div class="pdf-toolbar">
                <button type="button" class="pdf-btn pdf-back" id="pdf-close" title="Close" aria-label="Close viewer">${ico('close')}</button>
                <div class="pdf-title" id="pdf-title"></div>
                <button type="button" class="pdf-btn" id="pdf-grid-btn" title="All pages" aria-label="Show all pages">${ico('grid')}</button>
                <button type="button" class="pdf-btn" id="pdf-zoom-btn" title="Zoom" aria-label="Zoom in on this page">${ico('zoom')}</button>
                <button type="button" class="pdf-btn" id="pdf-print" title="Print" aria-label="Print">${ico('print')}</button>
                <button type="button" class="pdf-btn" id="pdf-download" title="Download PDF" aria-label="Download PDF">${ico('down')}</button>
                <button type="button" class="pdf-btn" id="pdf-share" title="Share this page" aria-label="Share a link to this page">${ico('share')}</button>
                <button type="button" class="pdf-btn" id="pdf-fullscreen" title="Full screen" aria-label="Toggle full screen">${ico('full')}</button>
            </div>
            <div class="pdf-stage" id="pdf-stage"></div>
            <div class="pdf-thumbs" id="pdf-thumbs" hidden></div>
            <div class="pdf-zoom" id="pdf-zoom" hidden>
                <div class="pdf-zoom-bar">
                    <button type="button" class="pdf-btn" data-zoom="-1" aria-label="Zoom out">${ico('minus')}</button>
                    <span class="pdf-zoom-level" id="pdf-zoom-level">150%</span>
                    <button type="button" class="pdf-btn" data-zoom="1" aria-label="Zoom in">${ico('plus')}</button>
                    <button type="button" class="pdf-btn" data-zoom="0" aria-label="Close zoom">${ico('close')}</button>
                </div>
                <div class="pdf-zoom-scroll" id="pdf-zoom-scroll"></div>
            </div>
            <button type="button" class="pdf-nav prev" id="pdf-prev" aria-label="Previous page">${ico('prev')}</button>
            <button type="button" class="pdf-nav next" id="pdf-next" aria-label="Next page">${ico('next')}</button>
            <div class="pdf-bottom">
                <span class="pdf-counter" id="pdf-counter">1 / 1</span>
                <input type="range" id="pdf-slider" min="1" max="1" value="1" aria-label="Page">
            </div>
            <div class="pdf-loading" id="pdf-loading" role="status" aria-live="polite" aria-hidden="true" hidden><div class="pdf-spinner"></div><span id="pdf-loading-text"></span></div>`;
        document.body.appendChild(v);
        return v;
    }

    /* ---------- Cards ---------- */
    function card(item) {
        const c = document.createElement('button');
        c.type = 'button';
        c.className = 'pdf-card';
        c.dataset.category = item.category || '';
        c.innerHTML = '<span class="pdf-thumb"></span><span class="pdf-card-body"><span class="pdf-card-cat">' + esc(item.category || 'Document') + ' · PDF</span>' +
            '<span class="pdf-card-title">' + esc(item.title || 'Untitled') + '</span>' + (item.subtitle ? '<span class="pdf-card-sub">' + esc(item.subtitle) + '</span>' : '') +
            (item.description ? '<span class="pdf-card-desc">' + esc(item.description) + '</span>' : '') + '<span class="pdf-card-open">Read <span aria-hidden="true">→</span></span></span>';
        c.addEventListener('click', () => openPdf(item, 0));
        return c;
    }
    function buildGrid(grid) {
        const limit = parseInt(grid.dataset.limit || '0', 10);
        const list = limit ? PDF_WORKS.slice(0, limit) : PDF_WORKS;
        if (!list.length) { grid.innerHTML = '<p class="pdf-empty">Documents coming soon.</p>'; return; }
        const io = 'IntersectionObserver' in window ? new IntersectionObserver((entries) => entries.forEach((en) => {
            if (!en.isIntersecting) return;
            io.unobserve(en.target);
            loadThumb(en.target._item, en.target.querySelector('.pdf-thumb'));
        }), { rootMargin: '200px' }) : null;
        list.forEach((item) => {
            const c = card(item);
            c._item = item;
            grid.appendChild(c);
            io ? io.observe(c) : loadThumb(item, c.querySelector('.pdf-thumb'));
        });
        const filters = grid.dataset.filters && $(grid.dataset.filters);
        if (filters) {
            const cats = [...new Set(list.map((x) => x.category).filter(Boolean))];
            filters.innerHTML = ['All'].concat(cats).map((c, i) => '<button type="button" class="filter' + (i ? '' : ' is-active') + '" aria-pressed="' + !i + '" data-cat="' + esc(i ? c : '') + '">' + esc(c) + '</button>').join('');
            filters.addEventListener('click', (e) => {
                const b = e.target.closest('[data-cat]');
                if (!b) return;
                filters.querySelectorAll('[data-cat]').forEach((x) => { x.classList.toggle('is-active', x === b); x.setAttribute('aria-pressed', x === b); });
                grid.querySelectorAll('.pdf-card').forEach((c) => { c.hidden = !!b.dataset.cat && c.dataset.category !== b.dataset.cat; });
            });
        }
    }
    async function loadThumb(item, el) {
        try {
            if (item.cover) {
                const img = new Image();
                img.loading = 'lazy'; img.decoding = 'async'; img.alt = '';
                img.src = url(item.cover);
                el.appendChild(img);
            } else {
                await loadLibs();
                const doc = await pdfjsLib.getDocument(url(item.file)).promise;
                const page = await doc.getPage(1);
                const base = page.getViewport({ scale: 1 });
                const vp = page.getViewport({ scale: 420 / base.width });
                const c = document.createElement('canvas');
                c.width = vp.width; c.height = vp.height;
                await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                el.appendChild(c);
                doc.destroy();
            }
            el.classList.add('loaded');
        } catch (e) {
            el.textContent = 'Preview unavailable';
        }
    }

    /* ---------- Viewer ---------- */
    let viewer = null, stage = null, panel = null;
    let pdfDoc = null, flip = null, pageEls = [], current = null, token = 0, ratio = 1.414, lastFocus = null;
    const rendered = new Set(), rendering = new Set();

    let loaderTimer = 0;
    function setLoading(show, text, isError) {
        const box = $('pdf-loading');
        clearTimeout(loaderTimer);
        box.classList.toggle('error', !!isError);
        if (show) {
            box.hidden = false;
            box.setAttribute('aria-hidden', 'false');
            $('pdf-loading-text').textContent = text || '';
            requestAnimationFrame(() => box.classList.add('show'));
        } else {
            box.classList.remove('show');            // fades out (CSS), then leaves the page entirely
            box.setAttribute('aria-hidden', 'true');
            loaderTimer = setTimeout(() => { box.hidden = true; $('pdf-loading-text').textContent = ''; }, 300);
        }
    }
    function teardown() {
        try { if (flip) flip.destroy(); } catch (e) { /* ignore */ }
        flip = null;
        stage.innerHTML = '';
        panel.innerHTML = ''; panel.hidden = true;
        closeZoom();
        pageEls = [];
        rendered.clear(); rendering.clear();
        if (pdfDoc) { pdfDoc.destroy(); pdfDoc = null; }
    }

    async function openPdf(item, startPage) {
        if (!item) return;
        if (!viewer) wire();
        lastFocus = document.activeElement;
        viewer.classList.add('active');
        viewer.setAttribute('aria-hidden', 'false');
        document.body.style.overflow = 'hidden';
        $('pdf-title').textContent = item.title || '';
        $('pdf-close').focus();
        if (!window.pdfjsLib || !window.St) {
            setLoading(true, 'Loading…');
            try { await loadLibs(); } catch (e) { setLoading(true, 'The viewer could not load. Please check your connection and try again.', true); return; }
        }
        teardown();
        const my = ++token;
        current = item;
        setLoading(true, 'Loading…');
        if (typeof window.track === 'function') window.track('library-open-' + (item.id || 'pdf'));
        try {
            const task = pdfjsLib.getDocument(url(item.file));
            let done = false;   // progress events can arrive after the document is ready: ignore them then
            task.onProgress = (p) => {
                if (done || my !== token || !p.total) return;
                const pct = Math.min(100, Math.round((p.loaded / p.total) * 100));
                if (pct < 100) setLoading(true, 'Loading ' + pct + '%');
            };
            const doc = await task.promise;
            if (my !== token) { doc.destroy(); return; }
            pdfDoc = doc;
            const first = await doc.getPage(1);
            const vp = first.getViewport({ scale: 1 });
            ratio = vp.height / vp.width;
            done = true;
            buildBook(doc.numPages, Math.max(0, Math.min(doc.numPages - 1, startPage || 0)));
            const shown = flip ? flip.getCurrentPageIndex() : 0;    // the visible page is drawn before the loader goes
            for (let t = 0; t < 60 && my === token && !rendered.has(shown); t++) await new Promise((r) => setTimeout(r, 50));
            if (my === token) setLoading(false);
        } catch (e) {
            console.error('PDF error:', e);
            if (my === token) setLoading(true, location.protocol === 'file:' ? 'Open the live website, not the file on your computer.' : 'Could not load this document. Please try again later.', true);
        }
    }

    /* Size the book so both pages always fit on screen, centred */
    function fitBook() {
        const frame = stage.querySelector('.pdf-frame');
        if (!frame) return;
        const cs = getComputedStyle(stage), aw = stage.clientWidth, ah = stage.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
        const portrait = aw < 640;
        const pageW = Math.floor(Math.min(portrait ? aw : aw / 2, ah / ratio) * FIT);
        frame.style.width = pageW * (portrait ? 1 : 2) + 'px';
        frame.style.height = Math.floor(pageW * ratio) + 'px';
        frame.classList.toggle('is-portrait', portrait);
    }
    function buildBook(n, start) {
        // .pdf-frame: sized here and centred by the stage grid; .pdf-book: handed to page-flip, which fills the frame
        const frame = document.createElement('div');
        frame.className = 'pdf-frame';
        frame.innerHTML = '<span class="pdf-spine" aria-hidden="true"></span>';
        const book = document.createElement('div');
        book.className = 'pdf-book';
        frame.prepend(book);
        stage.appendChild(frame);
        pageEls = [];
        for (let i = 0; i < n; i++) {
            const p = document.createElement('div');
            p.className = 'pdf-page';
            if (i === 0 || i === n - 1) p.dataset.density = 'hard';
            pageEls.push(p);
        }
        fitBook();
        // Phones: one page at a time. page-flip only switches to one page when a page would be narrower than
        // minWidth, so on narrow screens minWidth is set just above half the frame
        const single = frame.classList.contains('is-portrait'), minW = single ? Math.ceil(frame.clientWidth / 2) + 2 : 120;
        flip = new St.PageFlip(book, {
            width: 400, height: Math.round(400 * ratio), size: 'stretch',
            minWidth: minW, maxWidth: 4000, minHeight: Math.round(minW * ratio), maxHeight: Math.round(4000 * ratio),
            showCover: true, usePortrait: true, drawShadow: true, maxShadowOpacity: 0.4,
            flippingTime: 650, mobileScrollSupport: false, startPage: start || 0
        });
        flip.loadFromHTML(pageEls);
        const slider = $('pdf-slider');
        slider.max = n; slider.value = (start || 0) + 1;
        flip.on('flip', (e) => sync(e.data));
        flip.on('changeOrientation', () => sync(flip.getCurrentPageIndex()));
        sync(flip.getCurrentPageIndex());
    }
    function sync(idx) {
        if (!pdfDoc || !flip) return;
        const n = pdfDoc.numPages;
        const spread = flip.getOrientation() === 'landscape' && idx > 0 && idx < n - 1;
        const frame = stage.querySelector('.pdf-frame');
        if (frame) { frame.classList.toggle('is-spread', spread); frame.classList.toggle('is-cover', !spread && flip.getOrientation() === 'landscape' && idx === 0); frame.classList.toggle('is-back', !spread && flip.getOrientation() === 'landscape' && idx >= n - 1); }
        $('pdf-counter').textContent = (spread ? (idx + 1) + '–' + (idx + 2) : (idx + 1)) + ' / ' + n;
        $('pdf-slider').value = idx + 1;
        [0, 1, 2, -1, 3, 4, -2, 5].forEach((o) => renderPage(idx + o));
        rendered.forEach((r) => { if (Math.abs(r - idx) > 14) freePage(r); });
        // Keep the address in step, so a copied link opens on this page
        if (current && current.id) history.replaceState(null, '', '#read=' + encodeURIComponent(current.id) + (idx ? '&p=' + (idx + 1) : ''));
    }
    async function renderPage(j) {
        if (!pdfDoc || j < 0 || j >= pdfDoc.numPages || rendered.has(j) || rendering.has(j)) return;
        rendering.add(j);
        const doc = pdfDoc;
        try {
            const page = await doc.getPage(j + 1);
            const base = page.getViewport({ scale: 1 });
            const vp = page.getViewport({ scale: Math.min(2.5, 1200 / base.width) });
            const c = document.createElement('canvas');
            c.width = vp.width; c.height = vp.height;
            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            if (doc !== pdfDoc) return;
            pageEls[j].replaceChildren(c);
            rendered.add(j);
        } catch (e) { /* page render cancelled or failed */ }
        finally { rendering.delete(j); }
    }
    function freePage(j) {
        const c = pageEls[j] && pageEls[j].firstChild;
        if (c) { c.width = 0; c.height = 0; }
        if (pageEls[j]) pageEls[j].replaceChildren();
        rendered.delete(j);
    }
    function closePdf() {
        if (!viewer || !viewer.classList.contains('active')) return;
        const d = document;
        if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        token++;
        const t = token;
        viewer.classList.remove('active');
        viewer.setAttribute('aria-hidden', 'true');
        document.body.style.overflow = '';
        if (/^#read=/.test(location.hash)) history.replaceState(null, '', location.pathname + location.search);
        if (lastFocus && lastFocus.focus) lastFocus.focus();
        setTimeout(() => { if (t === token) teardown(); }, 350);
    }

    /* ---------- Zoom: the current page, large; scroll or drag to look around ---------- */
    let zoom = 1.5;
    async function showZoom() {
        if (!pdfDoc || !flip) return;
        const box = $('pdf-zoom'), scroll = $('pdf-zoom-scroll');
        box.hidden = false;
        const idx = flip.getCurrentPageIndex(), doc = pdfDoc;
        $('pdf-zoom-level').textContent = Math.round(zoom * 100) + '%';
        try {
            const page = await doc.getPage(idx + 1);
            const base = page.getViewport({ scale: 1 });
            const fitW = Math.min(scroll.clientWidth - 32, 1000);
            const cssW = fitW * zoom, dpr = Math.min(2, window.devicePixelRatio || 1);
            const vp = page.getViewport({ scale: (cssW / base.width) * dpr });
            const c = document.createElement('canvas');
            c.width = vp.width; c.height = vp.height;
            c.style.width = cssW + 'px';
            await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            if (doc === pdfDoc && !box.hidden) scroll.replaceChildren(c);
        } catch (e) { /* ignore */ }
    }
    function closeZoom() { const z = $('pdf-zoom'); if (z) { z.hidden = true; $('pdf-zoom-scroll').replaceChildren(); } }
    // Drag to pan with a mouse (touch screens scroll natively)
    function dragToPan(el) {
        let sx = 0, sy = 0, sl = 0, st = 0, on = false;
        el.addEventListener('mousedown', (e) => { on = true; sx = e.clientX; sy = e.clientY; sl = el.scrollLeft; st = el.scrollTop; el.classList.add('is-dragging'); e.preventDefault(); });
        window.addEventListener('mousemove', (e) => { if (on) { el.scrollLeft = sl - (e.clientX - sx); el.scrollTop = st - (e.clientY - sy); } });
        window.addEventListener('mouseup', () => { on = false; el.classList.remove('is-dragging'); });
    }

    function toggleFullscreen() {
        const d = document;
        if (d.fullscreenElement || d.webkitFullscreenElement) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
        else { const req = viewer.requestFullscreen || viewer.webkitRequestFullscreen; if (req) req.call(viewer); }
    }
    function download() {
        if (!current) return;
        const a = document.createElement('a');
        a.href = url(current.file);
        a.download = current.file.split('/').pop() || 'document.pdf';
        document.body.appendChild(a); a.click(); a.remove();
    }
    function buildThumbs() {
        const doc = pdfDoc;
        const io = new IntersectionObserver((entries) => entries.forEach(async (en) => {
            if (!en.isIntersecting) return;
            io.unobserve(en.target);
            try {
                const pg = await doc.getPage(+en.target.dataset.n + 1);
                const b = pg.getViewport({ scale: 1 }), vp = pg.getViewport({ scale: 170 / b.width });
                const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
                await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
                en.target.prepend(c);
            } catch (e) { /* ignore */ }
        }), { root: panel });
        for (let i = 0; i < doc.numPages; i++) {
            const t = document.createElement('button');
            t.type = 'button';
            t.className = 'pdf-thumb-item'; t.dataset.n = i;
            t.setAttribute('aria-label', 'Page ' + (i + 1));
            t.innerHTML = '<span>' + (i + 1) + '</span>';
            t.addEventListener('click', () => { panel.hidden = true; flip.turnToPage(i); sync(flip.getCurrentPageIndex()); });
            panel.appendChild(t); io.observe(t);
        }
    }

    function wire() {
        viewer = ensureViewer();
        stage = $('pdf-stage'); panel = $('pdf-thumbs');
        $('pdf-close').addEventListener('click', closePdf);
        $('pdf-download').addEventListener('click', download);
        $('pdf-fullscreen').addEventListener('click', toggleFullscreen);
        $('pdf-prev').addEventListener('click', () => flip && flip.flipPrev());
        $('pdf-next').addEventListener('click', () => flip && flip.flipNext());
        $('pdf-slider').addEventListener('input', (e) => {
            if (!flip) return;
            flip.turnToPage(parseInt(e.target.value, 10) - 1);
            sync(flip.getCurrentPageIndex());
        });
        if (!viewer.requestFullscreen && !viewer.webkitRequestFullscreen) $('pdf-fullscreen').hidden = true;
        $('pdf-grid-btn').addEventListener('click', () => {
            if (!pdfDoc) return;
            if (!panel.hidden) { panel.hidden = true; return; }
            if (!panel.childElementCount) buildThumbs();
            panel.hidden = false;
        });
        $('pdf-zoom-btn').addEventListener('click', () => ($('pdf-zoom').hidden ? showZoom() : closeZoom()));
        $('pdf-zoom').addEventListener('click', (e) => {
            const b = e.target.closest('[data-zoom]');
            if (!b) return;
            const d = +b.dataset.zoom;
            if (!d) { closeZoom(); return; }
            zoom = Math.max(1, Math.min(4, zoom + d * 0.5));
            showZoom();
        });
        dragToPan($('pdf-zoom-scroll'));
        $('pdf-print').addEventListener('click', () => { if (current) window.open(url(current.file), '_blank'); });
        $('pdf-share').addEventListener('click', async () => {
            const link = location.href, t = $('pdf-title'), old = t.textContent;
            try {
                if (navigator.share) await navigator.share({ title: current ? current.title : 'Nexus CAD Studio', url: link });
                else { await navigator.clipboard.writeText(link); t.textContent = 'Link to this page copied'; setTimeout(() => (t.textContent = old), 1800); }
            } catch (e) { /* cancelled */ }
        });
        document.addEventListener('keydown', (e) => {
            if (!viewer.classList.contains('active')) return;
            if (e.key === 'ArrowRight' || e.key === 'PageDown') flip && flip.flipNext();
            else if (e.key === 'ArrowLeft' || e.key === 'PageUp') flip && flip.flipPrev();
            else if (e.key === 'Home' && flip) { flip.turnToPage(0); sync(0); }
            else if (e.key === 'End' && flip && pdfDoc) { flip.turnToPage(pdfDoc.numPages - 1); sync(flip.getCurrentPageIndex()); }
            else if (e.key === 'Escape' && !document.fullscreenElement) {
                if (!$('pdf-zoom').hidden) closeZoom(); else if (!panel.hidden) panel.hidden = true; else closePdf();
            }
        });
        const refit = () => {
            if (!flip || !pdfDoc) return;
            const frame = stage.querySelector('.pdf-frame'), was = frame && frame.classList.contains('is-portrait');
            fitBook();
            if (frame && frame.classList.contains('is-portrait') !== was) {   // phone <-> wide screen: rebuild for one or two pages
                const idx = flip.getCurrentPageIndex();
                try { flip.destroy(); } catch (e) { /* ignore */ }
                flip = null; stage.innerHTML = ''; rendered.clear(); rendering.clear();
                buildBook(pdfDoc.numPages, idx);
            } else flip.update();
        };
        window.addEventListener('resize', refit);
        document.addEventListener('fullscreenchange', () => setTimeout(refit, 150));
        document.addEventListener('webkitfullscreenchange', () => setTimeout(refit, 150));
    }

    /* ---------- Start ---------- */
    document.querySelectorAll('#pdf-grid, [data-pdf-grid]').forEach(buildGrid);
    // Open from a shared link: #read=<id>&p=<page>
    const m = /^#read=([^&]+)(?:&p=(\d+))?/.exec(location.hash);
    if (m) {
        const item = PDF_WORKS.find((x) => x.id === decodeURIComponent(m[1]));
        if (item) openPdf(item, m[2] ? parseInt(m[2], 10) - 1 : 0);
    }
    // Used by project cards (js/main.js) to open a project's report
    window.openPdfWork = (item, page) => openPdf(typeof item === 'string' ? PDF_WORKS.find((x) => x.id === item) : item, page || 0);
})();
