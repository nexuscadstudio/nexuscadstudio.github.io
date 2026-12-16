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
     - a paid course: the price is the script's (never the page's), only logged-in people
       can buy, paying by M-Pesa prompt or card gives access at once and emails a receipt,
       a failed payment gives nothing, and an account that has the course can't pay twice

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
    const sheets = new Map(), cache = new Map(), props = new Map(), mails = [], telegram = [], safaricom = [], paystack = [];
    const paystackPaid = new Map();   // reference -> what Paystack's verify says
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
        sheets, mails, props, telegram, safaricom, paystack, paystackPaid,
        globals: {
            // Telegram: every call is recorded; getMe / setWebhook / sendMessage all succeed
            UrlFetchApp: { fetch: (url, o) => {
                const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
                // Safaricom (M-Pesa prompts): a token, then every prompt is accepted
                if (/^https:\/\/sandbox\.safaricom\.co\.ke\//.test(url)) {
                    if (/\/oauth\//.test(url)) return reply(200, { access_token: 'TOKEN' });
                    const body = JSON.parse(o.payload);
                    safaricom.push({ url, body });
                    if (/processrequest$/.test(url)) return reply(200, { ResponseCode: '0', CheckoutRequestID: 'ws_CO_' + safaricom.length, CustomerMessage: 'Success' });
                    return reply(200, { ResultCode: '1032', ResultDesc: 'Request cancelled by user' });
                }
                // Paystack (cards): starting a payment gives a checkout link; verify says what paystackPaid holds
                if (/^https:\/\/api\.paystack\.co\//.test(url)) {
                    const body = o.payload ? JSON.parse(o.payload) : null;
                    paystack.push({ url, body });
                    if (/\/transaction\/initialize$/.test(url)) return reply(200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/abc123', reference: body.reference } });
                    const ref = /\/verify\/(\w+)$/.exec(url)[1];
                    return reply(200, { status: true, data: paystackPaid.get(ref) || { status: 'abandoned', reference: ref } });
                }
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
            PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, v), deleteProperty: (k) => props.delete(k) }) },
            MailApp: { sendEmail: (o) => mails.push(o) },
            Session: { getEffectiveUser: () => ({ getEmail: () => '' }) },
            ContentService: { createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
            Utilities: {
                getUuid: () => crypto.randomUUID(),
                Charset: { UTF_8: 'utf8' },
                base64Encode: (s) => Buffer.from(String(s), 'utf8').toString('base64'),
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
const call = (fn, params, post) => JSON.parse(ctx[fn]({ parameter: params, postData: post ? { contents: JSON.stringify(post) } : undefined }).text);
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
    assert.deepStrictEqual(b.account.courses.map((c) => c.id), ['solidworks', 'configurations'], 'the owner has every course');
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

console.log('\nA paid course (configurations)');
const PAID = 'configurations';
const info = () => get({ action: 'course-info', course: PAID });
const paid = (t) => get({ action: 'course', course: PAID, t });
let phoneNo = 100;   // a new phone each time: the script limits prompts per phone
const buy = (t, extra) => get(Object.assign({ action: 'mpesa-pay', for: 'course', course: PAID, t, phone: '0712 345 ' + phoneNo++ }, extra || {}));
const cardBuy = (t, extra) => get(Object.assign({ action: 'card-pay', course: PAID, t, back: 'https://nexuscadstudio.github.io/solidworks-configurations/index.html' }, extra || {}));
const mpesaResult = (id, code, receipt, amount) => call('doPost', { cb: G.props.get('MPESA_CALLBACK_SECRET') }, { Body: { stkCallback: { CheckoutRequestID: id, ResultCode: code, ResultDesc: code ? 'Cancelled' : 'Processed',
    CallbackMetadata: code ? undefined : { Item: [{ Name: 'Amount', Value: amount }, { Name: 'MpesaReceiptNumber', Value: receipt }] } } } });
const dave = login('dave@example.com'), esther = login('esther@example.com');

test('course-info is public, and the course is not on sale before its key is set', () => {
    const r = info();
    assert.ok(r.ok && r.price === 2500 && r.currency === 'KES' && r.sale === false && r.mpesa === false && r.card === false, JSON.stringify(r));
    assert.strictEqual(get({ action: 'course-info', course: 'catia' }).error, 'invalid');
    assert.strictEqual(get({ action: 'course-info', course: 'solidworks' }).price, 0, 'the members-only course has no price');
});
test('a paid course gives no key to people who have not bought it', () => {
    G.props.set('COURSE_KEY_CONFIGURATIONS', crypto.randomBytes(32).toString('base64'));
    assert.strictEqual(paid(dave).error, 'access');
    assert.strictEqual(paid('').error, 'login');
    assert.ok(paid(owner).ok, 'the owner always has it');
    assert.notStrictEqual(paid(owner).key, KEY, 'each course has its own key');
});
test('before M-Pesa is set up, a purchase is refused as not set up', () => {
    assert.strictEqual(buy(dave).error, 'not-set-up');
    Object.entries({ MPESA_CONSUMER_KEY: 'ck', MPESA_CONSUMER_SECRET: 'cs', MPESA_PASSKEY: 'pk', MPESA_SHORTCODE: '174379', MPESA_TILL: '8438334' }).forEach(([k, v]) => G.props.set(k, v));
    const r = info();
    assert.ok(r.sale === true && r.mpesa === true && r.card === false, JSON.stringify(r));
});
test('buying needs a login, and a course without a price cannot be bought', () => {
    assert.strictEqual(buy('').error, 'login');
    assert.strictEqual(buy(dave.slice(0, -2) + 'xx').error, 'login');
    assert.strictEqual(buy(dave, { course: 'solidworks' }).error, 'invalid');
    assert.strictEqual(G.safaricom.length, 0, 'a prompt was sent');
});
test('the price is the script\'s: the page cannot change it; the menu price wins', () => {
    G.props.set('COURSE_PRICE_CONFIGURATIONS', '3000');
    assert.strictEqual(info().price, 3000);
    const r = buy(dave, { amount: '1', price: '1' });
    assert.ok(r.ok && r.amount === 3000 && r.id && r.token, JSON.stringify(r));
    assert.strictEqual(G.safaricom.pop().body.Amount, 3000);
    G.props.set('COURSE_PRICE_CONFIGURATIONS', '5');   // not a possible price: back to the script's
    assert.strictEqual(info().price, 2500);
    G.props.delete('COURSE_PRICE_CONFIGURATIONS');
});
let daveBuy;
test('a cancelled M-Pesa prompt gives no access', () => {
    daveBuy = buy(dave);
    assert.ok(daveBuy.ok && daveBuy.amount === 2500, JSON.stringify(daveBuy));
    const cancelled = buy(dave);
    mpesaResult(cancelled.id, 1032);
    assert.strictEqual(get({ action: 'mpesa-status', id: cancelled.id, token: cancelled.token }).status, 'failed');
    assert.strictEqual(paid(dave).error, 'access');
});
test('paying by M-Pesa gives access at once and emails a receipt with the link', () => {
    assert.strictEqual(get({ action: 'mpesa-status', id: daveBuy.id, token: daveBuy.token }).status, 'waiting');
    const before = G.mails.length;
    mpesaResult(daveBuy.id, 0, 'TLK4ABC123', 2500);
    assert.strictEqual(get({ action: 'mpesa-status', id: daveBuy.id, token: daveBuy.token }).status, 'paid');
    const r = paid(dave);
    assert.ok(r.ok && r.key === G.props.get('COURSE_KEY_CONFIGURATIONS') && r.admin === false, JSON.stringify(r));
    const mail = G.mails.slice(before).find((m) => m.to === 'dave@example.com');
    assert.ok(mail && /Receipt: SolidWorks Configurations Masterclass/.test(mail.subject), 'no receipt email');
    assert.ok(mail.htmlBody.includes('KES 2,500') && mail.htmlBody.includes('TLK4ABC123') && mail.htmlBody.includes('solidworks-configurations/'), mail.htmlBody);
    const row = G.sheets.get('Course access').rows.find((x) => x[0] === 'dave@example.com');
    assert.deepStrictEqual([row[1], row[2], row[4]], [PAID, 'Active', 'Bought (M-Pesa)']);
    assert.ok(/Paid KES 2,500 by M-Pesa \(TLK4ABC123\)/.test(row[6]), row[6]);
    assert.deepStrictEqual(get({ action: 'account', t: dave }).account.courses.map((c) => c.id), [PAID]);
});
test('Safaricom sending the result twice changes nothing', () => {
    const before = G.mails.length;
    mpesaResult(daveBuy.id, 0, 'TLK4ABC123', 2500);
    assert.strictEqual(G.mails.length, before);
    assert.strictEqual(G.sheets.get('Course access').rows.filter((x) => x[0] === 'dave@example.com').length, 1);
});
test('an account that has the course cannot pay for it again', () => {
    assert.strictEqual(buy(dave).error, 'owned');
    assert.strictEqual(buy(owner).error, 'owned');
});
test('paying less than the price is held for a check, with no access', () => {
    const r = buy(esther);
    mpesaResult(r.id, 0, 'TLK4LOW000', 100);
    assert.strictEqual(get({ action: 'mpesa-status', id: r.id, token: r.token }).status, 'check');
    assert.strictEqual(paid(esther).error, 'access');
});
test('card: not offered until Paystack is set up; needs a login', () => {
    assert.strictEqual(cardBuy(brian).error, 'not-set-up');
    G.props.set('PAYSTACK_SECRET_KEY', 'sk_test_abc123');
    assert.strictEqual(info().card, true);
    assert.strictEqual(cardBuy('').error, 'login');
    assert.strictEqual(cardBuy(dave).error, 'owned');
});
test('paying by card gives access once Paystack confirms it, and comes back to the course page', () => {
    const r = cardBuy(brian, { amount: '1' });
    assert.ok(r.ok && /^https:\/\/checkout\.paystack\.com\//.test(r.url) && /^NXC[A-Z0-9]{10}$/.test(r.reference), JSON.stringify(r));
    const start = G.paystack.find((x) => /initialize$/.test(x.url)).body;
    assert.strictEqual(start.amount, 250000, 'charged in cents, at the script\'s price');
    assert.strictEqual(start.email, 'brian@example.com');
    assert.strictEqual(start.callback_url, 'https://nexuscadstudio.github.io/solidworks-configurations/index.html?card=' + r.reference);
    const st = (ref) => get({ action: 'card-status', reference: ref });
    assert.strictEqual(st(r.reference).status, 'waiting');
    assert.strictEqual(paid(brian).error, 'access');
    G.paystackPaid.set(r.reference, { status: 'success', reference: r.reference, currency: 'KES', amount: 250000, gateway_response: 'Approved', authorization: { brand: 'visa', last4: '4081' } });
    const before = G.mails.length;
    vm.runInContext("CacheService.getScriptCache().remove('card-q-" + r.reference + "')", ctx);
    const s = st(r.reference);
    assert.ok(s.status === 'paid' && s.ref === 'COURSE:' + PAID, JSON.stringify(s));
    assert.ok(paid(brian).ok, 'no access after paying');
    const mail = G.mails.slice(before).find((m) => m.to === 'brian@example.com');
    assert.ok(mail && /Receipt/.test(mail.subject) && mail.htmlBody.includes('by card'), 'no receipt email');
    const row = G.sheets.get('Course access').rows.find((x) => x[0] === 'brian@example.com' && x[1] === PAID);
    assert.ok(row && row[2] === 'Active' && /by card/.test(row[6]), JSON.stringify(row));
    assert.ok(!G.sheets.get('Payments') || !G.sheets.get('Payments').rows.some((x) => String(x[1]).startsWith('COURSE:')), 'recorded as a project payment');
});
test('a removed buyer can buy again; the row is reused', () => {
    admin(owner, 'revoke', 'dave@example.com', { course: PAID });
    assert.strictEqual(paid(dave).error, 'access');
    const r = buy(dave);
    assert.ok(r.ok, JSON.stringify(r));
    mpesaResult(r.id, 0, 'TLK4AGAIN0', 2500);
    assert.ok(paid(dave).ok);
    assert.strictEqual(G.sheets.get('Course access').rows.filter((x) => x[0] === 'dave@example.com').length, 1);
});

console.log('\n' + passed + ' passed' + (failures.length ? ', ' + failures.length + ' FAILED: ' + failures.join('; ') : ''));
process.exit(failures.length ? 1 : 0);
