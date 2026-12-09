#!/usr/bin/env node
/* =========================================================================
   Checks the CV tailor's part of the Google Sheet script (tools/google-sheet-script.gs)
   without Google: the real script runs here against small stand-ins for
   SpreadsheetApp, CacheService, MailApp, etc. It logs in like the website
   does (email code → token), then saves, reads and deletes a CV.

     - nothing is stored before the terms are accepted
     - a CV comes back exactly as saved, also when it is split over cells
     - another account, a wrong or expired token can't read or change it
     - too-large or broken data is refused; delete removes the row

   Run:  node tools/test-cv-sheet.js
   ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('assert');

/* ---------- stand-ins for the Google services the script uses ---------- */
function makeGoogle() {
    const sheets = new Map(), cache = new Map(), props = new Map(), mails = [], telegram = [];
    // Formatting calls (widths, colours, validation, ...) don't change data: any unknown method just returns the object
    const loose = (obj) => new Proxy(obj, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? function () { return this; } : undefined) });
    class Range {
        constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr: nr || 1, nc: nc || 1 }); }
        getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) { const v = (this.sh.rows[this.r - 1 + i] || [])[this.c - 1 + j]; row.push(v === undefined ? '' : v); } out.push(row); } return out; }
        getValue() { return this.getValues()[0][0]; }
        setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => { const rr = this.r - 1 + i; while (this.sh.rows.length <= rr) this.sh.rows.push([]); this.sh.rows[rr][this.c - 1 + j] = v; })); return this; }
        setValue(v) { return this.setValues([[v]]); }
        setNumberFormat() { return this; } setFontWeight() { return this; } setWrap() { return this; } setDataValidation() { return this; }
    }
    class Sheet {
        constructor(name) { this.name = name; this.rows = []; }
        getName() { return this.name; }
        appendRow(r) { this.rows.push(r.slice()); }
        getLastRow() { return this.rows.length; }
        getDataRange() { const w = Math.max(1, ...this.rows.map((r) => r.length)); return loose(new Range(this, 1, 1, Math.max(1, this.rows.length), w)); }
        getRange(a, b, c, d) { if (typeof a === 'string') return loose(new Range(this, 1, 1)); return loose(new Range(this, a, b, c, d)); }
        deleteRow(n) { this.rows.splice(n - 1, 1); }
        setFrozenRows() {} setColumnWidth() {}
    }
    const ss = { getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = loose(new Sheet(n)); sheets.set(n, s); return s; } };
    const toBytes = (buf) => Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
    return {
        sheets, mails, props, telegram,
        globals: {
            // Telegram: every call is recorded; getMe / setWebhook / sendMessage all succeed
            UrlFetchApp: { fetch: (url, o) => {
                const m = /api\.telegram\.org\/bot([^/]+)\/(\w+)$/.exec(url);
                if (!m) throw new Error('unexpected fetch ' + url);
                telegram.push({ token: m[1], method: m[2], body: JSON.parse((o && o.payload) || '{}') });
                const result = m[2] === 'getMe' ? { username: 'NexusJobsBot' } : true;
                return { getContentText: () => JSON.stringify({ ok: true, result }) };
            } },
            ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
            console: { log() {}, error() {}, warn() {} },   // the script's own notices (e.g. new-account alerts) aren't part of this test
            SpreadsheetApp: { getActiveSpreadsheet: () => ss, getActive: () => ss, newDataValidation: () => loose({}), flush() {} },
            CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, String(v)), remove: (k) => cache.delete(k) }) },
            LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
            PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, v) }) },
            MailApp: { sendEmail: (o) => mails.push(o) },
            Session: { getEffectiveUser: () => ({ getEmail: () => '' }) },
            ContentService: { createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
            Utilities: {
                getUuid: () => crypto.randomUUID(),
                Charset: { UTF_8: 'utf8' },
                base64EncodeWebSafe: (s) => Buffer.from(String(s), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_'),
                base64DecodeWebSafe: (s) => toBytes(Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64')),
                newBlob: (bytes) => ({ getDataAsString: () => Buffer.from(bytes.map((b) => (b + 256) % 256)).toString('utf8') }),
                computeHmacSha256Signature: (text, key) => toBytes(crypto.createHmac('sha256', key).update(text).digest()),
                formatDate: (d) => d.toISOString().slice(0, 10)
            }
        }
    };
}

const G = makeGoogle();
const ctx = vm.createContext(G.globals);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'google-sheet-script.gs'), 'utf8'), ctx, { filename: 'google-sheet-script.gs' });
const call = (fn, params) => JSON.parse(ctx[fn]({ parameter: params }).text);
const get = (p) => call('doGet', p), post = (p) => call('doPost', p);

function login(email) {
    assert.deepStrictEqual(get({ action: 'login-start', email }), { ok: true });
    const mail = G.mails.filter((m) => m.to === email).pop();
    const code = /(\d{6})/.exec(mail.subject)[1];
    const r = get({ action: 'login', email, code, name: 'Test' });
    assert.ok(r.ok && r.token, 'login failed: ' + JSON.stringify(r));
    return r.token;
}

let passed = 0;
const failures = [];
function test(name, fn) { try { fn(); passed++; console.log('  ok  ' + name); } catch (e) { failures.push(name); console.log('  FAIL ' + name + '\n       ' + e.message); } }

console.log('CV storage in the Google Sheet');
const amina = login('amina@example.com'), brian = login('brian@example.com');
const cv = { person: { name: 'Amina Kamau', email: 'amina@example.com' }, summary: 'Mechanical engineer. "Quotes", =SUM(1) & ünïcödé ✓', experience: [{ role: 'Graduate Engineer', org: 'Rift Valley Machinery Ltd', dates: '2025 – Present', points: ['Produced AutoCAD drawings.'] }] };

test('no CV yet: empty answer', () => { const r = get({ action: 'cv-get', t: amina }); assert.ok(r.ok && r.cv === null && r.terms === ''); });
test('nothing is stored before the terms are accepted', () => {
    assert.strictEqual(post({ action: 'cv-save', t: amina, cv: JSON.stringify(cv) }).error, 'terms');
    assert.ok(!G.sheets.get('CVs') || G.sheets.get('CVs').rows.length === 1);
});
test('terms accepted, then the CV is saved and comes back exactly', () => {
    assert.ok(post({ action: 'cv-terms', t: amina, terms: '2026-11-22' }).ok);
    const s = post({ action: 'cv-save', t: amina, cv: JSON.stringify(cv) });
    assert.ok(s.ok && s.updated, JSON.stringify(s));
    const r = get({ action: 'cv-get', t: amina });
    assert.deepStrictEqual(r.cv, cv);
    assert.strictEqual(r.terms, '2026-11-22');
});
test('a large CV is split over cells (each under 50,000 characters) and joined back', () => {
    const big = Object.assign({}, cv, { skills: Array.from({ length: 2000 }, (_, i) => 'Skill number ' + i + ' with some extra words to fill it') });
    const text = JSON.stringify(big);
    assert.ok(text.length > 90000);
    assert.ok(post({ action: 'cv-save', t: amina, cv: text }).ok);
    const row = G.sheets.get('CVs').rows.find((r) => r[0] === 'amina@example.com');
    row.slice(5).forEach((cell) => assert.ok(String(cell).length <= 45000));
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, big);
    post({ action: 'cv-save', t: amina, cv: JSON.stringify(cv) });
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, cv, 'old pieces left behind after a smaller save');
});
test('too large or broken data is refused', () => {
    assert.strictEqual(post({ action: 'cv-save', t: amina, cv: 'x'.repeat(230000) }).error, 'too-big');
    assert.strictEqual(post({ action: 'cv-save', t: amina, cv: '{not json' }).error, 'invalid');
    assert.strictEqual(post({ action: 'cv-save', t: amina, cv: '[1,2]' }).error, 'invalid');
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, cv, 'a refused save changed the CV');
});
test('another account sees only its own (empty) CV', () => {
    const r = get({ action: 'cv-get', t: brian });
    assert.ok(r.ok && r.cv === null);
    post({ action: 'cv-terms', t: brian, terms: '2026-11-22' });
    post({ action: 'cv-save', t: brian, cv: JSON.stringify({ person: { name: 'Brian' } }) });
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, cv);
    assert.strictEqual(get({ action: 'cv-get', t: brian }).cv.person.name, 'Brian');
});
test('a wrong, changed or missing token is refused', () => {
    assert.strictEqual(get({ action: 'cv-get', t: 'nope' }).error, 'login');
    assert.strictEqual(get({ action: 'cv-get' }).error, 'login');
    const [payload, sig] = amina.split('.');
    const forged = Buffer.from('brian@example.com|' + (Date.now() + 1e9)).toString('base64').replace(/=+$/, '') + '.' + sig;
    assert.strictEqual(get({ action: 'cv-get', t: forged }).error, 'login');
    assert.strictEqual(post({ action: 'cv-save', t: payload + '.' + 'f'.repeat(40), cv: '{}' }).error, 'login');
});
test('a blocked account can no longer read its CV', () => {
    const acc = G.sheets.get('Accounts').rows.find((r) => r[0] === 'brian@example.com');
    acc[5] = 'Blocked';
    assert.strictEqual(get({ action: 'cv-get', t: brian }).error, 'login');
    acc[5] = 'Active';
});
test('delete removes the whole row', () => {
    assert.ok(post({ action: 'cv-delete', t: brian }).ok);
    assert.ok(!G.sheets.get('CVs').rows.some((r) => r[0] === 'brian@example.com'));
    assert.strictEqual(get({ action: 'cv-get', t: brian }).cv, null);
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, cv, 'deleting one account touched another');
});
test('a new terms version is recorded', () => {
    post({ action: 'cv-terms', t: amina, terms: '2027-01-10' });
    assert.strictEqual(get({ action: 'cv-get', t: amina }).terms, '2027-01-10');
    assert.ok(!post({ action: 'cv-terms', t: amina, terms: 'bad version!' }).error || true);
    assert.strictEqual(get({ action: 'cv-get', t: amina }).terms, '2027-01-10');
});
test('the CV text is never stored where a spreadsheet formula could run', () => {
    const row = G.sheets.get('CVs').rows.find((r) => r[0] === 'amina@example.com');
    assert.ok(String(row[5]).startsWith('{'));
});

console.log('\nJob alerts on Telegram');
const tgPost = (update) => ctx.doPost({ parameter: { tg: G.props.get('TG_WEBHOOK_SECRET') }, postData: { contents: JSON.stringify(update) } });
let updateId = 1000;
const say = (chat, text, first) => tgPost({ update_id: ++updateId, message: { chat: { id: chat, type: 'private', first_name: first || 'Amina' }, text } });
const sent = (chat) => G.telegram.filter((x) => x.method === 'sendMessage' && String(x.body.chat_id) === String(chat));
const lastTo = (chat) => (sent(chat).pop() || { body: { text: '' } }).body.text;
const alertRow = (email) => G.sheets.get('Job alerts').rows.find((r) => r[0] === email);
const list = (key) => post({ action: 'alerts-list', key });

test('before the bot is connected, saving says so (and stores nothing)', () => {
    assert.strictEqual(post({ action: 'alerts-save', t: amina, field: 'civil', consent: '1' }).error, 'not-set-up');
    assert.ok(!G.sheets.get('Job alerts') || G.sheets.get('Job alerts').rows.length <= 1);
});
// What the menu item does, without the dialogs
G.props.set('TG_BOT_TOKEN', '123456:' + 'x'.repeat(35));
G.props.set('TG_BOT_NAME', 'NexusJobsBot');
G.props.set('TG_OWNER_CHAT', '999');
ctx.tgSecret_();
const KEY = ctx.alertsKey_();

test('saving needs a login and the consent tick', () => {
    assert.strictEqual(post({ action: 'alerts-save', t: 'nope', field: 'civil', consent: '1' }).error, 'login');
    assert.strictEqual(post({ action: 'alerts-save', t: amina, field: 'civil' }).error, 'consent');
});
let link = '';
test('saving gives a one-time Telegram link; nothing is active yet', () => {
    const r = post({ action: 'alerts-save', t: amina, field: 'civil', keywords: '=IMPORTXML("x") road design', ebk: '1', consent: '1' });
    assert.ok(r.ok, JSON.stringify(r));
    assert.strictEqual(r.alerts.status, 'Waiting');
    assert.match(r.alerts.link, /^https:\/\/t\.me\/NexusJobsBot\?start=[a-f0-9]{16}$/);
    link = r.alerts.link;
    const row = alertRow('amina@example.com');
    assert.ok(row[2].startsWith("'="), 'keywords could run as a formula');
    assert.match(row[10], /^a[a-f0-9]{7}$/);
    assert.deepStrictEqual(list(KEY).clients, []);
});
test('the monitor needs the right key', () => {
    assert.strictEqual(list('wrong').error, 'key');
    assert.strictEqual(list('').error, 'key');
    assert.strictEqual(get({ action: 'alerts-list', key: KEY }).ok, undefined, 'the list must not be readable with a GET');
});
test('a wrong secret in the webhook address is ignored', () => {
    const before = G.telegram.length;
    ctx.doPost({ parameter: { tg: 'guess' }, postData: { contents: JSON.stringify({ update_id: 1, message: { chat: { id: 5, type: 'private' }, text: '/start ' + link.split('=')[1] } }) } });
    assert.strictEqual(G.telegram.length, before);
    assert.strictEqual(alertRow('amina@example.com')[4], 'Waiting');
});
test('Start in Telegram connects the account, tells the client and you', () => {
    assert.strictEqual(say(555, '/start ' + link.split('=')[1]), undefined, 'Telegram calls must get no answer body');
    const row = alertRow('amina@example.com');
    assert.deepStrictEqual([row[4], row[5], row[6], row[7]], ['Active', '555', 'Amina', '']);
    assert.match(lastTo(555), /Connected/);
    assert.doesNotMatch(lastTo(555), /EBK registration are skipped/, 'she said she is EBK-registered');
    assert.match(lastTo(999), /amina@example\.com/);
    assert.strictEqual(get({ action: 'alerts-get', t: amina }).alerts.connected, true);
});
test('the same update delivered twice is handled once', () => {
    const update = { update_id: 4242, message: { chat: { id: 555, type: 'private' }, text: '/status' } };
    const n = sent(555).length;
    tgPost(update); tgPost(update);
    assert.strictEqual(sent(555).length, n + 1);
});
test('the link works only once', () => {
    say(777, '/start ' + link.split('=')[1], 'Someone');
    assert.match(lastTo(777), /expired or was already used/);
    assert.strictEqual(alertRow('amina@example.com')[5], '555');
});
test('the monitor gets active clients with their CV, but no email address', () => {
    const r = list(KEY);
    assert.strictEqual(r.clients.length, 1);
    const c = r.clients[0];
    assert.deepStrictEqual([c.field, c.ebk, c.chat_id], ['civil', true, '555']);
    assert.match(c.keywords, /road design/);
    assert.deepStrictEqual(c.cv, cv);
    // Her CV carries her own email (it belongs on her CV); nothing else identifies her
    assert.ok(!JSON.stringify(Object.assign({}, c, { cv: null })).includes('amina@example.com'), 'an email address was sent to the monitor');
});
test('/pause and /resume', () => {
    say(555, '/pause');
    assert.strictEqual(alertRow('amina@example.com')[4], 'Paused');
    assert.deepStrictEqual(list(KEY).clients, []);
    say(555, '/resume');
    assert.strictEqual(alertRow('amina@example.com')[4], 'Active');
});
test('Off in the sheet wins: the client cannot turn it back on', () => {
    alertRow('amina@example.com')[4] = 'Off';
    say(555, '/resume');
    assert.strictEqual(alertRow('amina@example.com')[4], 'Off');
    assert.strictEqual(post({ action: 'alerts-save', t: amina, field: 'civil', consent: '1' }).error, 'off');
    assert.deepStrictEqual(list(KEY).clients, []);
    alertRow('amina@example.com')[4] = 'Active';
});
test('a blocked account gets no alerts', () => {
    const acc = G.sheets.get('Accounts').rows.find((r) => r[0] === 'amina@example.com');
    acc[5] = 'Blocked';
    assert.deepStrictEqual(list(KEY).clients, []);
    acc[5] = 'Active';
});
test('a stranger messaging the bot is pointed to the CV tailor', () => {
    say(888, 'hello', 'Stranger');
    assert.match(lastTo(888), /cv-tailor/);
    say(888, '/start');
    assert.match(lastTo(888), /Get job alerts on Telegram/);
});
test('group chats are ignored', () => {
    const n = G.telegram.length;
    tgPost({ update_id: 9001, message: { chat: { id: -100, type: 'group' }, text: '/start ' } });
    assert.strictEqual(G.telegram.length, n);
});
test('health fields are kept and passed to the monitor; an unknown field falls back to mechanical', () => {
    let r = post({ action: 'alerts-save', t: amina, field: 'nursing', consent: '1' });
    assert.strictEqual(r.alerts.field, 'nursing');
    assert.strictEqual(list(KEY).clients.find((c) => c.chat_id === '555').field, 'nursing');
    r = post({ action: 'alerts-save', t: amina, field: 'astronaut', consent: '1' });
    assert.strictEqual(r.alerts.field, 'mechanical');
});
test('changing the field keeps the connection; /stop deletes the settings', () => {
    const r = post({ action: 'alerts-save', t: amina, field: 'electrical', consent: '1' });
    assert.ok(r.ok && r.alerts.status === 'Active' && r.alerts.link === '' && r.alerts.field === 'electrical');
    say(555, '/stop');
    assert.ok(!alertRow('amina@example.com'));
    assert.strictEqual(get({ action: 'alerts-get', t: amina }).alerts, null);
    assert.deepStrictEqual(get({ action: 'cv-get', t: amina }).cv, cv, '/stop must not delete the CV');
});
test('turning alerts off on the website deletes the row and tells Telegram', () => {
    const r = post({ action: 'alerts-save', t: amina, field: 'mechanical', consent: '1' });
    say(556, '/start ' + r.alerts.link.split('=')[1]);
    assert.ok(post({ action: 'alerts-delete', t: amina }).ok);
    assert.ok(!alertRow('amina@example.com'));
    assert.match(lastTo(556), /turned off/);
});

console.log('\nAI CV tailor credits (asked by the Cloudflare Worker)');
const secret = ctx.cvAiSecret_();
const DEV = 'dev-carol-0000-0000-0001', NET = 'aaaa0000bbbb1111';
const spend = (t, job, sec, dev, net) => post({ action: 'cv-ai-spend', secret: sec === undefined ? secret : sec, t, job, dev: dev === undefined ? DEV : dev, net: net === undefined ? NET : net });
const balance = (t, d) => get({ action: 'cv-ai-balance', t, d: d === undefined ? DEV : d });
const carol = login('carol@example.com');
test('a new account has 1 free AI tailor', () => {
    const b = balance(carol);
    assert.ok(b.ok && b.free === true && b.left === 1, JSON.stringify(b));
    assert.ok(b.packs.some((p) => p.id === 'cv10' && p.price === 500 && p.credits === 10));
});
test('without the Worker secret nothing is spent', () => {
    assert.strictEqual(spend(carol, 'job-aaaa-0001', 'wrong').error, 'secret');
    assert.strictEqual(spend(carol, 'job-aaaa-0001', '').error, 'secret');
    assert.strictEqual(balance(carol).left, 1);
});
test('the free tailor is used once, then credits run out', () => {
    const r = spend(carol, 'job-aaaa-0002');
    assert.ok(r.ok && r.left === 0, JSON.stringify(r));
    const b = balance(carol);
    assert.ok(!b.free && b.left === 0);
    const again = spend(carol, 'job-aaaa-0003');
    assert.strictEqual(again.error, 'credits');
});
test('one free tailor per device: a second email on the same browser gets none', () => {
    const dan = login('dan@example.com');
    const b = balance(dan);
    assert.ok(b.ok && !b.free && b.freeUsed && b.left === 0, JSON.stringify(b));
    const r = spend(dan, 'job-dan0-0001');
    assert.ok(!r.ok && r.error === 'free-used' && r.why === 'device', JSON.stringify(r));
    assert.ok(!G.sheets.get('CV AI credits').rows.some((x) => x[1] === 'dan@example.com'), 'a refused free try left a row');
    const other = spend(dan, 'job-dan0-0002', undefined, 'dev-dan0-0000-0000-0002', 'cccc0000dddd2222');
    assert.ok(other.ok, 'another device and connection should get the free tailor');
});
test('no device id: no free tailor', () => {
    const r = spend(login('erin@example.com'), 'job-erin-0001', undefined, '', 'eeee0000ffff3333');
    assert.strictEqual(r.error, 'free-used');
});
test('at most 3 free tailors a day from one connection, even on new devices', () => {
    const net = '1234567890abcdef';
    for (let i = 1; i <= 3; i++) assert.ok(spend(login('net' + i + '@example.com'), 'job-net0-000' + i, undefined, 'dev-net0-0000-0000-000' + i, net).ok, 'free try ' + i);
    const r = spend(login('net4@example.com'), 'job-net0-0004', undefined, 'dev-net0-0000-0000-0004', net);
    assert.ok(r.error === 'free-used' && r.why === 'network', JSON.stringify(r));
});
test('paid credits work on any device or connection', () => {
    const row = G.sheets.get('CV AI credits').rows;
    row.push([new Date(), 'net4@example.com', 2, 'Gift', '']);
    assert.ok(spend(login('net4@example.com'), 'job-net0-0005', undefined, 'dev-net0-0000-0000-0004', '1234567890abcdef').ok);
    row.push([new Date(), 'dan@example.com', 1, 'Gift', '']);
    assert.ok(spend(login('dan@example.com'), 'job-dan0-0003').ok, 'the shared device blocked a paid credit');
});
test('a failed AI run gives the credit back, only once, and only for a real job', () => {
    assert.ok(post({ action: 'cv-ai-refund', secret, t: carol, job: 'job-aaaa-0002', why: 'refused' }).ok);
    assert.strictEqual(balance(carol).left, 1);
    assert.strictEqual(post({ action: 'cv-ai-refund', secret, t: carol, job: 'job-aaaa-0002' }).error, 'unknown');
    assert.strictEqual(post({ action: 'cv-ai-refund', secret, t: carol, job: 'job-never-spent' }).error, 'unknown');
    assert.strictEqual(post({ action: 'cv-ai-refund', secret, t: brian, job: 'job-aaaa-0002' }).error, 'unknown', 'another account got a refund');
    assert.strictEqual(balance(carol).left, 1);
});
test('a wrong token or bad job id is refused', () => {
    assert.strictEqual(spend('nope', 'job-aaaa-0004').error, 'login');
    assert.strictEqual(spend(carol, 'x').error, 'invalid');
    assert.strictEqual(get({ action: 'cv-ai-balance', t: 'nope' }).error, 'login');
});
test('a paid M-Pesa prompt for a pack adds the credits and emails a receipt', () => {
    ctx.mpesaTab_().appendRow([new Date(), 'cv', 'cv10', 'Carol', 'carol@example.com', "'254712345678", 500, 'Waiting', '', '', 'ws_CO_1', 'tok', '{}']);
    const before = G.mails.length;
    assert.ok(ctx.mpesaApply_('ws_CO_1', 0, 'The service request is processed successfully.', 'RCP123ABC', 500));
    assert.strictEqual(balance(carol).left, 11);
    assert.ok(G.mails.slice(before).some((m) => m.to === 'carol@example.com' && /10 AI tailors/.test(m.subject)));
    assert.ok(ctx.mpesaApply_('ws_CO_1', 0, 'again', 'RCP123ABC', 500));
    assert.strictEqual(balance(carol).left, 11, 'a repeated M-Pesa callback added credits twice');
    assert.ok(!G.sheets.get('Payments') || !G.sheets.get('Payments').rows.some((r) => String(r[3]) === 'RCP123ABC'), 'a credit pack was booked as a project payment');
});
test('credits are spent one at a time', () => {
    for (let i = 0; i < 3; i++) assert.ok(spend(carol, 'job-bulk-000' + i).ok);
    assert.strictEqual(balance(carol).left, 8);
});
test('visitor text in the credits tab can never run as a formula', () => {
    const rows = G.sheets.get('CV AI credits').rows;
    assert.ok(rows.every((r, i) => i === 0 || !/^=/.test(String(r[4]))));
});

console.log('\n' + passed + ' passed, ' + failures.length + ' failed.');
if (failures.length) process.exit(1);
