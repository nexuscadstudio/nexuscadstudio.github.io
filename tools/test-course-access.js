#!/usr/bin/env node
/* =========================================================================
   Checks the members-only course part of the Google Sheet script
   (tools/google-sheet-script.gs) without Google: the real script runs here against
   small stand-ins for SpreadsheetApp, CacheService, MailApp, etc.

     - nobody gets the unlock key without logging in
     - the owner gets it (and is told they are the admin); others only once given access
     - only the owner can list, give and remove access; giving access emails the person
     - removed people lose the key; giving access again brings it back
     - before the key is set, the owner is told to set it up

   Run:  node tools/test-course-access.js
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
const get = (p) => call('doGet', p);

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

console.log('Members-only course access');
const OWNER = vm.runInContext('COURSE_OWNER', ctx);
const owner = login(OWNER), amina = login('amina@example.com'), brian = login('brian@example.com');
const KEY = crypto.randomBytes(32).toString('base64');
const course = (t) => get({ action: 'course', course: 'solidworks', t });
const admin = (t, op, email, extra) => get(Object.assign({ action: 'course-admin', course: 'solidworks', t, op, email }, extra || {}));

test('no token or a bad token: asked to log in', () => {
    assert.strictEqual(course('').error, 'login');
    assert.strictEqual(course(amina.slice(0, -2) + 'xx').error, 'login');
});
test('an unknown course is refused', () => { assert.strictEqual(get({ action: 'course', course: 'catia', t: owner }).error, 'invalid'); });
test('before the key is set, the owner is told to set it up', () => {
    const r = course(owner);
    assert.ok(!r.ok && r.error === 'setup' && r.admin === true, JSON.stringify(r));
});
test('a member with no access gets no key, even before set-up', () => {
    const r = course(amina);
    assert.ok(!r.ok && r.error === 'access' && !('key' in r), JSON.stringify(r));
});
G.props.set('COURSE_KEY_SOLIDWORKS', KEY);
test('the owner gets the key and is the admin', () => {
    const r = course(owner);
    assert.ok(r.ok && r.key === KEY && r.admin === true, JSON.stringify(r));
});
test('other accounts get no key and cannot manage access', () => {
    const r = course(amina);
    assert.ok(!r.ok && r.error === 'access' && !('key' in r));
    assert.strictEqual(admin(amina, 'list').error, 'access');
    assert.strictEqual(admin(amina, 'grant', 'amina@example.com').error, 'access');
    assert.strictEqual(course(amina).error, 'access', 'a member gave themself access');
});
test('the owner gives access by email: the person is emailed and gets the key', () => {
    const before = G.mails.length;
    const r = admin(owner, 'grant', '  Amina@Example.com ');
    assert.ok(r.ok && r.keySet === true, JSON.stringify(r));
    assert.deepStrictEqual(r.list.map((x) => [x.email, x.active]), [['amina@example.com', true]]);
    const mail = G.mails.slice(before).find((m) => m.to === 'amina@example.com');
    assert.ok(mail && /SolidWorks course/.test(mail.subject) && mail.htmlBody.includes('solidworks/'), 'no welcome email');
    const c = course(amina);
    assert.ok(c.ok && c.key === KEY && c.admin === false, JSON.stringify(c));
});
test('giving access without the email (notify=0) sends nothing', () => {
    const before = G.mails.length;
    assert.ok(admin(owner, 'grant', 'brian@example.com', { notify: '0' }).ok);
    assert.strictEqual(G.mails.length, before);
    assert.ok(course(brian).ok);
});
test('opening the course records "Last opened"', () => {
    const row = G.sheets.get('Course access').rows.find((x) => x[0] === 'amina@example.com');
    assert.strictEqual(Object.prototype.toString.call(row[5]), '[object Date]', 'no last-opened date');   // the script's Date comes from its own context
});
test('removing access takes the key away; giving it again brings it back', () => {
    const r = admin(owner, 'revoke', 'amina@example.com');
    assert.ok(r.ok);
    assert.deepStrictEqual(r.list.find((x) => x.email === 'amina@example.com').active, false);
    assert.strictEqual(course(amina).error, 'access');
    assert.ok(admin(owner, 'grant', 'amina@example.com', { notify: '0' }).ok);
    assert.ok(course(amina).ok);
    assert.strictEqual(G.sheets.get('Course access').rows.filter((x) => x[0] === 'amina@example.com').length, 1, 'a second row was added');
});
test('a bad email is refused', () => { assert.strictEqual(admin(owner, 'grant', 'not-an-email').error, 'invalid'); });
test('rows typed straight into the tab work too (Status blank = active)', () => {
    G.sheets.get('Course access').appendRow(['Carol@Example.com', 'solidworks', '', '', '', '', '']);
    const carol = login('carol@example.com');
    assert.ok(course(carol).ok);
});
test('the account page lists the course only for people with access', () => {
    const a = get({ action: 'account', t: amina }), b = get({ action: 'account', t: owner });
    assert.deepStrictEqual(a.account.courses.map((c) => c.id), ['solidworks']);
    assert.deepStrictEqual(b.account.courses.map((c) => c.id), ['solidworks']);
    admin(owner, 'revoke', 'brian@example.com');
    assert.deepStrictEqual(get({ action: 'account', t: brian }).account.courses, []);
});
test('a blocked account gets nothing', () => {
    const acc = G.sheets.get('Accounts');
    const row = acc.rows.find((x) => x[0] === 'amina@example.com');
    row[5] = 'Blocked';
    assert.strictEqual(course(amina).error, 'login');
    row[5] = 'Active';
});

console.log('\n' + passed + ' passed' + (failures.length ? ', ' + failures.length + ' FAILED: ' + failures.join('; ') : ''));
process.exit(failures.length ? 1 : 0);
