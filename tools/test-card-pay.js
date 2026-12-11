#!/usr/bin/env node
/* =========================================================================
   Checks card payments (Paystack) in the Google Sheet script
   (tools/google-sheet-script.gs) without Google or Paystack: the real script
   runs here against small stand-ins, and "Paystack" answers from a table.

     - the pay page only offers cards once the secret key is set
     - the amount and project come from the sheet; bad references, amounts
       and return addresses are refused or replaced
     - nothing is recorded until Paystack itself says the payment succeeded,
       for the right amount, in KES
     - the return page, the webhook and the 15-minute check never record a
       payment twice; a wrong webhook secret is ignored
     - a confirmed card payment lands in the Payments tab and the receipt is
       emailed; an optional card fee is charged but not counted as payment

   Run:  node tools/test-card-pay.js
   ========================================================================= */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const assert = require('assert');

function makeGoogle() {
    const sheets = new Map(), cache = new Map(), props = new Map(), mails = [], paystack = { calls: [], tx: new Map() };
    const loose = (obj) => new Proxy(obj, { get: (t, k) => (k in t ? t[k] : typeof k === 'string' ? function () { return this; } : undefined) });
    class Range {
        constructor(sh, r, c, nr, nc) { Object.assign(this, { sh, r, c, nr: nr || 1, nc: nc || 1 }); }
        getValues() { const out = []; for (let i = 0; i < this.nr; i++) { const row = []; for (let j = 0; j < this.nc; j++) { const v = (this.sh.rows[this.r - 1 + i] || [])[this.c - 1 + j]; row.push(v === undefined ? '' : v); } out.push(row); } return out; }
        getValue() { return this.getValues()[0][0]; }
        setValues(vals) { vals.forEach((row, i) => row.forEach((v, j) => { const rr = this.r - 1 + i; while (this.sh.rows.length <= rr) this.sh.rows.push([]); this.sh.rows[rr][this.c - 1 + j] = v; })); return this; }
        setValue(v) { return this.setValues([[v]]); }
    }
    class Sheet {
        constructor(name) { this.name = name; this.rows = []; }
        getName() { return this.name; }
        appendRow(r) { this.rows.push(r.slice()); }
        getLastRow() { return this.rows.length; }
        getLastColumn() { return Math.max(0, ...this.rows.map((r) => r.length)); }
        getDataRange() { const w = Math.max(1, ...this.rows.map((r) => r.length)); return loose(new Range(this, 1, 1, Math.max(1, this.rows.length), w)); }
        getRange(a, b, c, d) { if (typeof a === 'string') return loose(new Range(this, 1, 1)); return loose(new Range(this, a, b, c, d)); }
        deleteRow(n) { this.rows.splice(n - 1, 1); }
    }
    const ss = loose({ getSheetByName: (n) => sheets.get(n) || null, insertSheet: (n) => { const s = loose(new Sheet(n)); sheets.set(n, s); return s; },
        getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST', getId: () => 'TEST' });
    const reply = (code, body) => ({ getResponseCode: () => code, getContentText: () => JSON.stringify(body) });
    const blob = () => loose({ getBytes: () => [], getDataAsString: () => '', getAs() { return blob(); }, setName() { return this; } });
    return {
        sheets, mails, props, paystack,
        globals: {
            UrlFetchApp: { fetch: (url, o) => {
                const m = /^https:\/\/api\.paystack\.co(\/[^?]*)/.exec(url);
                if (!m) throw new Error('unexpected fetch ' + url);
                o = o || {};
                assert.strictEqual(o.headers.Authorization, 'Bearer ' + props.get('PAYSTACK_SECRET_KEY'), 'secret key not sent');
                const body = o.payload ? JSON.parse(o.payload) : null;
                paystack.calls.push({ path: m[1], method: o.method, body });
                if (m[1] === '/transaction/initialize') {
                    paystack.tx.set(body.reference, { status: 'abandoned', amount: body.amount, currency: body.currency, reference: body.reference });
                    return reply(200, { status: true, data: { authorization_url: 'https://checkout.paystack.com/' + body.reference.toLowerCase(), reference: body.reference } });
                }
                const v = /^\/transaction\/verify\/(.+)$/.exec(m[1]);
                if (v) {
                    const tx = paystack.tx.get(decodeURIComponent(v[1]));
                    return tx ? reply(200, { status: true, data: tx }) : reply(404, { status: false, message: 'Transaction reference not found' });
                }
                if (m[1] === '/transaction') return reply(200, { status: true, data: [] });
                throw new Error('unexpected Paystack call ' + m[1]);
            } },
            ScriptApp: { getService: () => ({ getUrl: () => 'https://script.google.com/macros/s/TEST/exec' }) },
            console: { log() {}, error() {}, warn() {} },
            SpreadsheetApp: { getActiveSpreadsheet: () => ss, getActive: () => ss, newDataValidation: () => loose({}), flush() {} },
            CacheService: { getScriptCache: () => ({ get: (k) => (cache.has(k) ? cache.get(k) : null), put: (k, v) => cache.set(k, String(v)), remove: (k) => cache.delete(k) }) },
            LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
            PropertiesService: { getScriptProperties: () => ({ getProperty: (k) => (props.has(k) ? props.get(k) : null), setProperty: (k, v) => props.set(k, v), deleteProperty: (k) => props.delete(k) }) },
            MailApp: { sendEmail: (o) => mails.push(o), getRemainingDailyQuota: () => 100 },
            GmailApp: loose({}), DriveApp: loose({ getFolderById: () => loose({}), getFoldersByName: () => ({ hasNext: () => false }), createFolder: () => loose({ getId: () => 'F' }) }),
            HtmlService: loose({ createHtmlOutput: () => loose({ getContent: () => '' }) }),
            Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }), getScriptTimeZone: () => 'Africa/Nairobi' },
            ContentService: { createTextOutput: (t) => ({ text: t, setMimeType() { return this; } }), MimeType: { JSON: 'json' } },
            Utilities: {
                getUuid: () => crypto.randomUUID(),
                newBlob: blob,
                formatDate: (d) => new Date(d).toISOString().slice(0, 16).replace('T', ' '),
                base64Encode: (s) => Buffer.from(String(s)).toString('base64'),
                sleep() {}
            }
        }
    };
}

const G = makeGoogle();
const ctx = vm.createContext(G.globals);
vm.runInContext(fs.readFileSync(path.join(__dirname, 'google-sheet-script.gs'), 'utf8'), ctx, { filename: 'google-sheet-script.gs' });
const out = (r) => JSON.parse(r.text);
const get = (p) => out(ctx.doGet({ parameter: p }));
const webhook = (secret, body) => out(ctx.doPost({ parameter: { ps: secret }, postData: { contents: JSON.stringify(body) } }));
const tab = (name) => (G.sheets.get(name) ? G.sheets.get(name).rows.slice(1) : []);
const setTx = (reference, changes) => Object.assign(G.paystack.tx.get(reference), changes);
const fresh = () => G.globals.CacheService.getScriptCache().remove('card-NCS2026014'); // a new 15-minute window
const verifies = () => G.paystack.calls.filter((c) => c.path.startsWith('/transaction/verify/')).length;

// A project in the sheet: NCS-2026-014, KES 10,000 balance, client email on file
const PROJ = ctx.projects_();
const row = new Array(16).fill('');
Object.assign(row, { 0: 'NCS-2026-014', 1: 'Bracket design', 2: 'Amina Kamau', 3: 'Quote sent', 4: 10, 8: 10000, 11: 'amina@example.com' });
PROJ.appendRow(row);

let passed = 0;
const failures = [];
function test(name, fn) { try { fn(); passed++; console.log('  ok  ' + name); } catch (e) { failures.push(name); console.log('  FAIL ' + name + '\n       ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n       ') : e)); } }

console.log('Card payments (Paystack)');

test('no secret key: the pay page offers no card option and starting one is refused', () => {
    const info = get({ action: 'pay-info', ref: 'NCS-2026-014' });
    assert.ok(info.found && !info.card, JSON.stringify(info));
    assert.strictEqual(get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 5000 }).error, 'not-set-up');
    G.props.set('PAYSTACK_SECRET_KEY', 'pk_test_wrong-kind-of-key');
    assert.ok(!get({ action: 'pay-info', ref: 'NCS-2026-014' }).card, 'a public key must not count as set up');
});

G.props.set('PAYSTACK_SECRET_KEY', 'sk_test_1234567890abcdef');

test('with the key: pay-info says cards are on, with no card fee', () => {
    const info = get({ action: 'pay-info', ref: 'ncs-2026-014' });
    assert.strictEqual(info.card, true);
    assert.strictEqual(info.cardFee, 0);
});

test('bad requests are refused before Paystack is called', () => {
    const before = G.paystack.calls.length;
    assert.strictEqual(get({ action: 'card-pay', ref: 'NCS-2099-999', amount: 5000 }).error, 'ref');
    assert.strictEqual(get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 5 }).error, 'invalid');
    assert.strictEqual(get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 2000000 }).error, 'invalid');
    assert.strictEqual(get({ action: 'card-pay', ref: 'NC', amount: 500 }).error, 'invalid');
    assert.strictEqual(G.paystack.calls.length, before);
});

let first;
test('starting a payment: Paystack gets the amount in cents, KES, cards only, and a return to the pay page', () => {
    const r = get({ action: 'card-pay', ref: 'ncs-2026-014', amount: '5000', back: 'https://evil.example/steal' });
    assert.ok(r.ok, JSON.stringify(r));
    assert.match(r.reference, /^NXC[A-Z0-9]{10}$/);
    assert.match(r.url, /^https:\/\/checkout\.paystack\.com\//);
    const init = G.paystack.calls.filter((c) => c.path === '/transaction/initialize').pop().body;
    assert.strictEqual(init.amount, 500000);
    assert.strictEqual(init.currency, 'KES');
    assert.deepStrictEqual(init.channels, ['card']);
    assert.strictEqual(init.email, 'amina@example.com', 'no email typed: the one on file is used');
    assert.strictEqual(init.callback_url, 'https://nexuscadstudio.github.io/pay/index.html?ref=NCS-2026-014&card=' + r.reference, 'a foreign return address must be replaced');
    const log = tab('Card payments').pop();
    assert.deepStrictEqual([log[1], log[4], log[5], log[6], log[7], log[8]], ['NCS-2026-014', 5000, 0, 5000, 'Waiting', r.reference]);
    first = r.reference;
});

test('a typed email is used for Paystack, and a local pay page is allowed as the return address (testing)', () => {
    const r = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 1000, email: 'Accounts@Client.co.ke', back: 'http://localhost:8799/pay/index.html' });
    const init = G.paystack.calls.filter((c) => c.path === '/transaction/initialize').pop().body;
    assert.strictEqual(init.email, 'accounts@client.co.ke');
    assert.strictEqual(init.callback_url, 'http://localhost:8799/pay/index.html?ref=NCS-2026-014&card=' + r.reference);
});

test('checkout opened but not finished ("abandoned"): still waiting, nothing recorded', () => {
    const s = get({ action: 'card-status', reference: first });
    assert.strictEqual(s.status, 'waiting');
    assert.strictEqual(tab('Payments').length, 0);
});

test('unknown or malformed references are not looked up', () => {
    const before = verifies();
    assert.strictEqual(get({ action: 'card-status', reference: 'NXC0000000000' }).error, 'unknown');
    assert.strictEqual(get({ action: 'card-status', reference: '../../balance' }).error, 'unknown');
    assert.strictEqual(verifies(), before);
});

test('paid: confirmed in the Payments tab, receipt emailed to the client, owner told', () => {
    setTx(first, { status: 'success', gateway_response: 'Approved', paid_at: '2026-12-11T10:00:00.000Z', authorization: { brand: 'visa', last4: '4081' } });
    G.mails.length = 0;
    G.globals.CacheService.getScriptCache().remove('card-q-' + first);
    const s = get({ action: 'card-status', reference: first });
    assert.deepStrictEqual([s.status, s.amount, s.ref, s.card], ['paid', 5000, 'NCS-2026-014', 'visa •••• 4081']);
    const pay = tab('Payments');
    assert.strictEqual(pay.length, 1);
    assert.deepStrictEqual([pay[0][1], pay[0][3], pay[0][4], pay[0][5], pay[0][6]], ['NCS-2026-014', first, 5000, 'visa •••• 4081', 'Confirmed']);
    assert.ok(G.mails.some((m) => m.to === 'amina@example.com'), 'no receipt to the client: ' + JSON.stringify(G.mails.map((m) => [m.to, m.subject])));
    assert.ok(G.mails.some((m) => m.to === 'owner@example.com' && /Paid by card: KES 5,000/.test(m.subject)));
    const receipt = tab('Invoices').filter((x) => x[1] === 'Receipt').pop();
    assert.ok(receipt && /Paid by card \(Paystack reference NXC/.test(receipt[9]), 'receipt note: ' + (receipt && receipt[9]));
});

test('the return page, the webhook and the sweep never record it twice', () => {
    G.globals.CacheService.getScriptCache().remove('card-q-' + first);
    assert.strictEqual(get({ action: 'card-status', reference: first }).status, 'paid');
    webhook(G.props.get('PAYSTACK_WEBHOOK_SECRET') || ctx.cardSecret_(), { event: 'charge.success', data: { reference: first } });
    ctx.cardSweep();
    assert.strictEqual(tab('Payments').length, 1);
});

test('a webhook with the wrong secret is ignored; with the right one, Paystack is asked before recording', () => {
    const r = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 2000 });
    setTx(r.reference, { status: 'success', authorization: { brand: 'mastercard', last4: '5559' } });
    const before = verifies();
    assert.strictEqual(webhook('wrong', { event: 'charge.success', data: { reference: r.reference, amount: 200000, status: 'success' } }).ok, false);
    assert.strictEqual(verifies(), before);
    assert.strictEqual(tab('Payments').length, 1);
    // A forged body can't claim more than Paystack says: only the reference is used
    assert.strictEqual(webhook(ctx.cardSecret_(), { event: 'charge.success', data: { reference: r.reference, amount: 1 } }).ok, true);
    assert.strictEqual(verifies(), before + 1);
    assert.strictEqual(tab('Payments').length, 2);
    assert.strictEqual(tab('Payments')[1][4], 2000);
});

test('paid less than expected, or in another currency: marked Check, not recorded', () => {
    const a = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 3000 });
    setTx(a.reference, { status: 'success', amount: 100000 });
    assert.strictEqual(get({ action: 'card-status', reference: a.reference }).status, 'check');
    const b = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 1500 });
    setTx(b.reference, { status: 'success', currency: 'NGN' });
    assert.strictEqual(get({ action: 'card-status', reference: b.reference }).status, 'check');
    assert.strictEqual(tab('Payments').length, 2);
    assert.strictEqual(tab('Card payments').filter((x) => x[7] === 'Check').length, 2);
});

test('declined card: Failed with the bank\'s reason, nothing recorded', () => {
    const r = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 700 });
    setTx(r.reference, { status: 'failed', gateway_response: 'Declined by financial institution' });
    const s = get({ action: 'card-status', reference: r.reference });
    assert.deepStrictEqual([s.status, s.message], ['failed', 'Declined by financial institution']);
    assert.strictEqual(tab('Payments').length, 2);
});

test('the 15-minute check confirms a payment whose page was closed before coming back', () => {
    fresh();
    const r = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 900 });
    assert.ok(r.ok, JSON.stringify(r));
    setTx(r.reference, { status: 'success' });
    const sh = G.sheets.get('Card payments');
    sh.rows.find((x) => x[8] === r.reference)[0] = new Date(Date.now() - 5 * 60000);
    ctx.cardSweep();
    assert.strictEqual(sh.rows.find((x) => x[8] === r.reference)[7], 'Paid');
    assert.strictEqual(tab('Payments').length, 3);
});

test('optional card fee (CARD_FEE_PERCENT 3): the client pays it on top, the project is credited the amount', () => {
    G.props.set('CARD_FEE_PERCENT', '3');
    assert.strictEqual(get({ action: 'pay-info', ref: 'NCS-2026-014' }).cardFee, 3);
    fresh();
    const r = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 1001 });
    assert.deepStrictEqual([r.fee, r.charged], [31, 1032]);
    assert.strictEqual(G.paystack.calls.filter((c) => c.path === '/transaction/initialize').pop().body.amount, 103200);
    setTx(r.reference, { status: 'success' });
    get({ action: 'card-status', reference: r.reference });
    const p = tab('Payments').pop();
    assert.strictEqual(p[4], 1001);
    assert.match(p[8], /card fee KES 31 not counted/);
    G.props.delete('CARD_FEE_PERCENT');
});

test('too many attempts for one reference are slowed down', () => {
    let last;
    fresh();
    for (let i = 0; i < 8; i++) last = get({ action: 'card-pay', ref: 'NCS-2026-014', amount: 100 });
    assert.strictEqual(last.error, 'busy');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
