/* =========================================================================
   Deposit payments, webinar countdown + recordings, certificates gallery,
   and installable-app (PWA) support.
   ========================================================================= */
(function () {
    'use strict';

    const $ = (sel, root = document) => root.querySelector(sel);
    const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const icon = (name) => '<svg aria-hidden="true"><use href="#i-' + name + '"/></svg>';
    const CONFIG = window.SITE_CONFIG || {};
    const WHATSAPP = CONFIG.whatsapp || '254708639473';
    const track = (name) => { if (typeof window.track === 'function') window.track(name); };

    /* ======================================================================
       PAYMENTS: every "pay" link opens pay/index.html, which sends the M-Pesa
       prompt (STK push) to the client's phone, with the till as a fallback there.
       ====================================================================== */
    const pay = CONFIG.payments || {};
    if (String(pay.mpesaTill || pay.mpesaPaybill || pay.paystackUrl || '').trim()) $$('[data-payment]').forEach((el) => { el.hidden = false; });
    // Old links (index.html#pay, or a "pay-modal" button in older content) go to the payment page
    const payPage = () => { location.href = 'pay/index.html'; };
    if (location.hash === '#pay') { history.replaceState(null, '', location.pathname); payPage(); }
    document.addEventListener('click', (e) => {
        const old = e.target.closest('[data-open-modal="pay-modal"]');
        if (old) { e.preventDefault(); e.stopImmediatePropagation(); track('payment-opened'); payPage(); }
    }, true);

    /* ======================================================================
       WEBINAR: countdown to the next weekly session + past recordings
       ====================================================================== */
    const W = CONFIG.webinar || {};
    const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
    let cdTimer = null;
    // Can be called again with values from the Settings tab of the Google Sheet
    function startCountdown(w) {
        const box = $('#countdown');
        if (!box) return;
        if (cdTimer) { clearInterval(cdTimer); cdTimer = null; }
        const dayIdx = DAYS.indexOf(String(w.day || '').trim().toLowerCase());
        const tm = /^(\d{1,2})[:.](\d{2})$/.exec(String(w.time || '').trim());
        if (dayIdx < 0 || !tm) { box.hidden = true; return; }
        const EAT = 3; // Nairobi is UTC+3 all year
        const duration = (w.durationMinutes || 60) * 60000;
        function nextStart(now) {
            // Work in Nairobi wall-clock time, then convert back to a real instant
            const local = new Date(now.getTime() + EAT * 3600000);
            const start = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), +tm[1], +tm[2]) - EAT * 3600000);
            let add = (dayIdx - local.getUTCDay() + 7) % 7;
            let s = new Date(start.getTime() + add * 86400000);
            if (s.getTime() + duration <= now.getTime()) s = new Date(s.getTime() + 7 * 86400000);
            return s;
        }
        box.hidden = false;
        const fmt = (d) => d.toLocaleString(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Nairobi' }) + ' (Nairobi time)';
        const pad = (n) => String(n).padStart(2, '0');
        let target = nextStart(new Date());
        function tick() {
            const now = new Date();
            if (now.getTime() >= target.getTime() + duration) target = nextStart(now);
            const diff = target.getTime() - now.getTime();
            const live = diff <= 0;
            $('#countdown-live').hidden = !live;
            $('.countdown-grid', box).hidden = live;
            $('#countdown-when').textContent = fmt(target);
            if (live) return;
            const s = Math.floor(diff / 1000);
            $('#cd-days').textContent = Math.floor(s / 86400);
            $('#cd-hours').textContent = pad(Math.floor((s % 86400) / 3600));
            $('#cd-mins').textContent = pad(Math.floor((s % 3600) / 60));
            $('#cd-secs').textContent = pad(s % 60);
        }
        tick();
        cdTimer = setInterval(tick, 1000);
    }
    startCountdown(W);

    const recs = (W.recordings || []).filter((r) => r && /^[\w-]{6,}$/.test(r.id || ''));
    if (recs.length && $('#recordings-grid')) {
        $('#webinar-recordings').hidden = false;
        $$('[data-recordings-link]').forEach((a) => { a.hidden = false; });
        $('#recordings-grid').innerHTML = recs.map((r) =>
            '<button type="button" class="recording" data-yt="' + esc(r.id) + '" aria-label="Play: ' + esc(r.title || 'Webinar recording') + '">' +
                '<span class="recording-thumb"><img src="https://i.ytimg.com/vi/' + esc(r.id) + '/hqdefault.jpg" alt="" loading="lazy"><span class="recording-play">' + icon('play') + '</span></span>' +
                '<span class="recording-title">' + esc(r.title || 'Webinar recording') + '</span>' +
            '</button>').join('');
        // Load the YouTube player only when a video is clicked (keeps the page fast)
        $('#recordings-grid').addEventListener('click', (e) => {
            const b = e.target.closest('[data-yt]');
            if (!b) return;
            const thumb = $('.recording-thumb', b);
            thumb.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + esc(b.dataset.yt) + '?autoplay=1&rel=0" title="' + esc(b.getAttribute('aria-label')) + '" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>';
            b.removeAttribute('data-yt');
            track('webinar-recording-played');
        });
    }

    /* ======================================================================
       CERTIFICATES GALLERY
       ====================================================================== */
    // Badge wall (js/config.js → badges, badgesTitle): one tile per badge, linking to its Credly page.
    // A badge without a url yet shows as a plain tile. The tile label drops the "SOLIDWORKS " prefix
    // the panel title already says (or set short: '...' on a badge).
    const badgeRow = $('#badge-row');
    const badges = Array.isArray(CONFIG.badges) ? CONFIG.badges : [];
    if (badgeRow && badges.length) {
        const issuers = [...new Set(badges.map((b) => b.issuer).filter(Boolean))];
        const ext = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
        badgeRow.innerHTML =
            '<div class="bw-head"><h4>' + esc(CONFIG.badgesTitle || 'Digital badges') + '</h4>' +
                '<span class="bw-count">' + badges.length + ' earned</span>' +
                '<p>' + (issuers.length ? 'Issued by ' + esc(issuers.join(', ')) + '. ' : '') + 'Tap a badge to verify it on Credly.</p></div>' +
            '<ul class="bw-grid">' + badges.map((b) => {
                const label = b.short || String(b.title).replace(/^(Certified )?SOLIDWORKS /i, '');
                const inner = '<img src="' + esc(b.image) + '" alt="" width="104" height="104" loading="lazy" decoding="async">' +
                    '<span class="bw-name">' + esc(label) + '</span>' + (b.url ? '<span class="bw-verify">Verify ' + ext + '</span>' : '');
                return '<li>' + (b.url
                    ? '<a class="bw-tile" href="' + esc(b.url) + '" target="_blank" rel="noopener" aria-label="' + esc(b.title) + ': verify on Credly">' + inner + '</a>'
                    : '<div class="bw-tile" aria-label="' + esc(b.title) + '">' + inner + '</div>') + '</li>';
            }).join('') + '</ul>';
        badgeRow.hidden = false;
    }

    const certGrid = $('#certs-grid');
    const certs = (Array.isArray(window.CERTIFICATES) ? window.CERTIFICATES : []).filter((c) => !(CONFIG.hiddenCertificates || []).includes(c.title));
    if (certGrid && certs.length) {
        certGrid.innerHTML = certs.map((c, i) =>
            '<article class="cert-card">' +
                '<span class="cert-icon bg-' + esc(c.tone || 'blue') + '">' + icon(c.icon || 'award') + '</span>' +
                '<div class="cert-body"><h4>' + esc(c.title) + '</h4><p>' + esc(c.issuer || '') + '</p>' +
                '<div class="cert-actions" data-cert="' + i + '"></div></div>' +
            '</article>').join('');
        const exists = (window.Site && window.Site.fileExists) || (() => Promise.resolve(false));
        certs.forEach((c, i) => {
            const box = $('[data-cert="' + i + '"]', certGrid);
            if (c.verify) box.insertAdjacentHTML('beforeend', '<a class="cert-link cert-credential" href="' + esc(c.verify) + '" target="_blank" rel="noopener">View credential <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6 M20 4l-9 9 M18 14v6H4V6h6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg></a>');
            if (!c.file) return;
            exists(c.file).then((ok) => {
                if (!ok) return;
                const pdf = /\.pdf$/i.test(c.file);
                box.insertAdjacentHTML('afterbegin', pdf
                    ? '<a class="cert-link" href="' + esc(c.file) + '" target="_blank" rel="noopener">View certificate ' + icon('arrow') + '</a>'
                    : '<button type="button" class="cert-link" data-cert-img="' + esc(c.file) + '" data-cert-title="' + esc(c.title) + '">View certificate ' + icon('arrow') + '</button>');
            });
        });
        certGrid.addEventListener('click', (e) => {
            const b = e.target.closest('[data-cert-img]');
            if (b && window.Site && window.Site.openLightbox) window.Site.openLightbox([b.dataset.certImg], 0, b.dataset.certTitle);
        });
    }

    /* ======================================================================
       AVAILABILITY BADGE (js/config.js → availability)
       ====================================================================== */
    const pill = $('#availability');
    function applyAvailability(av) {
        if (!pill || !av) return;
        const status = ['available', 'limited', 'booked'].indexOf(av.status) > -1 ? av.status : 'available';
        const msg = av.text || (status === 'limited' ? 'Limited availability: a few slots left this month'
            : status === 'booked' ? (av.from ? 'Fully booked. New projects from ' + av.from : 'Fully booked for now. Message me to join the waiting list')
            : 'Taking on new CAD projects & trainees');
        $('.pill-text', pill).textContent = msg;
        pill.classList.remove('is-available', 'is-limited', 'is-booked');
        if (status !== 'available' || av.text) pill.classList.add('is-' + status);
    }
    applyAvailability(CONFIG.availability || {});

    /* ---------- Announcement at the top of the homepage (Settings tab) ---------- */
    function applyAnnouncement(an) {
        const a = $('#announce');
        if (!a) return;
        if (!an || !an.text) { a.hidden = true; return; }
        $('.announce-text', a).textContent = an.text;
        const link = /^(https?:\/\/|#)/i.test(an.link || '') ? an.link : '#contact';
        a.href = link;
        if (/^https?:/i.test(link)) { a.target = '_blank'; a.rel = 'noopener'; } else { a.removeAttribute('target'); a.removeAttribute('rel'); }
        a.hidden = false;
    }
    applyAnnouncement(CONFIG.announcement);

    /* ---------- Settings tab of the Google Sheet overrides the values above ---------- */
    if (window.LiveData) window.LiveData.then((d) => {
        const S = d && d.settings;
        if (!S) return;
        if (S.availability) applyAvailability(S.availability);
        if (S.webinar && S.webinar.day && S.webinar.time) startCountdown(Object.assign({}, W, S.webinar));
        applyAnnouncement(S.announcement);
    });

    /* ======================================================================
       RATE CARD: the download button appears once the PDF exists
       ====================================================================== */
    $$('[data-if-pdf]').forEach((el) => {
        if (window.Site && window.Site.fileExists) window.Site.fileExists(el.getAttribute('href')).then((ok) => { if (ok) el.hidden = false; });
    });

    /* ======================================================================
       INSTALLABLE APP (PWA)
       ====================================================================== */
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
        window.addEventListener('load', () => {
            navigator.serviceWorker.register('sw.js').catch(() => { /* offline support unavailable */ });
        });
    }
    // The "Install the app" button (and the iPhone hint) is handled site-wide by js/account.js
})();
