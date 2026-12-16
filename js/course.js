/* =========================================================================
   Free Excel course (excel/): Show formulas buttons, lesson progress.
   Progress is kept in this browser only (localStorage), no account needed.
   ========================================================================= */
(function () {
    'use strict';
    var KEY = 'xl-course-done';

    function load() {
        try { var v = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(v) ? v : []; } catch (e) { return []; }
    }
    function save(list) {
        try { localStorage.setItem(KEY, JSON.stringify(list)); } catch (e) { /* private mode: progress just isn't kept */ }
    }

    /* Show formulas / Show results, like Ctrl+` in Excel */
    document.querySelectorAll('.xl-toggle').forEach(function (btn) {
        btn.addEventListener('click', function () {
            var fig = btn.closest('.xl');
            var on = fig.classList.toggle('show-f');
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            btn.textContent = on ? 'Show results' : 'Show formulas';
        });
    });

    /* On small screens the course contents start folded away */
    var toc = document.querySelector('.xl-toc');
    if (toc && window.matchMedia && matchMedia('(max-width: 1000px)').matches) toc.removeAttribute('open');
    if (toc) {
        var cur = toc.querySelector('[aria-current]');
        var side = toc.closest('.xl-side');
        if (cur && side && side.scrollHeight > side.clientHeight) side.scrollTop = cur.offsetTop - side.clientHeight / 3;
    }

    function paint() {
        var done = load();
        var links = document.querySelectorAll('[data-lesson]');
        var order = [];
        links.forEach(function (a) {
            var slug = a.getAttribute('data-lesson');
            if (order.indexOf(slug) === -1) order.push(slug);
            a.classList.toggle('is-done', done.indexOf(slug) !== -1);
        });
        var count = order.filter(function (s) { return done.indexOf(s) !== -1; }).length;
        document.querySelectorAll('[data-xl-count]').forEach(function (el) { el.textContent = count ? count + ' / ' + order.length + ' done' : ''; });

        // Course home: progress bar and "continue" links
        var box = document.querySelector('[data-xl-progress]');
        if (box && order.length) {
            box.hidden = count === 0;
            var txt = box.querySelector('[data-xl-progress-text]');
            if (txt) txt.textContent = count === order.length ? 'All ' + order.length + ' lessons complete. Well done!' : count + ' of ' + order.length + ' lessons complete';
            var bar = box.querySelector('[data-xl-progress-bar]');
            if (bar) bar.style.width = Math.round(count / order.length * 100) + '%';
            var next = order.filter(function (s) { return done.indexOf(s) === -1; })[0];
            if (next && count) {
                var n = order.indexOf(next) + 1;
                document.querySelectorAll('[data-xl-continue]').forEach(function (a) {
                    a.setAttribute('href', next + '.html');
                    if (a.classList.contains('btn')) a.firstChild.nodeValue = 'Continue with lesson ' + n + ' ';
                });
            }
        }

        // Lesson page: the Mark as complete button
        document.querySelectorAll('[data-done]').forEach(function (btn) {
            var on = done.indexOf(btn.getAttribute('data-done')) !== -1;
            btn.setAttribute('aria-pressed', on ? 'true' : 'false');
            var label = btn.querySelector('span');
            if (label) label.textContent = on ? 'Completed. Tap to undo' : btn.getAttribute('data-label');
        });
    }

    document.querySelectorAll('[data-done]').forEach(function (btn) {
        var label = btn.querySelector('span');
        btn.setAttribute('data-label', label ? label.textContent : '');
        btn.addEventListener('click', function () {
            var slug = btn.getAttribute('data-done');
            var done = load();
            var i = done.indexOf(slug);
            if (i === -1) done.push(slug); else done.splice(i, 1);
            save(done);
            paint();
        });
    });

    paint();
    window.addEventListener('storage', function (e) { if (e.key === KEY) paint(); });
})();
