/* =========================================================================
   Members-only course (solidworks/): opens only for the site owner and the
   accounts given access.
   - The lessons are files in solidworks/data/, encrypted (AES-256-GCM). They
     are built from a private repository (see its README), never stored readable here.
   - After the person logs in (js/account.js), the Google Sheet script checks
     their token and, if they have access, sends the unlock key. The browser then
     decrypts the course outline and each lesson as it is opened.
   - The owner also sees "Manage access": give or remove access by email.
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
    const DONE = 'sw-course-done', KEYCACHE = 'sw-course-key';
    const WA = app.dataset.whatsapp || '';
    const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const icon = (n) => '<svg aria-hidden="true"><use href="#i-' + n + '"/></svg>';
    const $ = (sel, root) => (root || document).querySelector(sel);

    let key = null, outline = null, admin = false, me = '';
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
    function setHero(o) {
        if (hero.box) hero.box.className = hero.box.className.replace(/\btheme-\w+/, 'theme-' + (o.theme || 'blue'));
        if (hero.kicker) hero.kicker.textContent = o.kicker || firstKicker;
        if (hero.title) { if (o.title) hero.title.textContent = o.title; else hero.title.innerHTML = firstTitle; }
        if (hero.lede) hero.lede.textContent = o.lede || firstLede;
        if (hero.byline) { hero.byline.hidden = !o.byline; hero.byline.innerHTML = o.byline || ''; }
        if (hero.actions) { hero.actions.hidden = !o.actions; hero.actions.innerHTML = o.actions || ''; }
        if (hero.crumbs) hero.crumbs.innerHTML = '<a href="../index.html">Home</a><span aria-hidden="true">/</span><a href="../training/index.html">Training</a><span aria-hidden="true">/</span>' +
            (o.crumb ? '<a href="#/">SolidWorks course</a><span aria-hidden="true">/</span><span aria-current="page">' + esc(o.crumb) + '</span>' : '<span aria-current="page">SolidWorks course</span>');
        document.title = (o.pageTitle || 'SolidWorks course (members)') + ' | Nexus CAD Studio';
    }

    /* ---------- Messages: logged out, no access, set-up, errors ---------- */
    function card(iconName, title, body, actions) {
        setHero({});
        app.innerHTML = `<section class="section sw-gate"><div class="container narrow">
            <div class="sw-gate-card">
                <span class="sw-gate-icon">${icon(iconName)}</span>
                <h2>${title}</h2>
                ${body}
                <div class="sw-gate-actions">${actions || ''}</div>
            </div></div></section>`;
    }
    const waLink = (text) => WA ? `<a class="btn btn-outline" href="https://wa.me/${esc(WA)}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">${icon('whatsapp')} Ask on WhatsApp</a>` : '';
    function loggedOut(expired) {
        card('lock', 'This course is for trainees',
            `<p>${expired ? 'Your session ended. ' : ''}The SolidWorks course opens for Nexus CAD Studio trainees. Log in with the email address you enrolled with: you will get a 6-digit code by email, no password.</p>`,
            `<a class="btn btn-sun" href="../account/index.html?next=solidworks/index.html">Log in ${icon('arrow')}</a>
             <a class="btn btn-outline" href="../training/solidworks.html">About the SolidWorks class</a>`);
    }
    function noAccess(email) {
        card('lock', 'No access yet on this account',
            `<p>You are logged in as <strong>${esc(email)}</strong>, which doesn't have access to the SolidWorks course yet.</p>
             <p>Enrolled in the class? Ask Edison to add this email, or log in with the email you enrolled with.</p>`,
            `${waLink('Hello Edison, please give my account access to the SolidWorks course: ' + email)}
             <button type="button" class="btn btn-outline" data-sw-logout>Log in with another email</button>
             <a class="btn btn-outline" href="../training/solidworks.html">About the SolidWorks class</a>`);
        const b = $('[data-sw-logout]', app);
        if (b) b.addEventListener('click', () => { account().logout(); location.href = '../account/index.html?next=solidworks/index.html'; });
    }
    function notReady(isAdmin) {
        card('gear', isAdmin ? 'One step left: set the unlock key' : 'The course is being set up',
            isAdmin ? `<p>The Google Sheet doesn't have the course's unlock key yet. In the sheet, choose the menu <strong>Website → Courses: set an unlock key</strong> and paste the key from <code>course.key</code> in the course repository. Then reload this page.</p>`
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
        app.innerHTML = `<section class="section sw-gate"><div class="container narrow"><p class="sw-loading" role="status"><span class="sw-spinner" aria-hidden="true"></span>${esc(text || 'Opening the course…')}</p></div></section>`;
    }

    /* ---------- Start: log-in check, key, outline ---------- */
    let starting = 0;
    async function start(force) {
        const run = ++starting;
        const s = session();
        key = null; outline = null; admin = false;
        if (!s) { keepKey(null); loggedOut(false); return; }
        me = s.email;
        let c = force ? null : cachedKey(s.email);
        if (!c) {
            loading();
            const r = await api({ action: 'course', course: COURSE, t: s.t });
            if (run !== starting) return;
            if (!r || !r.ok) {
                keepKey(null);
                if (r && r.error === 'login') { account().logout(); loggedOut(true); } else if (r && r.error === 'access') noAccess(r.email || s.email);
                else if (r && r.error === 'setup') notReady(r.admin); else failed(r && r.error);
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
        const slug = decodeURIComponent((location.hash.match(/^#\/([\w-]*)/) || [])[1] || '');
        if (slug === 'access' && admin) return accessPage();
        const l = outline.lessons.find((x) => x.slug === slug);
        if (l) return lessonPage(l);
        return homePage();
    }
    const modOf = (l) => outline.modules.find((m) => m.n === l.module) || {};

    function homePage() {
        const all = outline.lessons, first = all[0];
        setHero({ kicker: 'Members only · ' + all.length + ' lessons', lede: outline.lede, actions:
            `<a class="btn btn-sun" href="#/${esc(first.slug)}" data-xl-continue>Start lesson 1 ${icon('arrow')}</a>${admin ? `<a class="btn btn-outline-light" href="#/access">${icon('users')} Manage access</a>` : ''}`,
            byline: `<span>${all.length} lessons</span> · <span>${outline.modules.length} modules</span> · <span>about ${outline.hours} hours</span>` });
        app.innerHTML = `<section class="section xl-modules sw-home">
            <div class="container">
                ${admin ? `<div class="sw-owner-note"><span>${icon('users')}</span><p>You are the course owner. <a href="#/access">Manage access</a>: give trainees access by email, or remove it.</p></div>` : ''}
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
    }

    function toc(current) {
        return `<details class="xl-toc" open>
            <summary>Course contents <span class="xl-toc-count" data-xl-count></span></summary>
            <nav aria-label="SolidWorks course lessons">
${outline.modules.map((mod) => { const ls = outline.lessons.filter((l) => l.module === mod.n); return `                <p class="xl-toc-mod">Module ${mod.n} · ${esc(mod.title)}</p>
                <ol start="${ls[0] ? ls[0].n : 1}">
${ls.map((l) => `                    <li><a href="#/${esc(l.slug)}" data-lesson="${esc(l.slug)}"${l === current ? ' aria-current="page"' : ''}><span class="xl-num">${l.n}</span><span>${esc(l.title)}</span></a></li>`).join('\n')}
                </ol>`; }).join('\n')}
            </nav>
        </details>`;
    }

    async function lessonPage(l) {
        const mod = modOf(l), all = outline.lessons, prev = all[l.n - 2], next = all[l.n];
        setHero({ theme: mod.theme, kicker: 'Lesson ' + l.n + ' of ' + all.length + ' · ' + (mod.title || ''), title: l.title, lede: l.summary, crumb: 'Module ' + l.module, pageTitle: l.title,
            byline: '<span>About ' + l.minutes + ' minutes</span>' + (l.needs ? ' · <span>' + esc(l.needs) + '</span>' : '') });
        let body = lessonCache.get(l.file);
        if (!body) {
            loading('Opening lesson ' + l.n + '…');
            try { body = await openFile(l.file); lessonCache.set(l.file, body); } catch (e) { failed('data'); return; }
            if (decodeURIComponent((location.hash.match(/^#\/([\w-]*)/) || [])[1] || '') !== l.slug) return;   // they moved on meanwhile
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
        const tocEl = $('.xl-toc', app);
        if (tocEl && matchMedia('(max-width: 1000px)').matches) tocEl.removeAttribute('open');
        const side = $('.xl-side', app), cur = $('[aria-current]', tocEl);
        if (cur && side && side.scrollHeight > side.clientHeight) side.scrollTop = cur.offsetTop - side.clientHeight / 3;
        $('[data-done]', app).addEventListener('click', (e) => {
            const d = done(), i = d.indexOf(l.slug);
            if (i === -1) d.push(l.slug); else d.splice(i, 1);
            saveDone(d);
            paintProgress();
        });
        app.querySelectorAll('[data-zoom]').forEach((b) => b.addEventListener('click', () => zoom(b.getAttribute('data-zoom'))));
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
        setHero({ kicker: 'Course owner', title: 'Manage access', lede: 'Give a trainee access with the email they log in with. They get an email with the link. Remove access at any time: they lose it at their next login.', crumb: 'Manage access', pageTitle: 'Manage access' });
        app.innerHTML = `<section class="section sw-access"><div class="container narrow">
            <form class="sw-access-form" novalidate>
                <div class="field"><label for="sw-email">Trainee's email address</label><input id="sw-email" name="email" type="email" autocomplete="off" required placeholder="name@example.com"></div>
                <label class="sw-check"><input type="checkbox" name="notify" checked> Email them the link</label>
                <p class="form-error" role="alert" hidden></p>
                <button type="submit" class="btn btn-sun">${icon('users')} Give access</button>
            </form>
            <div class="sw-access-list" aria-live="polite"><p class="sw-loading"><span class="sw-spinner" aria-hidden="true"></span>Loading the list…</p></div>
            <p class="sw-access-note">The same list is the <strong>Course access</strong> tab of your Google Sheet. You always have access as the owner.</p>
            <p><a class="sw-back" href="#/">${icon('arrow')} Back to the course</a></p>
        </div></section>`;
        const form = $('.sw-access-form', app), box = $('.form-error', form), listEl = $('.sw-access-list', app);
        const show = (r) => {
            if (!r || !r.ok) { listEl.innerHTML = `<p class="form-error">${r && r.error === 'login' ? 'Your session ended: log in again.' : 'Couldn\'t load the list. Try again.'}</p>`; return; }
            const rows = r.list || [];
            listEl.innerHTML = rows.length ? `<div class="xl-table-wrap"><table class="sw-access-table"><thead><tr><th scope="col">Email</th><th scope="col">Given</th><th scope="col">Last opened</th><th scope="col"><span class="visually-hidden">Action</span></th></tr></thead><tbody>
                ${rows.map((x) => `<tr class="${x.active ? '' : 'is-removed'}"><td>${esc(x.email)}${x.active ? '' : ' <small>(removed)</small>'}</td><td>${esc(x.given || '')}</td><td>${esc(x.opened || 'Not yet')}</td>
                    <td>${x.active ? `<button type="button" class="link-btn" data-op="revoke" data-email="${esc(x.email)}">Remove</button>` : `<button type="button" class="link-btn" data-op="grant" data-email="${esc(x.email)}">Give again</button>`}</td></tr>`).join('')}
                </tbody></table></div><p class="sw-access-count">${rows.filter((x) => x.active).length} with access</p>` : '<p>Nobody else has access yet. Add a trainee\'s email above.</p>';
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

    window.addEventListener('hashchange', () => { if (outline) route(); });
    window.addEventListener('storage', (e) => { if (e.key === DONE && outline) paintProgress(); });
    document.addEventListener('DOMContentLoaded', () => {
        if (!account()) { failed('setup'); return; }
        if (!window.crypto || !crypto.subtle) { card('gear', 'Please update your browser', '<p>This course needs a recent browser (Chrome, Edge, Firefox or Safari).</p>', ''); return; }
        account().onChange(() => { keepKey(null); start(); });
        start();
    });
})();
