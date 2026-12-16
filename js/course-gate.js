/* =========================================================================
   Members-only and paid courses: solidworks/ (members only) and the paid
   courses such as solidworks-configurations/ (data-paid="1").
   - The lessons are files in <course>/data/, encrypted (AES-256-GCM). They
     are built from a private repository (see its README), never stored readable here.
   - After the person logs in (js/account.js), the Google Sheet script checks
     their token and, if they have access, sends the unlock key. The browser then
     decrypts the course outline and each lesson as it is opened.
   - The owner also sees "Manage access": give or remove access by email.
   - A paid course shows everyone else its sales page (the HTML already in #sw-app),
     the free preview lessons (data/public.json, plain text on purpose) and a buy box:
     log in, then pay by M-Pesa prompt (js/pages.js, NexusMpesa) or card (Paystack's
     page, then back here with ?card=NXC…). The sheet gives access as soon as it is
     paid, and this page opens the course. The price always comes from the sheet.
     If the sheet can't sell yet, the box falls back to the till and WhatsApp.
   - Lesson progress is kept in this browser (localStorage), like the Excel course.
   Pages: #/ the course home, #/<lesson-slug> a lesson, #/access the access list.
   ========================================================================= */
(function () {
    'use strict';

    const app = document.getElementById('sw-app');
    if (!app) return;
    const COURSE = app.dataset.course || 'solidworks';
    const API = app.dataset.api || '';
    const DATA = app.dataset.data || 'data/';
    const PAID = app.dataset.paid === '1';
    const NAME = app.dataset.name || 'SolidWorks course';
    const HOME = app.dataset.path || 'solidworks/';   // this page, from the site root (log-in links come back here)
    const LIST_PRICE = Number(app.dataset.price) || 0;
    // The first course keeps its old storage names, so nobody's progress is lost
    const DONE = COURSE === 'solidworks' ? 'sw-course-done' : 'sw-course-done-' + COURSE;
    const KEYCACHE = COURSE === 'solidworks' ? 'sw-course-key' : 'sw-course-key-' + COURSE;
    const BUYFLAG = 'sw-buy-' + COURSE, PHONE = 'sw-mpesa-phone';
    const WA = app.dataset.whatsapp || '';
    const SALES = PAID ? app.innerHTML : '';   // the sales page, as built (shown again whenever needed)
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const icon = (n) => '<svg aria-hidden="true"><use href="#i-' + n + '"/></svg>';
    const $ = (sel, root) => (root || document).querySelector(sel);
    const kes = (n) => 'KES ' + Number(n || 0).toLocaleString('en-US');
    const hashSlug = () => decodeURIComponent((location.hash.match(/^#\/([\w-]*)/) || [])[1] || '');

    let key = null, outline = null, admin = false, me = '';
    let mode = '', shown = '', justBought = false;
    const lessonCache = new Map();

    /* ---------- The sheet ---------- */
    async function api(params) {
        if (!API) return { ok: false, error: 'setup' };
        const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 25000);
        try {
            const res = await fetch(API + (API.includes('?') ? '&' : '?') + new URLSearchParams(params).toString(), { signal: ctrl.signal });
            return await res.json();
        } catch (e) { return { ok: false, error: 'network' }; } finally { clearTimeout(timer); }
    }
    const account = () => window.NexusAccount;
    const session = () => (account() ? account().user() : null);

    /* ---------- Decryption: file = 12-byte IV, then ciphertext + 16-byte tag ---------- */
    async function importKey(b64) {
        const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
        return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    }
    async function openFile(name, fresh) {
        const res = await fetch(DATA + name, fresh ? { cache: 'no-store' } : {});
        if (!res.ok) throw new Error('missing ' + name);
        const buf = new Uint8Array(await res.arrayBuffer());
        const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: buf.slice(0, 12) }, key, buf.slice(12));
        return new TextDecoder().decode(plain);
    }
    // The key is kept for this tab only (gone when the tab closes), so a reload doesn't wait for the sheet
    const cachedKey = (email) => { try { const c = JSON.parse(sessionStorage.getItem(KEYCACHE) || 'null'); return c && c.email === email && Date.now() - c.at < 3600e3 ? c : null; } catch (e) { return null; } };
    const keepKey = (c) => { try { if (c) sessionStorage.setItem(KEYCACHE, JSON.stringify(c)); else sessionStorage.removeItem(KEYCACHE); } catch (e) { /* private mode */ } };

    /* ---------- Hero ---------- */
    const hero = {
        box: $('[data-sw-hero]'), crumbs: $('[data-sw-crumbs]'), kicker: $('[data-sw-kicker]'), title: $('[data-sw-title]'),
        lede: $('[data-sw-lede]'), byline: $('[data-sw-byline]'), actions: $('[data-sw-actions]')
    };
    const firstTitle = hero.title ? hero.title.innerHTML : '', firstLede = hero.lede ? hero.lede.textContent : '', firstKicker = hero.kicker ? hero.kicker.textContent : '';
    const firstByline = hero.byline && !hero.byline.hidden ? hero.byline.innerHTML : '', firstActions = hero.actions && !hero.actions.hidden ? hero.actions.innerHTML : '';
    const firstDoc = document.title, TITLE = (hero.title && hero.title.textContent.trim()) || NAME;
    // o.sales: the hero exactly as built (the sales page)
    function setHero(o) {
        if (hero.box) hero.box.className = hero.box.className.replace(/\btheme-\w+/, 'theme-' + (o.theme || 'blue'));
        if (hero.kicker) hero.kicker.textContent = o.kicker || firstKicker;
        if (hero.title) { if (o.title) hero.title.textContent = o.title; else hero.title.innerHTML = firstTitle; }
        if (hero.lede) hero.lede.textContent = o.lede || firstLede;
        const by = o.sales ? firstByline : o.byline, act = o.sales ? firstActions : o.actions;
        if (hero.byline) { hero.byline.hidden = !by; hero.byline.innerHTML = by || ''; }
        if (hero.actions) { hero.actions.hidden = !act; hero.actions.innerHTML = act || ''; }
        if (hero.crumbs) hero.crumbs.innerHTML = '<a href="../index.html">Home</a><span aria-hidden="true">/</span><a href="../training/index.html">Training</a><span aria-hidden="true">/</span>' +
            (o.crumb ? '<a href="#/">' + esc(NAME) + '</a><span aria-hidden="true">/</span><span aria-current="page">' + esc(o.crumb) + '</span>' : '<span aria-current="page">' + esc(NAME) + '</span>');
        document.title = o.pageTitle ? o.pageTitle + ' | Nexus CAD Studio' : firstDoc;
    }

    /* ---------- Messages: logged out, no access, set-up, errors ---------- */
    function card(iconName, title, body, actions) {
        setHero({});
        shown = '';
        app.innerHTML = `<section class="section sw-gate"><div class="container narrow">
            <div class="sw-gate-card">
                <span class="sw-gate-icon">${icon(iconName)}</span>
                <h2>${title}</h2>
                ${body}
                <div class="sw-gate-actions">${actions || ''}</div>
            </div></div></section>`;
    }
    const waHref = (text) => `https://wa.me/${esc(WA)}?text=${encodeURIComponent(text)}`;
    const waLink = (text, label) => WA ? `<a class="btn btn-outline" href="${waHref(text)}" target="_blank" rel="noopener">${icon('whatsapp')} ${label || 'Ask on WhatsApp'}</a>` : '';
    const loginUrl = '../account/index.html?next=' + HOME + 'index.html';
    function loggedOut(expired) {
        card('lock', 'This course is for trainees',
            `<p>${expired ? 'Your session ended. ' : ''}The ${esc(NAME)} opens for Nexus CAD Studio trainees. Log in with the email address you enrolled with: you will get a 6-digit code by email, no password.</p>`,
            `<a class="btn btn-sun" href="${loginUrl}">Log in ${icon('arrow')}</a>
             <a class="btn btn-outline" href="../training/solidworks.html">About the SolidWorks class</a>`);
    }
    function noAccess(email) {
        card('lock', 'No access yet on this account',
            `<p>You are logged in as <strong>${esc(email)}</strong>, which doesn't have access to the ${esc(NAME)} yet.</p>
             <p>Enrolled in the class? Ask Edison to add this email, or log in with the email you enrolled with.</p>`,
            `${waLink('Hello Edison, please give my account access to the ' + NAME + ': ' + email)}
             <button type="button" class="btn btn-outline" data-sw-logout>Log in with another email</button>
             <a class="btn btn-outline" href="../training/solidworks.html">About the SolidWorks class</a>`);
        const b = $('[data-sw-logout]', app);
        if (b) b.addEventListener('click', switchAccount);
    }
    function switchAccount() { try { sessionStorage.setItem(BUYFLAG, '1'); } catch (e) { /* private mode */ } account().logout(); location.href = loginUrl; }
    function notReady(isAdmin) {
        card('gear', isAdmin ? 'One step left: set the unlock key' : 'The course is being set up',
            isAdmin ? `<p>The Google Sheet doesn't have the course's unlock key yet. In the sheet, choose the menu <strong>Website → Courses: set an unlock key</strong>${PAID ? ', choose <strong>' + esc(COURSE) + '</strong>' : ''} and paste the key from <code>${PAID ? 'courses/' + esc(COURSE) + '/' : ''}course.key</code> in the course repository. Then reload this page.</p>`
                : `<p>The course isn't open yet. Please try again a little later.</p>`, '');
    }
    function failed(why) {
        card('gear', 'The course didn\'t open',
            `<p>${why === 'network' ? 'We couldn\'t reach the server. Check your internet connection and try again.' : why === 'busy' ? 'Too many requests right now. Wait a minute and try again.' : 'Something went wrong while opening the course. Please try again.'}</p>`,
            `<button type="button" class="btn btn-sun" data-sw-retry>Try again</button>`);
        const b = $('[data-sw-retry]', app);
        if (b) b.addEventListener('click', () => start(true));
    }
    function loading(text) {
        shown = '';
        app.innerHTML = `<section class="section sw-gate"><div class="container narrow"><p class="sw-loading" role="status"><span class="sw-spinner" aria-hidden="true"></span>${esc(text || 'Opening the course…')}</p></div></section>`;
    }

    /* ---------- Start: log-in check, key, outline ---------- */
    let starting = 0;
    async function start(force) {
        const run = ++starting;
        const s = session();
        key = null; outline = null; admin = false; mode = '';
        if (!s) { keepKey(null); if (PAID) sales(); else loggedOut(false); return; }
        me = s.email;
        let c = force ? null : cachedKey(s.email);
        if (!c) {
            if (PAID) sales('checking'); else loading();
            const r = await api({ action: 'course', course: COURSE, t: s.t });
            if (run !== starting) return;
            if (!r || !r.ok) {
                keepKey(null);
                if (r && r.error === 'login') { account().logout(); if (PAID) sales(); else loggedOut(true); }
                else if (r && r.error === 'access') { if (PAID) sales(); else noAccess(r.email || s.email); }
                else if (PAID && r && r.error === 'invalid') sales();   // the sheet's script doesn't know this course yet: the box offers the till
                else if (r && r.error === 'setup') notReady(r.admin);
                else if (PAID) sales('error:' + ((r && r.error) || ''));
                else failed(r && r.error);
                return;
            }
            c = { email: s.email, key: r.key, admin: !!r.admin, at: Date.now() };
            keepKey(c);
        }
        try {
            key = await importKey(c.key);
            admin = c.admin;
            if (!outline) outline = JSON.parse(await openFile('course.bin', true));
        } catch (e) {
            keepKey(null);
            if (run === starting) failed('data');
            return;
        }
        if (run !== starting) return;
        mode = 'course';
        route();
    }

    /* ---------- Progress (this browser only) ---------- */
    const done = () => { try { const v = JSON.parse(localStorage.getItem(DONE) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; } };
    const saveDone = (list) => { try { localStorage.setItem(DONE, JSON.stringify(list)); } catch (e) { /* private mode */ } };
    function paintProgress() {
        const d = done(), all = outline ? outline.lessons : [];
        const count = all.filter((l) => d.includes(l.slug)).length;
        document.querySelectorAll('[data-lesson]', app).forEach((a) => a.classList.toggle('is-done', d.includes(a.getAttribute('data-lesson'))));
        document.querySelectorAll('[data-xl-count]').forEach((el) => { el.textContent = count ? count + ' / ' + all.length + ' done' : ''; });
        const box = $('[data-xl-progress]', app);
        if (box) {
            box.hidden = count === 0;
            $('[data-xl-progress-text]', box).textContent = count === all.length ? 'All ' + all.length + ' lessons complete. Well done!' : count + ' of ' + all.length + ' lessons complete';
            $('[data-xl-progress-bar]', box).style.width = Math.round(count / Math.max(1, all.length) * 100) + '%';
            const next = all.find((l) => !d.includes(l.slug));
            document.querySelectorAll('[data-xl-continue]').forEach((a) => {
                if (!next) return;
                a.setAttribute('href', '#/' + next.slug);
                if (a.classList.contains('btn') && count) a.firstChild.nodeValue = 'Continue with lesson ' + next.n + ' ';
            });
        }
        document.querySelectorAll('[data-done]', app).forEach((b) => {
            const on = d.includes(b.getAttribute('data-done'));
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            $('span', b).textContent = on ? 'Completed. Tap to undo' : b.getAttribute('data-label');
        });
    }

    /* ---------- Pages ---------- */
    function route() {
        if (!outline) return;
        const slug = hashSlug();
        if (slug === 'access' && admin) return accessPage();
        const l = outline.lessons.find((x) => x.slug === slug);
        if (l) return lessonPage(l);
        return homePage();
    }
    const modOf = (l, src) => (src || outline).modules.find((m) => m.n === l.module) || {};

    function homePage() {
        const all = outline.lessons, first = all[0], welcome = justBought;
        shown = '';
        justBought = false;
        setHero({ kicker: (PAID ? 'Your course · ' : 'Members only · ') + all.length + ' lessons', lede: outline.lede, actions:
            `<a class="btn btn-sun" href="#/${esc(first.slug)}" data-xl-continue>Start lesson 1 ${icon('arrow')}</a>${admin ? `<a class="btn btn-outline-light" href="#/access">${icon('users')} Manage access</a>` : ''}`,
            byline: `<span>${all.length} lessons</span> · <span>${outline.modules.length} modules</span> · <span>about ${outline.hours} hours</span>` });
        app.innerHTML = `<section class="section xl-modules sw-home">
            <div class="container">
                ${welcome ? `<div class="sw-owner-note sw-welcome" role="status"><span>${icon('check')}</span><p><strong>Welcome to the course!</strong> Your payment is confirmed and the receipt is on its way to <strong>${esc(me)}</strong>. Log in with this email on any device to come back. Start with lesson 1.</p></div>` : ''}
                ${admin ? `<div class="sw-owner-note"><span>${icon('users')}</span><p>You are the course owner. <a href="#/access">Manage access</a>: ${PAID ? 'see who bought the course, or give or remove access by email.' : 'give trainees access by email, or remove it.'}</p></div>` : ''}
                <div class="xl-progress" data-xl-progress hidden>
                    <div><strong data-xl-progress-text></strong><a href="#/${esc(first.slug)}" data-xl-continue>Continue ${icon('arrow')}</a></div>
                    <div class="xl-progress-bar"><span data-xl-progress-bar></span></div>
                </div>
${outline.modules.map((mod) => { const ls = all.filter((l) => l.module === mod.n); return `                <article class="xl-module theme-${esc(mod.theme)}" id="module-${mod.n}">
                    <header class="xl-module-head">
                        <span class="xl-module-icon">${icon(mod.icon || 'cube')}</span>
                        <div>
                            <p class="xl-module-kicker">Module ${mod.n} · ${ls.length} lessons</p>
                            <h2>${esc(mod.title)}</h2>
                            <p>${esc(mod.summary)}</p>
                        </div>
                    </header>
                    <ol class="xl-lessons" start="${ls[0] ? ls[0].n : 1}">
${ls.map((l) => `                        <li><a href="#/${esc(l.slug)}" data-lesson="${esc(l.slug)}"><span class="xl-num">${l.n}</span><span class="xl-lesson-text"><strong>${esc(l.title)}</strong><small>${esc(l.summary)}</small></span><span class="xl-min">${l.minutes} min</span></a></li>`).join('\n')}
                    </ol>
                </article>`; }).join('\n')}
            </div>
        </section>`;
        paintProgress();
        if (/^#module-\d+$/.test(location.hash)) { const m = $(location.hash); if (m) m.scrollIntoView(); }
        else if (welcome) window.scrollTo(0, 0);
    }

    // The contents list; canOpen(l) false shows a lesson locked (the sales page's free lessons)
    function toc(current, src, canOpen) {
        src = src || outline;
        canOpen = canOpen || (() => true);
        return `<details class="xl-toc" open>
            <summary>Course contents <span class="xl-toc-count" data-xl-count></span></summary>
            <nav aria-label="${esc(NAME)} lessons">
${src.modules.map((mod) => { const ls = src.lessons.filter((l) => l.module === mod.n); return `                <p class="xl-toc-mod">Module ${mod.n} · ${esc(mod.title)}</p>
                <ol start="${ls[0] ? ls[0].n : 1}">
${ls.map((l) => canOpen(l) ? `                    <li><a href="#/${esc(l.slug)}" data-lesson="${esc(l.slug)}"${l === current ? ' aria-current="page"' : ''}><span class="xl-num">${l.n}</span><span>${esc(l.title)}</span></a></li>`
        : `                    <li><span class="sw-toc-locked" title="Unlocked when you buy the course"><span class="xl-num">${l.n}</span><span>${esc(l.title)}</span>${icon('lock')}</span></li>`).join('\n')}
                </ol>`; }).join('\n')}
            </nav>
        </details>`;
    }
    function settleToc() {
        const tocEl = $('.xl-toc', app);
        if (tocEl && matchMedia('(max-width: 1000px)').matches) tocEl.removeAttribute('open');
        const side = $('.xl-side', app), cur = tocEl && $('[aria-current]', tocEl);
        if (cur && side && side.scrollHeight > side.clientHeight) side.scrollTop = cur.offsetTop - side.clientHeight / 3;
        app.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => zoom(b.getAttribute('data-zoom'))));
    }

    async function lessonPage(l) {
        const mod = modOf(l), all = outline.lessons, prev = all[l.n - 2], next = all[l.n];
        shown = '';
        setHero({ theme: mod.theme, kicker: 'Lesson ' + l.n + ' of ' + all.length + ' · ' + (mod.title || ''), title: l.title, lede: l.summary, crumb: 'Module ' + l.module, pageTitle: l.title,
            byline: '<span>About ' + l.minutes + ' minutes</span>' + (l.needs ? ' · <span>' + esc(l.needs) + '</span>' : '') });
        let body = lessonCache.get(l.file);
        if (!body) {
            loading('Opening lesson ' + l.n + '…');
            try { body = await openFile(l.file); lessonCache.set(l.file, body); } catch (e) { failed('data'); return; }
            if (hashSlug() !== l.slug) return;   // they moved on meanwhile
        }
        app.innerHTML = `<section class="section article-wrap xl-wrap">
            <div class="container xl-layout">
                <aside class="xl-side">${toc(l)}</aside>
                <div class="xl-main">
                    <article class="article xl-article sw-article">
${body}
                    </article>
                    <div class="xl-finish">
                        <button type="button" class="btn btn-navy xl-done" data-done="${esc(l.slug)}" data-label="Mark lesson ${l.n} as complete" aria-pressed="false">${icon('check')} <span>Mark lesson ${l.n} as complete</span></button>
                        <a class="btn btn-outline" href="../exams/index.html">${icon('award')} Exam practice</a>
                    </div>
                    <nav class="pager xl-pager" aria-label="Lessons">
                        ${prev ? `<a class="pager-link prev" href="#/${esc(prev.slug)}"><small>Previous lesson</small><span>${prev.n}. ${esc(prev.title)}</span></a>` : '<span></span>'}
                        <a class="pager-link all" href="#/">All lessons</a>
                        ${next ? `<a class="pager-link next" href="#/${esc(next.slug)}"><small>Next lesson</small><span>${next.n}. ${esc(next.title)}</span></a>` : '<span></span>'}
                    </nav>
                </div>
            </div>
        </section>`;
        settleToc();
        $('[data-done]', app).addEventListener('click', () => {
            const d = done(), i = d.indexOf(l.slug);
            if (i === -1) d.push(l.slug); else d.splice(i, 1);
            saveDone(d);
            paintProgress();
        });
        paintProgress();
        window.scrollTo(0, 0);
    }

    /* ---------- A drawing, full screen ---------- */
    function zoom(id) {
        const fig = document.getElementById(id);
        if (!fig) return;
        const d = document.createElement('dialog');
        d.className = 'sw-zoom-dialog';
        d.innerHTML = `<div class="sw-zoom-bar"><span>${esc(($('.sw-mat', fig) || {}).textContent || '')}</span><button type="button" class="btn btn-navy" data-close>Close</button></div><div class="sw-zoom-sheet">${$('.sw-sheet', fig).innerHTML}</div>`;
        document.body.appendChild(d);
        const close = () => { d.close(); d.remove(); };
        $('[data-close]', d).addEventListener('click', close);
        d.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
        d.showModal();
    }

    /* ---------- Owner: manage access ---------- */
    async function accessPage() {
        shown = '';
        setHero({ kicker: 'Course owner', title: 'Manage access', lede: PAID
            ? 'Buyers are added here automatically when they pay. You can also give the course to someone with the email they log in with, or remove access: they lose it at their next login.'
            : 'Give a trainee access with the email they log in with. They get an email with the link. Remove access at any time: they lose it at their next login.', crumb: 'Manage access', pageTitle: 'Manage access' });
        app.innerHTML = `<section class="section sw-access"><div class="container narrow">
            <form class="sw-access-form" novalidate>
                <div class="field"><label for="sw-email">${PAID ? 'Email address' : 'Trainee\'s email address'}</label><input id="sw-email" name="email" type="email" autocomplete="off" required placeholder="name@example.com"></div>
                <label class="sw-check"><input type="checkbox" name="notify" checked> Email them the link</label>
                <p class="form-error" role="alert" hidden></p>
                <button type="submit" class="btn btn-sun">${icon('users')} Give access</button>
            </form>
            <div class="sw-access-list" aria-live="polite"><p class="sw-loading"><span class="sw-spinner" aria-hidden="true"></span>Loading the list…</p></div>
            <p class="sw-access-note">The same list is the <strong>Course access</strong> tab of your Google Sheet${PAID ? ' (course: ' + esc(COURSE) + ')' : ''}. You always have access as the owner.</p>
            <p><a class="sw-back" href="#/">${icon('arrow')} Back to the course</a></p>
        </div></section>`;
        const form = $('.sw-access-form', app), box = $('.form-error', form), listEl = $('.sw-access-list', app);
        const show = (r) => {
            if (!r || !r.ok) { listEl.innerHTML = `<p class="form-error">${r && r.error === 'login' ? 'Your session ended: log in again.' : 'Couldn\'t load the list. Try again.'}</p>`; return; }
            const rows = r.list || [];
            listEl.innerHTML = rows.length ? `<div class="xl-table-wrap"><table class="sw-access-table"><thead><tr><th scope="col">Email</th><th scope="col">Given</th><th scope="col">Last opened</th><th scope="col"><span class="visually-hidden">Action</span></th></tr></thead><tbody>
                ${rows.map((x) => `<tr class="${x.active ? '' : 'is-removed'}"><td>${esc(x.email)}${x.active ? '' : ' <small>(removed)</small>'}${x.note ? `<small class="sw-access-row-note">${esc(x.note)}</small>` : ''}</td><td>${esc(x.given || '')}</td><td>${esc(x.opened || 'Not yet')}</td>
                    <td>${x.active ? `<button type="button" class="link-btn" data-op="revoke" data-email="${esc(x.email)}">Remove</button>` : `<button type="button" class="link-btn" data-op="grant" data-email="${esc(x.email)}">Give again</button>`}</td></tr>`).join('')}
                </tbody></table></div><p class="sw-access-count">${rows.filter((x) => x.active).length} with access</p>` : `<p>Nobody else has access yet.${PAID ? ' Buyers appear here when they pay.' : ' Add a trainee\'s email above.'}</p>`;
            listEl.querySelectorAll('[data-op]').forEach((b) => b.addEventListener('click', async () => {
                if (b.dataset.op === 'revoke' && !confirm('Remove access for ' + b.dataset.email + '?')) return;
                b.disabled = true;
                box.hidden = true;
                show(await api({ action: 'course-admin', course: COURSE, t: session().t, op: b.dataset.op, email: b.dataset.email, notify: '0' }));
            }));
        };
        show(await api({ action: 'course-admin', course: COURSE, t: session().t, op: 'list' }));
        form.addEventListener('submit', async (e) => {
            e.preventDefault();
            box.hidden = true;
            const email = form.email.value.trim().toLowerCase();
            box.classList.remove('is-ok');
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { box.textContent = 'Type a full email address, like name@example.com.'; box.hidden = false; return; }
            const btn = $('button[type=submit]', form), notify = form.notify.checked;
            btn.disabled = true;
            const r = await api({ action: 'course-admin', course: COURSE, t: session().t, op: 'grant', email, notify: notify ? '1' : '0' });
            btn.disabled = false;
            if (r && r.ok) { form.reset(); box.textContent = email + ' now has access.' + (notify ? ' We emailed them the link.' : ''); box.hidden = false; box.classList.add('is-ok'); }
            else { box.textContent = r && r.error === 'invalid' ? 'That email address doesn\'t look right.' : r && r.error === 'login' ? 'Your session ended: log in again.' : 'Couldn\'t give access. Try again.'; box.hidden = false; }
            if (r && r.ok) show(r);
        });
    }

    /* =====================================================================
       Paid courses: the sales page, the free lessons and the buy box
       ===================================================================== */
    let check = '', info = null, infoAsked = false, pub = null, pubAsked = null, paying = false, cardNote = '';
    const price = () => (info && info.price > 0 ? info.price : LIST_PRICE);
    const PAYCFG = () => (window.SITE_CONFIG || {}).payments || {};

    // The sheet's price and payment methods (once). Before the sheet is updated it answers something
    // else (no matching id): then the box falls back to paying the till and telling Edison.
    function loadInfo() {
        if (infoAsked) return;
        infoAsked = true;
        api({ action: 'course-info', course: COURSE }).then((r) => {
            info = r && r.ok && r.id === COURSE ? r : null;
            infoAsked = 'done';
            paintPrice();
            if (shown === 'sales') paintBuy();
        });
    }
    function loadPub() {
        if (!pubAsked) pubAsked = fetch(DATA + 'public.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((p) => { pub = p; return p; });
        return pubAsked;
    }
    function paintPrice() { document.querySelectorAll('[data-sw-price]').forEach((el) => { el.textContent = kes(price()); }); }

    // state: '' (not logged in, or logged in without the course), 'checking', 'error:<why>'
    function sales(state) {
        mode = 'sales';
        check = state || '';
        if (shown === 'sales' && !hashSlug()) paintBuy(); else salesRoute();
        if (!check) loadInfo();
    }
    function salesRoute() {
        const slug = hashSlug();
        if (!slug) return salesHome();
        if (!pub) loading('Opening the lesson…');
        loadPub().then((p) => {
            if (mode !== 'sales' || hashSlug() !== slug) return;
            const l = p && p.previews && p.previews[slug] ? p.lessons.find((x) => x.slug === slug) : null;
            if (l) previewPage(l, p);
            else { history.replaceState(null, '', location.pathname + location.search + '#curriculum'); salesHome(); }   // a locked lesson: show where it is
        });
    }
    function salesHome() {
        const from = shown;
        if (shown !== 'sales') {
            setHero({ sales: true });
            app.innerHTML = SALES;
            shown = 'sales';
            paintBuy();
        }
        paintPrice();
        const h = location.hash, el = /^#[\w-]+$/.test(h) ? document.getElementById(h.slice(1)) : null;
        if (el) el.scrollIntoView({ block: 'start' });
        else if (from === 'preview') window.scrollTo(0, 0);
    }

    const spin = (text) => `<p class="sw-loading sw-buy-loading" role="status"><span class="sw-spinner" aria-hidden="true"></span>${esc(text)}</p>`;
    function paintBuy() {
        const box = $('[data-sw-buy]', app);
        if (!box || paying) return;   // while an M-Pesa prompt is waiting, its panel stays
        const s = session(), p = price();
        const note = cardNote ? `<p class="sw-buy-alert" role="alert">${esc(cardNote)}</p>` : '';
        if (!s) {
            box.innerHTML = note + `<a class="btn btn-sun btn-block" href="${loginUrl}" data-sw-login>Log in to buy ${icon('arrow')}</a>
                <p class="sw-buy-note">New here? Making an account takes a minute: you get a 6-digit code by email, no password. Already bought it? Log in with the same email to open it.</p>`;
            $('[data-sw-login]', box).addEventListener('click', () => { try { sessionStorage.setItem(BUYFLAG, '1'); } catch (e) { /* private mode */ } });
            return;
        }
        if (check === 'checking') { box.innerHTML = spin('Checking your account…'); return; }
        if (check.indexOf('error') === 0) {
            box.innerHTML = `<p class="sw-buy-alert" role="alert">${check === 'error:busy' ? 'Too many requests right now. Wait a minute and try again.' : 'We couldn\'t reach the server to check your account. Check your internet connection and try again.'}</p>
                <button type="button" class="btn btn-sun btn-block" data-sw-retry>Try again</button>`;
            $('[data-sw-retry]', box).addEventListener('click', () => start(true));
            return;
        }
        if (infoAsked !== 'done') { box.innerHTML = spin('Loading the ways to pay…'); return; }
        const who = `<p class="sw-buy-who">Logged in as <strong>${esc(s.email)}</strong>. <button type="button" class="link-btn" data-sw-switch>Not you?</button></p>`;
        const MP = window.NexusMpesa, PC = PAYCFG();
        const canMp = !!(info && info.sale && info.mpesa && MP && MP.enabled());
        const canCard = !!(info && info.sale && info.card && PC.card !== false);
        const fee = info && info.cardFee ? Math.ceil(p * info.cardFee / 100) : 0;
        const waText = 'Hello Edison, I would like the ' + TITLE + '. My account email: ' + s.email;
        if (canMp || canCard) {
            if (canMp) MP.style();
            let phone = '';
            try { phone = localStorage.getItem(PHONE) || ''; } catch (e) { /* private mode */ }
            box.innerHTML = note + who + `<div data-sw-opts>
                ${canMp ? `<form class="sw-mpesa" novalidate>
                    <div class="field"><label for="sw-phone">Your M-Pesa number</label><input id="sw-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="0712 345 678" value="${esc(phone)}" required></div>
                    <p class="form-error" role="alert" hidden></p>
                    <button type="submit" class="btn btn-mpesa btn-block">${MP.button(p)}</button>
                    <p class="sw-buy-note">You get a prompt on your phone: enter your M-Pesa PIN. The course opens here as soon as it is paid.</p>
                </form>` : ''}
                ${canCard ? `${canMp ? '<p class="pay-or"><span>or</span></p>' : ''}<div class="sw-card">
                    <button type="button" class="btn btn-navy btn-block" data-sw-card>Pay ${esc(kes(p + fee))} by card</button>
                    <p class="form-error" role="alert" hidden></p>
                    <p class="sw-buy-note"><span class="pay-cards" aria-hidden="true"><b>VISA</b><b>Mastercard</b></span> On Paystack's secure page, then straight back here.${fee ? ' A card fee of ' + esc(info.cardFee) + '% is included.' : ''}</p>
                </div>` : ''}
                ${WA ? `<p class="sw-buy-help"><a href="${waHref(waText + '. I have a question: ')}" target="_blank" rel="noopener">${icon('whatsapp')} Questions? Ask on WhatsApp</a></p>` : ''}
            </div><div data-sw-panel hidden></div>`;
            if (canMp) wireMpesa(box);
            if (canCard) wireCard(box);
        } else if (info && !info.sale) {
            box.innerHTML = note + who + `<p class="sw-buy-note"><strong>Sales open soon.</strong> Ask on WhatsApp to be told when you can buy it.</p>${waLink('Hello Edison, please tell me when the ' + TITLE + ' opens. My account email: ' + s.email, 'Tell me when it opens')}`;
        } else {
            // The sheet can't take payments here yet: pay the till, then send the M-Pesa message
            const till = PC.mpesaTill || '';
            box.innerHTML = note + who + `<ol class="sw-manual">
                    <li>${till ? `Pay <strong>${esc(kes(p))}</strong> to M-Pesa <strong>Buy Goods till ${esc(till)}</strong>${PC.mpesaName ? ' (' + esc(PC.mpesaName) + ')' : ''}.` : 'Ask on WhatsApp how to pay ' + esc(kes(p)) + '.'}</li>
                    <li>Send the M-Pesa message on WhatsApp, with your account email.</li>
                    <li>Edison opens the course for <strong>${esc(s.email)}</strong>. Then reload this page.</li>
                </ol>${WA ? `<a class="btn btn-sun btn-block" href="${waHref(waText + '. I paid ' + kes(p) + '. M-Pesa message: ')}" target="_blank" rel="noopener">${icon('whatsapp')} Send the M-Pesa message</a>` : ''}`;
        }
        const sw = $('[data-sw-switch]', box);
        if (sw) sw.addEventListener('click', switchAccount);
        // Back from logging in to buy: straight to the box
        let flag = null;
        try { flag = sessionStorage.getItem(BUYFLAG); sessionStorage.removeItem(BUYFLAG); } catch (e) { /* private mode */ }
        if (flag) {
            const b = $('#buy');
            if (b) b.scrollIntoView({ block: 'start' });
            const input = $('#sw-phone', box);
            if (input && !input.value) input.focus({ preventScroll: true });
        }
    }

    function wireMpesa(box) {
        const MP = window.NexusMpesa, form = $('.sw-mpesa', box), input = $('#sw-phone', form), err = $('.form-error', form);
        const opts = $('[data-sw-opts]', box), panel = $('[data-sw-panel]', box);
        form.addEventListener('submit', (e) => {
            e.preventDefault();
            err.hidden = true;
            const phone = MP.normalize(input.value), s = session();
            if (!s) { paintBuy(); return; }
            if (!phone) { err.textContent = 'Enter a Safaricom number, like 0712 345 678.'; err.hidden = false; input.focus(); return; }
            try { localStorage.setItem(PHONE, input.value.trim()); } catch (er) { /* private mode */ }
            paying = true;
            cardNote = '';
            opts.hidden = true;
            MP.pay({ api: API, params: { for: 'course', course: COURSE, t: s.t, phone }, amount: price(), panel,
                onPaid: (r) => {
                    paying = false;
                    if (r.status === 'paid') {
                        panel.innerHTML = spin('Paid. Thank you! Opening your course…');
                        justBought = true;
                        keepKey(null);
                        setTimeout(() => start(true), 600);
                    } else {
                        panel.innerHTML = `<p class="sw-buy-alert" role="status">Payment received, but the amount is different from the price. Edison will check it and open the course for <strong>${esc(s.email)}</strong>. Questions? Ask on WhatsApp.</p>`;
                    }
                },
                onStop: (msg) => {
                    paying = false;
                    panel.hidden = true;
                    panel.innerHTML = '';
                    opts.hidden = false;
                    if (/already has the course/i.test(msg || '')) { start(true); return; }
                    if (msg) { err.textContent = msg; err.hidden = false; }
                } });
        });
    }

    function wireCard(box) {
        const btn = $('[data-sw-card]', box), err = $('.sw-card .form-error', box), label = btn.innerHTML;
        btn.addEventListener('click', async () => {
            const s = session();
            if (!s) { paintBuy(); return; }
            err.hidden = true;
            btn.disabled = true;
            btn.textContent = 'Opening the secure card page…';
            const r = await api({ action: 'card-pay', course: COURSE, t: s.t, back: location.origin + location.pathname });
            if (r && r.ok && r.url) { location.href = r.url; return; }
            btn.disabled = false;
            btn.innerHTML = label;
            if (r && r.error === 'owned') { start(true); return; }
            if (r && r.error === 'login') { account().logout(); return; }
            err.textContent = (r && r.message) || (r && r.error === 'busy' ? 'Too many attempts. Please wait a few minutes and try again.'
                : r && r.error === 'network' ? 'Could not reach the server. Check your connection and try again.' : 'Card payment could not start. Please try again, or pay by M-Pesa.');
            err.hidden = false;
        });
    }

    // Back from Paystack (?card=NXC…): the sheet checks with Paystack; once paid, the course opens
    async function cardReturn(reference) {
        history.replaceState(null, '', location.pathname + location.hash);
        loading('Confirming your card payment…');
        let r = null;
        for (let n = 0; n < 15; n++) {
            r = await api({ action: 'card-status', reference });
            if (r && r.ok && r.status !== 'waiting') break;
            if (r && r.error === 'unknown') break;
            await new Promise((res) => setTimeout(res, n < 5 ? 2000 : 4000));
        }
        if (r && r.ok && r.status === 'paid') { justBought = true; keepKey(null); start(true); return; }
        cardNote = r && r.ok && r.status === 'failed' ? 'The card payment did not go through (' + (r.message || 'declined') + '). No money was taken: you can try again.'
            : r && r.ok && r.status === 'check' ? 'Your card payment was received, but the amount is different from the price. Edison will check it and open the course for you.'
            : 'Your card payment is still being confirmed. If you finished it, the course opens here within 15 minutes (reload this page) and the receipt comes by email.';
        if (!/^#/.test(location.hash) || !location.hash.slice(1)) history.replaceState(null, '', location.pathname + '#buy');
        start();
    }

    // A free lesson, read on the sales page
    function previewPage(l, p) {
        shown = 'preview';
        const mod = modOf(l, p), all = p.lessons, frees = all.filter((x) => p.previews[x.slug]);
        const i = frees.indexOf(l), prev = frees[i - 1], next = frees[i + 1], locked = all.length - frees.length;
        setHero({ theme: mod.theme, kicker: 'Free lesson · ' + l.n + ' of ' + all.length + ' · ' + (mod.title || ''), title: l.title, lede: l.summary, crumb: 'Lesson ' + l.n, pageTitle: l.title + ' (free lesson)',
            byline: '<span>About ' + l.minutes + ' minutes</span>' + (l.needs ? ' · <span>' + esc(l.needs) + '</span>' : '') });
        app.innerHTML = `<section class="section article-wrap xl-wrap">
            <div class="container xl-layout">
                <aside class="xl-side">${toc(l, p, (x) => !!p.previews[x.slug])}</aside>
                <div class="xl-main">
                    <p class="sw-preview-note">${icon('star')}<span>You are reading a free lesson of the ${esc(TITLE)}. <a href="#buy">Get the full course</a> to open all ${all.length} lessons.</span></p>
                    <article class="article xl-article sw-article">
${p.previews[l.slug]}
                    </article>
                    <div class="sw-unlock">
                        <div>
                            <h2>${next ? 'Enjoying it?' : 'Ready for the rest?'}</h2>
                            <p>${locked} more lessons are waiting${next ? ' after the free ones' : ''}: design tables, assembly configurations, drawings, BOMs and a capstone project, with practice models and exact answers.</p>
                        </div>
                        <div class="sw-unlock-actions">
                            <a class="btn btn-sun" href="#buy">Get the course · <span data-sw-price>${esc(kes(price()))}</span></a>
                            ${next ? `<a class="btn btn-outline-light" href="#/${esc(next.slug)}">Next free lesson ${icon('arrow')}</a>` : ''}
                        </div>
                    </div>
                    <nav class="pager xl-pager" aria-label="Lessons">
                        ${prev ? `<a class="pager-link prev" href="#/${esc(prev.slug)}"><small>Previous lesson</small><span>${prev.n}. ${esc(prev.title)}</span></a>` : '<span></span>'}
                        <a class="pager-link all" href="#/">Course page</a>
                        ${next ? `<a class="pager-link next" href="#/${esc(next.slug)}"><small>Next free lesson</small><span>${next.n}. ${esc(next.title)}</span></a>` : '<span></span>'}
                    </nav>
                </div>
            </div>
        </section>`;
        settleToc();
        window.scrollTo(0, 0);
    }

    window.addEventListener('hashchange', () => { if (mode === 'course' && outline) route(); else if (mode === 'sales') salesRoute(); });
    window.addEventListener('storage', (e) => { if (e.key === DONE && outline) paintProgress(); });
    document.addEventListener('DOMContentLoaded', () => {
        if (!account()) { failed('setup'); return; }
        if (!window.crypto || !crypto.subtle) { card('gear', 'Please update your browser', '<p>This course needs a recent browser (Chrome, Edge, Firefox or Safari).</p>', ''); return; }
        account().onChange(() => { keepKey(null); start(); });
        const back = (new URLSearchParams(location.search).get('card') || '').trim().toUpperCase();
        if (PAID && API && /^NXC[A-Z0-9]{10}$/.test(back)) cardReturn(back); else start();
    });
})();
