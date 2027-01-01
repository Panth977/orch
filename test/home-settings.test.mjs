// Home Settings (web/settings.js): the seven sections, every field with its control and default, the Offline and
// Address lines, the Build cache limit field and its line (1.9.0 B6). The page part (saving, "Saved" for 2 s, the red rule) is checked in a browser; the engine's rules
// are tested with lib/settings.mjs.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const load = () => { const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout }); vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8'), ctx); return ctx.orchSettings; };
const S = load();
const plain = (x) => JSON.parse(JSON.stringify(x)); // arrays from the vm context are of another realm
const T = S._t;

// 1.6.0 P1: Owner-test runner is the seventh and last (its own cases: test/page-owner-test.test.mjs).
test('seven sections in order, each with its anchor', () => {
  assert.deepEqual(plain(T.SECTIONS.map((s) => s[0])), ['agents', 'voice', 'voice-notes', 'bell', 'offline', 'address', 'owner-tests']);
  assert.deepEqual(plain(T.SECTIONS.map((s) => s[1])), ['Agents', 'Voice', 'Voice notes', 'Bell', 'Offline', 'Address', 'Owner-test runner']);
  const html = S.view({});
  assert.match(html, /<b>Settings<\/b> <span class="muted">for every project<\/span>/);
  let at = -1;
  for (const id of ['agents', 'voice', 'voice-notes', 'bell', 'offline', 'address', 'owner-tests']) {
    assert.match(html, new RegExp(`href="#/settings/${id}"`));
    const i = html.indexOf(`id="settings-${id}"`);
    assert.ok(i > at, `${id} after the one before`);
    at = i;
  }
});

test('every field of the table, with its label, control and default', () => {
  const want = [
    ['provider', 'Provider', 'provider', 'claude'],
    ['model', 'Model', 'text', 'opus'], ['rndModel', 'R&D model', 'text', ''], ['permissionMode', 'Permission mode', 'choice', 'bypassPermissions'],
    ['maxAgents', 'Agents at once', 'number', 8], ['maxDevs', 'Developers at once', 'number', 4], ['runTimeoutMin', 'Run limit, minutes', 'number', 120],
    ['defaultAnswerMin', 'Forms go on after, minutes', 'number', 20], ['remarkBatchMin', 'Remark batch, minutes', 'number', 30],
    ['buildCache', 'Shared build caches', 'switch', true], ['buildCacheGB', 'Build cache limit', 'gb', 10], ['rndClones', 'R&D clones', 'text', '<repo>-rnd'],
    ['tsvgPlayer', 'TSVG player', 'path', ''], ['whisperBin', 'whisper', 'path', ''], ['whisperModel', 'whisper model', 'path', ''],
    ['ffmpegBin', 'ffmpeg', 'path', ''], ['bell', 'Ring when the owner is needed', 'switch', true], ['bellEveryMin', 'Ring again every, minutes', 'number', 60],
    ['commitAuthor', 'Commit author', 'text', 'orch <orch@noreply.invalid>'],
  ];
  assert.deepEqual(plain(T.FIELDS.map((f) => f.slice(0, 4))), want);
  const html = S.view({});
  for (const [k] of want) assert.match(html, new RegExp(`data-oskey="${k}"`), k);
  assert.match(html, /<select id="os-provider" data-oskey="provider"[^>]*><option value="claude" selected>claude \(Claude Code\)<\/option><option value="agy">agy \(Antigravity\)<\/option>/);
  assert.match(html, /<input type="number" inputmode="numeric" id="os-maxAgents" data-oskey="maxAgents" value="8"/);
  assert.match(html, /role="switch" id="os-bell" data-oskey="bell" aria-checked="true"/);
  assert.match(html, /<select id="os-permissionMode"[^>]*><option>acceptEdits<\/option><option>auto<\/option><option selected>bypassPermissions<\/option>/);
  assert.match(html, /id="os-model" data-oskey="model" value="opus"[^>]*list="os-models" maxlength="80"/);
  assert.match(html, /placeholder="\(same as Model\)"/);
  for (const m of ['opus', 'sonnet', 'haiku', 'fable']) assert.match(html, new RegExp(`<option value="${m}">`));
  assert.match(html, /data-osfound="whisperBin"/);
  // Read only until bind() knows the engine is there.
  assert.match(html, /data-oskey="maxDevs" value="4" disabled/);
});

test('the stored value wins over the default; a value is escaped', () => {
  const orch = { settings: { model: 'sonnet', maxDevs: 3, rndModel: null, rndClones: '<repo>-x"' } };
  assert.equal(T.valueOf(orch, 'model'), 'sonnet');
  assert.equal(T.valueOf(orch, 'maxDevs'), 3);
  assert.equal(T.valueOf(orch, 'rndModel'), '');
  assert.equal(T.valueOf({}, 'bellEveryMin'), 60);
  assert.equal(T.valueOf(undefined, 'buildCache'), true);
  const f = T.FIELDS.find((x) => x[0] === 'rndClones');
  assert.match(T.control(f, T.valueOf(orch, 'rndClones'), false), /value="&lt;repo&gt;-x&quot;"/);
  assert.equal(T.parse('switch', 0), false);
  assert.equal(T.parse('number', ' 3 '), '3');
});

test('Settings > Offline: the usage line, the save progress, the text warning', () => {
  const MB = 1048576;
  const u = { textBytes: 18 * MB, mediaBytes: 194 * MB, mediaItems: 231, lastFullSave: new Date(2026, 11, 24, 17, 40).toISOString(), cap: 500 * MB };
  const h = T.usageHtml(u, '');
  assert.match(h, /Saved on this device: <b>212 MB of 500 MB<\/b>/);
  assert.match(h, /Text and documents 18 MB · media 194 MB \(231 items\) · last full save 17:40/);
  assert.doesNotMatch(h, /over 500 MB/);
  assert.match(T.usageHtml(u, 'Saving 7 of 19 projects'), /· Saving 7 of 19 projects/);
  assert.match(T.usageHtml({ ...u, textBytes: 501 * MB }, ''), /Text alone is over 500 MB/);
  assert.match(T.usageHtml({ textBytes: 0, mediaBytes: 0, mediaItems: 1, cap: 500e6 }, ''), /0 MB of 500 MB.*\(1 item\) · last full save not yet/s);
  assert.match(T.usageHtml(null), /Asking this device/);
});

test('Settings > Address: the secure name or None, its end, the ports, the steps', () => {
  const none = T.addressHtml({ secure: null, httpPort: 4790, httpsPort: 4791 }, 'http://127.0.0.1:4790');
  assert.match(none, /<span>Secure name<\/span><span>None<\/span>/);
  assert.match(none, /<span>http port<\/span><span><code>4790<\/code>/);
  assert.match(none, /<span>https port<\/span><span><code>4791<\/code>/);
  assert.match(none, /How to set up a secure name/);
  assert.match(none, /HTTPS[^<]*Tailscale admin/);
  assert.match(none, /<code>tailscaleCert<\/code>/);
  assert.match(none, /<code>jo doctor --fix<\/code>/);
  const yes = T.addressHtml({ secure: { url: 'https://mac.tailnet.ts.net:4791', until: '2027-03-01T00:00:00.000Z' }, httpPort: 4790, httpsPort: 4791 }, '');
  assert.match(yes, /<code>https:\/\/mac.tailnet.ts.net:4791\/<\/code>/);
  assert.match(yes, /Certificate ends<\/span><span>[^-<][^<]*2027/);
  assert.match(T.addressHtml({ secure: null, httpPort: 4790, httpsPort: 0 }, ''), /<span>https port<\/span><span><code>off<\/code>/);
});

test('the media count is a number, never markup', () => {
  assert.match(T.usageHtml({ textBytes: 0, mediaBytes: 0, mediaItems: '<img src=x onerror=1>', cap: 500e6 }, ''), /media 0 MB \(0 items\)/);
});

// ── 1.0.1 P10: the Voice section in order, one Voice heading (1.0.0 F16) ──
// The read-aloud controls are web/app.js ttsBody(), read out of app.js and run with stand-ins, then cut by settings.js.
const APP = fs.readFileSync(path.join(ROOT, 'web/app.js'), 'utf8');
function pickApp(name) {
  const f = APP.match(new RegExp(`^function ${name}\\(`, 'm'));
  if (!f) throw new Error(`no ${name} in web/app.js`);
  return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
}
function voiceHtml(provider) {
  const ctx = vm.createContext({});
  vm.runInContext(`
    const DEMO = false; const ui = { ttsVoca: null };
    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const TTS_NAME = { browser: 'Browser voice', voca: 'tiny-voca', kokoro: 'Kokoro' }; const TTS_SAMPLE = 'Sample';
    const VOCA_VOICES = [['M1', 'Voice one'], ['M2', 'Voice two']];
    const speechSynthesis = {};
    const ttsLoad = () => ({ status: { ok: true }, kvoices: null, bvoices: Array.from({ length: 180 }, (_, i) => ({ id: 'v' + i, name: 'Voice ' + i, lang: i % 2 ? 'en-US' : 'fr-FR', local: true })) });
    const ttsSettings = () => ({ provider: '${provider}', voice: null, rate: 1 });
    const sayBtn = (k) => '<button data-sayk="' + k + '">Play</button>';
    const kokoroLabel = (v) => v + ' · A b'; const kokoroLang = () => 'American';
    ${pickApp('ttsBody')}
    globalThis.out = ttsBody();`, ctx);
  return ctx.out;
}

test('P10: Voice holds one h3 Voice; provider and rate, the TSVG player field, Try it, the voice list in that order', () => {
  for (const provider of ['browser', 'voca']) {
    const [top, rest] = plain(T.splitVoice(voiceHtml(provider)));
    // The section as the page lays it out: heading, top part, the fields card, then the rest (view() and bind()).
    const html = S.view({});
    const sec = html.slice(html.indexOf('id="settings-voice"'), html.indexOf('id="settings-voice-notes"'));
    assert.ok(sec.indexOf('data-osvoice>') < sec.indexOf('data-osfields="voice"') && sec.indexOf('data-osfields="voice"') < sec.indexOf('data-osvoice2>'), 'skeleton order');
    const laid = sec.replace('<div data-osvoice></div>', `<div data-osvoice>${top}</div>`).replace('<div data-osvoice2></div>', `<div data-osvoice2>${rest}</div>`);
    const h3 = [...laid.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map((m) => m[1]);
    assert.equal(h3.filter((t) => t === 'Voice').length, 1, `${provider}: one Voice heading, got ${h3}`);
    assert.equal(h3[0], 'Voice');
    const at = (re) => { const i = laid.search(re); assert.ok(i >= 0, `${re}`); return i; };
    const order = [at(/<h3>Voice<\/h3>/), at(/data-ttsprov="browser"/), at(/data-ttsrate="1.5"/), at(/id="os-tsvgPlayer"/), at(/<h3>Try it<\/h3>/), at(/data-ttsvoice=/)];
    assert.deepEqual(order, [...order].sort((a, b) => a - b), `${provider}: order ${order}`);
    // Nothing of the controls is lost: every voice chip, the sample and the speed are still there, once.
    const whole = voiceHtml(provider);
    for (const re of [/data-ttsvoice=/g, /data-ttsrate=/g, /data-ttsprov=/g, /data-say="tts-sample"/g]) assert.equal((top + rest).match(re).length, whole.match(re).length, `${re}`);
    // Between the heading and the field only the provider cards and the rate: no voice chip.
    assert.doesNotMatch(laid.slice(0, at(/id="os-tsvgPlayer"/)), /data-ttsvoice=/);
  }
});

test('P10: html the cut does not know stays whole above the field', () => {
  assert.deepEqual(plain(T.splitVoice('<div class="tts"><p>new</p></div>')), ['<div class="tts"><p>new</p></div>', '']);
  assert.deepEqual(plain(T.splitVoice(undefined)), ['', '']);
});

// ── 1.0.1 P6: the save time is 24-hour HH:MM whatever the locale (1.0.0 F15) ──
test('P6: last full save at 17:42 and 01:32 reads 17:42 and 01:32 with an en-US locale', () => {
  const was = Date.prototype.toLocaleTimeString;
  // An en-US browser: any locale formatting would give "05:42 PM".
  Date.prototype.toLocaleTimeString = function () { return was.call(this, 'en-US', { hour: '2-digit', minute: '2-digit' }); };
  try {
    for (const [h, m, want] of [[17, 42, '17:42'], [1, 32, '01:32']]) {
      const u = { textBytes: 0, mediaBytes: 0, mediaItems: 0, cap: 500 * 1048576, lastFullSave: new Date(2026, 11, 24, h, m).toISOString() };
      assert.match(T.usageHtml(u, ''), new RegExp(`last full save ${want}<`));
      assert.equal(T.hhmm(u.lastFullSave), want);
    }
  } finally { Date.prototype.toLocaleTimeString = was; }
});

// ── 1.0.1 P7: Clear saved media lowers the total; text stays (1.0.0 F32) ──
// web/sw.js runs in a vm with stand-ins for the Cache API and IndexedDB. The browser's estimate() stand-in lags the
// way Chromium's does: it keeps the old number after a cache is deleted.
function fakeIdb() {
  const stores = {};
  const req = (fn) => { const r = { result: undefined }; r.result = fn(); return r; };
  const db = {
    createObjectStore: (n) => { stores[n] = new Map(); },
    transaction: (n) => {
      const s = stores[n];
      const t = {
        objectStore: () => ({
          getAll: () => req(() => [...s.values()].map((v) => structuredClone(v))),
          get: (k) => req(() => (s.has(k) ? structuredClone(s.get(k)) : undefined)),
          put: (v) => req(() => { s.set(v.url ?? v.k, structuredClone(v)); }),
          delete: (k) => req(() => { s.delete(k); }),
          clear: () => req(() => { s.clear(); }),
        }),
      };
      setTimeout(() => t.oncomplete?.(), 0);
      return t;
    },
  };
  let made = false;
  return { open: () => { const r = { result: db }; setTimeout(() => { if (!made) { made = true; r.onupgradeneeded?.(); } r.onsuccess?.(); }, 0); return r; } };
}
function fakeCaches() {
  const all = new Map();
  const keyOf = (k) => (typeof k === 'string' ? new URL(k, 'https://localhost').href : k.url);
  const open = (n) => {
    if (!all.has(n)) all.set(n, new Map());
    const m = all.get(n);
    return {
      put: async (k, r) => { m.set(keyOf(k), new Blob([await r.arrayBuffer()])); },
      match: async (k) => { const b = m.get(keyOf(k).split('?')[0]) ?? m.get(keyOf(k)); return b ? new Response(b) : undefined; },
      delete: async (k) => m.delete(keyOf(k)),
      keys: async () => [...m.keys()].map((url) => ({ url })),
    };
  };
  return { open: async (n) => open(n), delete: async (n) => all.delete(n), keys: async () => [...all.keys()], _all: all };
}
function sw(env) {
  const ctx = vm.createContext({
    URL, Response, Blob, Request, setTimeout, clearTimeout, structuredClone, console,
    location: new URL('https://localhost/'), indexedDB: env.idb, caches: env.caches,
    navigator: { storage: { estimate: async () => ({ usage: env.estimate }) } },
    importScripts: () => {}, addEventListener: (t, f) => { (env.on ??= {})[t] = f; }, fetch: (...a) => (env.fetch ? env.fetch(...a) : Promise.reject(new Error('offline'))),
  });
  ctx.self = ctx;
  ctx.self.clients = { matchAll: async () => [] };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/sw.js'), 'utf8'), ctx);
  return (src) => vm.runInContext(src, ctx);
}
const MiB = 1048576;
const bytes = (n) => new Response(new Uint8Array(n));

test('P7: after Clear the total drops by the media, text stays, media 0 MB (0 items); the same after a reload', async () => {
  const env = { idb: fakeIdb(), caches: fakeCaches(), estimate: 0 };
  let run = sw(env);
  // Text: two saved responses and the payload app.js writes straight into the cache (no size record).
  await run(`(async () => { const c = await caches.open('orch-v1');
    await saveText(c, '/p/projA/doc/index.html', new Response(new Uint8Array(${400 * 1024})));
    await saveText(c, '/app.js', new Response(new Uint8Array(${300 * 1024})));
    await c.put('/p/projA/api/state', new Response(new Uint8Array(${200 * 1024}))); })()`);
  // About 3 MB of media, three items.
  for (const [k, n] of [['/p/projA/media/1-a.mp4', 1.2 * MiB], ['/p/projA/file/2-b.png', 1 * MiB], ['/p/projA/doc/assets/v.html', 0.8 * MiB]]) {
    await run(`saveMedia(${JSON.stringify(k)}, new Response(new Uint8Array(${Math.round(n)})))`);
  }
  const before = JSON.parse(JSON.stringify(await run('usage()')));
  env.estimate = before.textBytes + before.mediaBytes + 2 * MiB; // the browser's number, about 2 MB over (its own files)
  assert.equal(before.mediaItems, 3);
  assert.ok(Math.abs(before.mediaBytes - 3 * MiB) < 0.01 * MiB);
  assert.ok(Math.abs(before.textBytes - 900 * 1024) < 1024, `text ${before.textBytes}`);
  const t0 = Date.now();
  const after = JSON.parse(JSON.stringify(await run('clearMedia().then(usage)')));
  assert.ok(Date.now() - t0 < 1000, 'within 1 s');
  // estimate() still says the old number (Chromium); the line must not.
  const total = (u) => u.textBytes + u.mediaBytes;
  assert.ok(Math.abs(total(after) - (total(before) - before.mediaBytes)) <= 0.5 * MiB, `total ${total(after)}`);
  assert.ok(Math.abs(after.textBytes - before.textBytes) <= 0.5 * MiB, `text ${after.textBytes} vs ${before.textBytes}`);
  assert.equal(after.mediaBytes, 0);
  assert.equal(after.mediaItems, 0);
  const line = T.usageHtml(after, '');
  assert.match(line, /Saved on this device: <b>0\.9 MB of 500 MB<\/b>/);
  assert.match(line, /Text and documents 0\.9 MB · media 0 MB \(0 items\)/);
  // A reload: a new service worker on the same caches and IndexedDB reads the same numbers.
  run = sw(env);
  assert.deepEqual(JSON.parse(JSON.stringify(await run('usage()'))), after);
});

test('P7: the 445 MB case: clear, text does not grow, no "Text alone is over 500 MB", nothing evicted', async () => {
  const env = { idb: fakeIdb(), caches: fakeCaches(), estimate: 0 };
  const run = sw(env);
  await run(`(async () => { const c = await caches.open('orch-v1'); await saveText(c, '/p/projA/api/docs', new Response(new Uint8Array(${2 * MiB}))); })()`);
  // 445 MB of media on record (a small body stands in for each file; the size record is what the cap counts).
  await run(`(async () => { const c = await caches.open('orch-media');
    for (let i = 0; i < 89; i++) { const k = '/p/projA/media/' + i + '.mp4'; await c.put(k, new Response('x')); await put('media', { url: k, bytes: ${5 * MiB}, at: i }); } })()`);
  const before = JSON.parse(JSON.stringify(await run('usage()')));
  assert.equal(before.mediaBytes, 445 * MiB);
  env.estimate = 470 * MiB; // and it stays there after the clear, as in Chromium
  const after = JSON.parse(JSON.stringify(await run('clearMedia().then(usage)')));
  assert.ok(after.textBytes <= before.textBytes + 0.5 * MiB, `text grew: ${after.textBytes}`);
  assert.equal(after.textOver, false);
  assert.doesNotMatch(T.usageHtml(after, ''), /Text alone is over 500 MB/);
  // The next media opened is kept: the cap does not take the lagging number for text and evict it.
  await run(`saveMedia('/p/projA/file/9-new.png', new Response(new Uint8Array(${MiB})))`);
  const next = JSON.parse(JSON.stringify(await run('usage()')));
  assert.equal(next.mediaItems, 1);
  assert.equal(next.textOver, false);
  assert.equal(await run(`caches.open('orch-media').then((c) => c.match('/p/projA/file/9-new.png')).then(Boolean)`), true);
});

// ── 1.1.0 S2: Commit author under Bell ──
test('S2: Commit author is the last field of Bell, with its hint and a red line under it for a refusal', () => {
  const bell = T.SECTIONS.find((x) => x[0] === 'bell')[3];
  assert.deepEqual(plain(bell.map((f) => f[0])), ['bell', 'bellEveryMin', 'commitAuthor']);
  const html = S.view({});
  const sec = html.slice(html.indexOf('id="settings-bell"'), html.indexOf('id="settings-offline"'));
  assert.match(sec, /<label for="os-commitAuthor">Commit author<\/label><div class="oin"><input type="text" id="os-commitAuthor" data-oskey="commitAuthor" value="orch &lt;orch@noreply.invalid&gt;"/);
  assert.match(sec, /<small>Used when a repository has no git email of its own\.<\/small><small class="orule" data-osrefused="commitAuthor" role="status"><\/small>/);
  assert.ok(sec.indexOf('os-bellEveryMin') < sec.indexOf('os-commitAuthor'), 'under Bell');
  assert.doesNotMatch(sec, /maxlength/, 'a 201-character value can be typed, and the engine refuses it');
});

/** A field of the page, as save() and setStatus() touch it. */
function fieldRoot(key) {
  const el = (cls = '') => ({ className: cls, textContent: '', value: '', disabled: false, classList: { set: new Set(), toggle(c, on) { if (on) this.set.add(c); else this.set.delete(c); }, contains(c) { return this.set.has(c); } } });
  const parts = { [`[data-osst="${key}"]`]: el('ost'), [`[data-osrefused="${key}"]`]: el('orule'), [`[data-oskey="${key}"]`]: el() };
  return { parts, querySelector: (q) => parts[q] ?? null };
}

test('S2: each refused commit author shows the engine\'s text in red under the field, and the old value stays', async () => {
  const RULE = 'Commit author must look like: Name <email>';
  const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout, calls: [] });
  ctx.fetch = async (url, o) => { const b = JSON.parse(o.body); ctx.calls.push(b); const ok = b.args.value === '' || (/^[^<>]{1,100} <[^\s@<>]+@[^\s@<>]+>$/.test(b.args.value) && b.args.value.length <= 200); return { ok, json: async () => (ok ? { result: { value: b.args.value || 'orch <orch@noreply.invalid>' } } : { error: RULE }) }; };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8'), ctx);
  const t = ctx.orchSettings._t;
  const stored = 'orch <orch@noreply.invalid>';
  const page = { offline: false, data: { orch: { settings: { commitAuthor: stored } } } };
  for (const bad of ['orch', '<a@b>', 'orch <ab>', `${'n'.repeat(192)} <a@b.cd>`]) {
    const root = fieldRoot('commitAuthor');
    root.parts['[data-oskey="commitAuthor"]'].value = bad;
    await t.save(root, page, 'commitAuthor', bad);
    const under = root.parts['[data-osrefused="commitAuthor"]'];
    assert.equal(under.textContent, RULE, bad);
    assert.equal(root.parts['[data-osst="commitAuthor"]'].textContent, '', 'the text is under the field, not beside it');
    assert.ok(root.parts['[data-oskey="commitAuthor"]'].classList.contains('bad'), 'the field is marked red');
    assert.equal(root.parts['[data-oskey="commitAuthor"]'].value, bad, 'what was typed stays, to be fixed');
    assert.equal(!('commitAuthor' in t.st.shown) || t.st.shown.commitAuthor === stored, true, 'the stored value is still the old one');
  }
  assert.equal(`${'n'.repeat(192)} <a@b.cd>`.length, 201);
  assert.equal(ctx.calls.length, 4);
  const root = fieldRoot('commitAuthor');
  await t.save(root, page, 'commitAuthor', 'Alpha Dev <dev@example.com>');
  assert.equal(root.parts['[data-osrefused="commitAuthor"]'].textContent, '', 'a good value clears the red line');
  assert.equal(root.parts['[data-osst="commitAuthor"]'].textContent, 'Saved');
  const empty = fieldRoot('commitAuthor');
  await t.save(empty, page, 'commitAuthor', '');
  assert.equal(empty.parts['[data-oskey="commitAuthor"]'].value, 'orch <orch@noreply.invalid>', "'' sets the default again, and the field shows it");
  const css = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
  assert.match(css, /\.oset \.ofl small\.orule \{ color: var\(--bad\); \}/, 'the line under is red');
});

// ── 1.2.1 F1: a Page and a TSVG video page the lightbox read online are saved, counted and answered offline ──
// web/files.js reads the file through the page (the frame's own request never reaches the service worker), so the
// read is an ordinary /file/ or /media/ GET: saved as media when it passes online, its bytes in the 500 MB total.
async function swFetch(env, url) {
  const waits = [];
  let answer = null;
  env.on.fetch({ request: new Request(`https://localhost${url}`), respondWith: (p) => { answer = p; }, waitUntil: (p) => waits.push(p) });
  const r = await answer;
  for (let i = 0; i < waits.length; i++) await waits[i]; // a wait may add another
  return r;
}
const basic = (body, type) => { const r = new Response(body, { status: 200, headers: { 'content-type': type } }); Object.defineProperty(r, 'type', { value: 'basic' }); return r; };

test('F1: story.html and q-sync.html read online are saved as media and open offline; one never read is "not saved"', async () => {
  const env = { idb: fakeIdb(), caches: fakeCaches(), estimate: 0 };
  const run = sw(env);
  const page = '<!doctype html><title>story</title><h1>A page</h1>';
  const video = `<!doctype html><script>player.el.focus()</script>${'v'.repeat(40 * 1024)}`;
  env.fetch = async (req) => { const u = new URL(req.url ?? req).pathname; if (u.endsWith('story.html')) return basic(page, 'text/html'); if (u.endsWith('q-sync.html')) return basic(video, 'text/html'); throw new Error('no'); };
  assert.equal(await (await swFetch(env, '/p/projA/file/story.html')).text(), page);
  assert.equal(await (await swFetch(env, '/p/projA/media/q-sync.html')).text(), video);
  const u = JSON.parse(JSON.stringify(await run('usage()')));
  assert.equal(u.mediaItems, 2, 'both kept as media');
  assert.equal(u.mediaBytes, new Blob([page]).size + new Blob([video]).size, 'their bytes count in the media total');
  // The engine goes away: the saved copies answer, whole; a page never read answers "not saved".
  env.fetch = async () => { throw new Error('offline'); };
  const off = await swFetch(env, '/p/projA/file/story.html');
  assert.equal(await off.text(), page);
  assert.equal(off.headers.get('x-orch-offline'), null);
  assert.equal(await (await swFetch(env, '/p/projA/media/q-sync.html')).text(), video);
  const never = await swFetch(env, '/p/projA/file/never.html');
  assert.equal(never.headers.get('x-orch-offline'), 'not-saved', 'web/files.js reads this mark and shows "Not saved on this device"');
  // Clear saved media takes them too, and the total comes down by their bytes.
  const after = JSON.parse(JSON.stringify(await run('clearMedia().then(usage)')));
  assert.equal(after.mediaItems, 0);
  assert.equal(after.mediaBytes, 0);
});

// ── 1.2.1 C1, C2, C7, D6: the type, radius and motion scale, and the 820 px rule ──
// Sizes 12/13/14/16/20 px; radii 6/10/14 px or 50% (0 only for a box that fills the screen); only transform and
// opacity move (colour changes may fade in 120 to 150 ms); the drawer is max-width 819.98px, so 820 px is desktop.
function scaleFaults(css) {
  const bad = [];
  for (const m of css.matchAll(/font-size: *([^;}]*)/g)) if (!/^(12|13|14|16|20)px$/.test(m[1].trim())) bad.push(`font-size ${m[1]}`);
  for (const m of css.matchAll(/border-radius: *([^;}]*)/g)) for (const v of m[1].trim().split(/\s+/)) if (!/^(6px|10px|14px|50%|0)$/.test(v)) bad.push(`radius ${m[1]}`);
  for (const m of css.matchAll(/transition: *([^;}]*)/g)) for (const part of m[1].split(',')) {
    const prop = part.trim().split(/\s+/)[0];
    const ms = (part.match(/(\d*\.?\d+)(m?s)\b/) ?? []);
    const dur = ms[2] === 's' ? Number(ms[1]) * 1000 : Number(ms[1]);
    if (!['transform', 'opacity', 'background-color', 'border-color', 'color'].includes(prop)) bad.push(`transition ${part.trim()}`);
    else if (!['transform', 'opacity'].includes(prop) && !(dur >= 120 && dur <= 150)) bad.push(`colour transition ${part.trim()}`);
  }
  for (const m of css.matchAll(/@keyframes[^{]*\{((?:[^{}]*\{[^}]*\})*)[^}]*\}/g)) if (/width|box-shadow|filter|height/.test(m[1])) bad.push(`keyframes ${m[0]}`);
  for (const m of css.matchAll(/@media \(max-width: *([\d.]+)px\)/g)) if (Number(m[1]) > 800 && Number(m[1]) < 900 && m[1] !== '819.98') bad.push(`media ${m[0]}`);
  if (/min-width: *82[01]px\)/.test(css)) bad.push('min-width 820/821 media');
  return bad;
}

test('C1 C2 C7 D6: web/settings.js styles are on the scale; the drawer rule is the shared 819.98 px', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
  const css = src.slice(src.indexOf('const CSS = `'), src.indexOf('`;', src.indexOf('const CSS = `')));
  assert.deepEqual(scaleFaults(css), []);
  assert.match(css, /@media \(max-width: 819\.98px\)/);
  assert.doesNotMatch(css, /999px/, 'no round pills');
  assert.match(css, /\.oset > h2 \{ font-size: 20px; \}/, 'C3: the page title is 20 px');
  // A failing case for the checker itself.
  assert.deepEqual(scaleFaults('a { font-size: 13.5px; border-radius: 999px; transition: width .3s, background .15s; } @media (max-width: 820px) {}').length, 5);
});

test('D2: every field of home Settings keeps the 2 px --accent ring; D1: 44 px targets under 820 px', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
  const css = src.slice(src.indexOf('const CSS = `'), src.indexOf('`;', src.indexOf('const CSS = `')));
  assert.doesNotMatch(css, /outline: *none/, 'no rule removes the ring');
  assert.match(css, /\.oset \.ofl input:focus-visible, \.oset \.ofl select:focus-visible \{ outline: 2px solid var\(--accent\); outline-offset: 2px; \}/);
  assert.doesNotMatch(css, /:focus[^-{]*\{[^}]*box-shadow/, 'no halo in place of the ring');
  const ph = css.slice(css.indexOf('@media (max-width: 819.98px)'));
  assert.match(ph, /\.oset \.onav a \{ min-height: 44px; min-width: 44px;/);
  assert.match(ph, /\.oset \.osw \{ height: 44px; \}/);
  assert.match(ph, /\.oset \.seg > \* \{ min-width: 44px; min-height: 44px; \}/, 'Voice > Speed 1x is 44 wide');
  assert.match(css, /\.oset \.osw \{ position: relative; width: 44px;/);
});

// ── 1.9.0 B6: Build cache limit, right after Shared build caches in Agents, with its own Save and the line under it ──
const CACHE = { none: 'Kept under this size, oldest files first. Not measured yet.', now: 'Kept under this size, oldest files first. Now 9.0 GB (measured 18:40).', offline: 'Needs orch to be running', old: 'Restart orch to set the build cache limit.', refused: 'buildCacheGB must be a whole number of GB from 1 to 500' };
const GB9 = 9000000000; // 9.0 GB as the engine counts it (10^9 bytes a GB)
const at1840 = new Date(2026, 11, 29, 18, 40, 12).toISOString();
// Settings payloads: 1.9.0 has buildCacheGB in orch.settings (20 keys) and top-level buildCache; 1.8.1 has neither.
const KEYS_181 = ['model', 'rndModel', 'permissionMode', 'maxAgents', 'maxDevs', 'runTimeoutMin', 'defaultAnswerMin', 'remarkBatchMin', 'buildCache', 'rndClones', 'tts', 'tsvgPlayer', 'whisperBin', 'whisperModel', 'ffmpegBin', 'bell', 'bellEveryMin', 'commitAuthor', 'ownerTests'];
const settings181 = () => Object.fromEntries(KEYS_181.map((k) => [k, T.valueOf({}, k) === '' ? null : T.valueOf({}, k)]));
const data190 = (buildCache, gb = 10) => ({ orch: { settings: { ...settings181(), buildCacheGB: gb } }, buildCache });

test('B6: the field sits right after Shared build caches: a number in GB, its own Save, the six no-autofill attributes', () => {
  const agents = T.SECTIONS.find((x) => x[0] === 'agents')[3].map((f) => f[0]);
  assert.equal(agents[agents.indexOf('buildCache') + 1], 'buildCacheGB');
  const html = S.view({});
  const sec = html.slice(html.indexOf('id="settings-agents"'), html.indexOf('id="settings-voice"'));
  assert.ok(sec.indexOf('data-oskey="buildCache"') < sec.indexOf('data-oskey="buildCacheGB"') && sec.indexOf('data-oskey="buildCacheGB"') < sec.indexOf('data-oskey="rndClones"'));
  const row = sec.slice(sec.indexOf('<label for="os-buildCacheGB">'), sec.indexOf('data-oskey="rndClones"'));
  assert.match(row, /^<label for="os-buildCacheGB">Build cache limit<\/label><div class="oin"><input type="number" inputmode="numeric" min="1" max="500" step="1" class="ocap" id="os-buildCacheGB" data-oskey="buildCacheGB" value="10" disabled name="search-os-buildCacheGB" /);
  for (const a of ['autocomplete="off"', 'autocorrect="off"', 'autocapitalize="off"', 'data-1p-ignore', 'data-lpignore="true"', 'data-form-type="other"']) assert.ok(row.slice(0, row.indexOf('>', row.indexOf('<input'))).includes(a), a);
  assert.match(row, /<span class="ounit">GB<\/span><button type="button" class="btn ocsave" data-ossave="buildCacheGB" disabled>Save<\/button>/);
  assert.match(row, /<small data-oscache="buildCacheGB" role="status">Restart orch to set the build cache limit\.<\/small><small class="orule" data-osrefused="buildCacheGB" role="status"><\/small>/);
  assert.equal(T.valueOf({}, 'buildCacheGB'), 10);
});

test('B6: the size reads as the engine log writes it: one decimal from 1 GB, whole MB from 1 MB, else whole KB', () => {
  // Decimal units, the engine's own (1 GB = 10^9 bytes): a 10 GB cap trimmed to 9 000 000 000 bytes reads 9.0 GB.
  assert.equal(T.cacheSize(9e9), '9.0 GB');
  assert.equal(T.cacheSize(40.1e9), '40.1 GB');
  assert.equal(T.cacheSize(1e9), '1.0 GB');
  assert.equal(T.cacheSize(1e9 - 1), '1000 MB');
  assert.equal(T.cacheSize(12e6), '12 MB');
  assert.equal(T.cacheSize(1e6), '1 MB');
  assert.equal(T.cacheSize(48e3), '48 KB');
  assert.equal(T.cacheSize(0), '0 KB');
});

test('B6: the page size is the engine log size (lib/cleanup.mjs fmtSize) for the same bytes', async () => {
  const { fmtSize } = await import('../lib/cleanup.mjs');
  for (const b of [9e9, 40.1e9, 1e9, 1e9 - 1, 12e6, 1e6, 48e3, 999, 0, 1024 ** 3, 9 * 1024 ** 3]) assert.equal(T.cacheSize(b), fmtSize(b), String(b));
});

test('B6: one line per state, in the table\'s order', () => {
  assert.equal(T.cacheLine({ data: data190(null) }), CACHE.none, 'before the first sweep');
  assert.equal(T.cacheLine({ data: data190(undefined) }), CACHE.none, 'no buildCache field at all on a 1.9.0 payload');
  assert.equal(T.cacheLine({ data: data190({ bytes: GB9, at: at1840 }) }), CACHE.now, 'after a sweep');
  assert.equal(T.cacheLine({ data: data190({ bytes: GB9, at: 'not a time' }) }), CACHE.none, 'a sweep with no readable time');
  assert.equal(T.cacheLine({ data: data190({ bytes: '9', at: at1840 }) }), CACHE.none, 'a size that is not a number');
  assert.equal(T.cacheLine({ offline: true, data: data190({ bytes: GB9, at: at1840 }) }), CACHE.offline, 'offline');
  assert.equal(T.cacheLine({ data: { orch: { settings: settings181() } } }), CACHE.old, 'a 1.8.1 engine');
  assert.equal(T.cacheLine({ offline: true, data: { orch: { settings: settings181() } } }), CACHE.offline, 'offline wins over an old engine');
  assert.equal(T.cacheLine({ data: { orch: {} } }), CACHE.old);
  assert.equal(T.cacheOld(data190(null).orch), false);
});

// A small DOM for the whole settings page: view() parsed into elements with data-* attributes, enough for bind().
function pageDom(html) {
  const els = [];
  const mk = (tag, attrs) => {
    const el = {
      tagName: tag.toUpperCase(), attrs, dataset: {}, hidden: 'hidden' in attrs, disabled: 'disabled' in attrs, value: attrs.value ?? '', textContent: '', className: attrs.class ?? '', isConnected: true,
      classList: { set: new Set((attrs.class ?? '').split(/\s+/).filter(Boolean)), toggle(c, on) { if (on ?? !this.set.has(c)) this.set.add(c); else this.set.delete(c); }, contains(c) { return this.set.has(c); }, add(c) { this.set.add(c); } },
      getAttribute: (n) => el.attrs[n] ?? null, setAttribute: (n, v) => { el.attrs[n] = String(v); },
      matches: (q) => q.split(',').some((one) => { const m = /^(\w+)?\[data-(\w+)\]$/.exec(one.trim()); return !!m && (!m[1] || m[1].toUpperCase() === el.tagName) && m[2] in el.dataset; }),
      closest: (q) => { const m = /^\[data-(\w+)\]$/.exec(q); return m && m[1] in el.dataset ? el : q === '.osw' && el.classList.contains('osw') ? el : null; },
    };
    for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) el.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
    return el;
  };
  for (const m of html.matchAll(/<(input|button|small|section|a|div|p|span|select)\b([^>]*)>/g)) {
    const attrs = {};
    for (const a of m[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]] = a[2] ?? '';
    els.push(mk(m[1], attrs));
  }
  const handlers = {};
  const find = (q) => {
    const m = /^\[data-([\w-]+)(?:="([^"]*)")?\]$/.exec(q);
    if (!m) return null;
    const k = m[1].replace(/-(\w)/g, (_, c) => c.toUpperCase());
    return els.find((e) => k in e.dataset && (m[2] === undefined || e.dataset[k] === m[2])) ?? null;
  };
  const box = { ...mk('div', { class: 'page oset' }), querySelector: find, querySelectorAll: (q) => { const m = /^\[data-([\w-]+)\]$/.exec(q); return m ? els.filter((e) => m[1] in e.dataset) : []; }, addEventListener: (t, f) => { handlers[t] = f; } };
  return { root: { querySelector: (q) => (q === '.oset' ? box : find(q)) }, box, find, els, fire: (t, target, extra = {}) => handlers[t]?.({ target, preventDefault() { this.prevented = true; }, ...extra }) };
}
function settingsPage(answer) {
  const calls = [];
  const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout, requestAnimationFrame: () => 0 });
  ctx.fetch = async (url, o) => { const b = JSON.parse(o.body); calls.push(b); const r = answer(b.args); return { ok: !r.error, json: async () => r }; };
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8'), ctx);
  const s = ctx.orchSettings;
  const dom = pageDom(s.view({}));
  const show = (c) => s.bind(dom.root, { put: () => {}, ...c });
  return { s, dom, calls, show, input: dom.find('[data-oskey="buildCacheGB"]'), save: dom.find('[data-ossave="buildCacheGB"]'), line: dom.find('[data-oscache="buildCacheGB"]'), err: dom.find('[data-osrefused="buildCacheGB"]') };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

test('B6: before the first sweep and after one, the page draws the line and the field is open', () => {
  const p = settingsPage(() => ({}));
  p.show({ data: data190(null) });
  assert.equal(p.line.textContent, CACHE.none);
  assert.equal(p.input.disabled, false);
  assert.equal(p.save.disabled, false);
  assert.equal(p.input.value, '10');
  p.show({ data: data190({ bytes: GB9, at: at1840 }, 12) });
  assert.equal(p.line.textContent, CACHE.now);
  assert.equal(p.input.value, '12', 'the stored value');
});

test('B6: Save sends settings.set buildCacheGB; Enter and leaving the field send nothing', async () => {
  const p = settingsPage((a) => ({ result: { value: Number(a.value) } }));
  p.show({ data: data190(null) });
  p.input.value = '20';
  const enter = { key: 'Enter' };
  p.dom.fire('keydown', p.input, enter);
  p.dom.fire('focusout', p.input);
  await tick();
  assert.equal(p.calls.length, 0, 'Enter and blur send nothing');
  p.dom.fire('click', p.save);
  await tick(); await tick();
  assert.deepEqual(plain(p.calls), [{ name: 'settings.set', args: { key: 'buildCacheGB', value: '20' } }]);
  assert.equal(p.dom.find('[data-osst="buildCacheGB"]').textContent, 'Saved');
  p.dom.fire('click', p.save);
  await tick();
  assert.equal(p.calls.length, 1, 'the same value again sends nothing');
});

test('B6: a refused value shows the B2 text in the field\'s error line; the old value stays', async () => {
  for (const bad of ['0', '501', '2.5', '']) {
    const p = settingsPage(() => ({ error: CACHE.refused }));
    p.show({ data: data190({ bytes: GB9, at: at1840 }) });
    p.input.value = bad;
    p.dom.fire('click', p.save);
    await tick(); await tick();
    assert.equal(p.calls.length, 1, bad);
    assert.equal(p.err.textContent, CACHE.refused, bad);
    assert.equal(p.dom.find('[data-osst="buildCacheGB"]').textContent, '', 'under the field, not beside it');
    assert.equal(p.input.value, '10', `${bad}: the old value is back in the field`);
    assert.ok(p.input.classList.contains('bad'));
    p.show({ data: data190({ bytes: GB9, at: at1840 }) });
    assert.equal(p.err.textContent, CACHE.refused, 'a redraw keeps the refusal');
    assert.equal(p.line.textContent, CACHE.now, 'the state line stays');
  }
});

test('B6: offline the field and its Save are disabled, the line says Needs orch to be running', () => {
  const p = settingsPage(() => ({}));
  p.show({ data: data190({ bytes: GB9, at: at1840 }) });
  p.show({ offline: true, data: data190({ bytes: GB9, at: at1840 }) });
  assert.equal(p.line.textContent, CACHE.offline);
  assert.equal(p.input.disabled, true);
  assert.equal(p.save.disabled, true);
  p.show({ data: data190({ bytes: GB9, at: at1840 }) });
  assert.equal(p.input.disabled, false, 'back online');
  assert.equal(p.line.textContent, CACHE.now);
});

test('B6: a 1.8.1 payload (no buildCacheGB, no buildCache) draws, the field is disabled with the old-engine text', async () => {
  const p = settingsPage(() => ({ result: { value: 1 } }));
  assert.doesNotThrow(() => p.show({ data: { orch: { settings: settings181() } } }));
  assert.equal(p.line.textContent, CACHE.old);
  assert.equal(p.input.disabled, true);
  assert.equal(p.save.disabled, true);
  assert.equal(p.input.value, '10');
  assert.equal(p.dom.find('[data-oskey="maxAgents"]').disabled, false, 'the other fields stay open');
  p.dom.fire('click', p.save);
  await tick();
  assert.equal(p.calls.length, 0, 'nothing is sent');
});

test('B6: 44 px tall with 16 px text under 820 px, the scale kept at 1440 px', () => {
  const src = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
  const css = src.slice(src.indexOf('const CSS = `'), src.indexOf('`;', src.indexOf('const CSS = `')));
  const ph = css.slice(css.indexOf('@media (max-width: 819.98px)'), css.indexOf('@media (max-width: 700px)'));
  assert.match(ph, /\.oset \.ofl input\[type=text\], \.oset \.ofl input\[type=number\], \.oset \.ofl select \{ min-height: 44px; \}/);
  assert.match(ph, /\.oset \.ofl input\.ocap \{ font-size: 16px; \}/);
  assert.match(ph, /\.oset \.ofl \.ocsave \{ min-height: 44px; min-width: 44px; \}/);
  // Desktop: the same box as the other number fields (14 px, 8em wide).
  const desk = css.slice(0, css.indexOf('@media'));
  assert.match(desk, /\.oset \.ofl input\[type=text\], \.oset \.ofl input\[type=number\], \.oset \.ofl select \{ font: inherit; font-size: 14px;/);
  assert.match(desk, /\.oset \.ofl \.ounit \{ color: var\(--text2\); font-size: 14px; \}/);
});

// ── 1.9.1 S1: buildCacheGB follows the owner rule; with the agent mark off the engine refuses it, so the page says so ──
const MARK_OFF_TEXT = 'Restart orch at normal priority to set the build cache limit.';
const OWNER_ONLY_TEXT = 'Only the owner can set the build cache limit, on the page or from their own terminal.';

test('S1 page: the line order is offline, an old engine, the agent mark off, then the sweep', () => {
  assert.equal(T.CACHE_TEXT.markOff, MARK_OFF_TEXT);
  assert.equal(T.cacheLine({ data: { ...data190({ bytes: GB9, at: at1840 }), markOff: true } }), MARK_OFF_TEXT);
  assert.equal(T.cacheLine({ data: { ...data190(null), markOff: true } }), MARK_OFF_TEXT, 'before the first sweep too');
  assert.equal(T.cacheLine({ offline: true, data: { ...data190(null), markOff: true } }), CACHE.offline, 'offline wins');
  assert.equal(T.cacheLine({ data: { orch: { settings: settings181() }, markOff: true } }), CACHE.old, 'a payload with no buildCacheGB keeps the 1.9.0 line');
  assert.equal(T.cacheLine({ data: { ...data190(null), markOff: false } }), CACHE.none, 'markOff false is the 1.9.0 page');
  assert.equal(T.cacheRo({ ...data190(null), markOff: true }), true);
  assert.equal(T.cacheRo(data190(null)), false);
});

test('S1 page: markOff true disables the field and its Save with the restart line; the value stays; nothing is sent', async () => {
  const p = settingsPage(() => ({ result: { value: 1 } }));
  p.show({ data: data190({ bytes: GB9, at: at1840 }, 12) });
  assert.equal(p.input.disabled, false);
  p.show({ data: { ...data190({ bytes: GB9, at: at1840 }, 12), markOff: true } });
  assert.equal(p.line.textContent, MARK_OFF_TEXT);
  assert.equal(p.input.disabled, true);
  assert.equal(p.save.disabled, true);
  assert.equal(p.input.value, '12', 'the stored value is kept');
  assert.equal(p.dom.find('[data-oskey="maxAgents"]').disabled, false, 'the other fields stay open');
  p.dom.fire('click', p.save);
  await tick();
  assert.equal(p.calls.length, 0, 'nothing is sent');
  p.show({ data: data190({ bytes: GB9, at: at1840 }, 12) });
  assert.equal(p.input.disabled, false, 'a payload without markOff opens it again');
  assert.equal(p.line.textContent, CACHE.now);
});

test('S1 page: the owner-rule refusal shows its text in the field\'s error line and the old value stays', async () => {
  for (const text of [OWNER_ONLY_TEXT, MARK_OFF_TEXT]) {
    const p = settingsPage(() => ({ error: text, exact: true }));
    p.show({ data: data190({ bytes: GB9, at: at1840 }) });
    p.input.value = '1';
    p.dom.fire('click', p.save);
    await tick(); await tick();
    assert.equal(p.calls.length, 1);
    assert.equal(p.err.textContent, text);
    assert.equal(p.input.value, '10', 'the old value is back');
    assert.equal(p.dom.find('[data-osst="buildCacheGB"]').textContent, '', 'under the field, not beside it');
  }
});

// ── 1.10.0 S6: the owner rule for every orch-wide key on the page (flag settingsOwnerRule in home /api/state) ──
const OWNER_TEXT = 'Only the owner can change orch-wide settings, on the page or from their own terminal.';
const RULE_MARK_OFF = 'Restart orch at normal priority to change orch-wide settings.';
// A Voice section as web/app.js ttsBody draws it (provider cards, Try it, speed, a voice), cut by splitVoice.
const TTS_HTML = '<div class="tts"><h2 class="tight">Read aloud</h2><p class="muted">x</p><div class="provs" role="radiogroup"><button role="radio" aria-checked="true" class="prov on" data-ttsprov="browser"><b>Browser voice</b></button><button role="radio" aria-checked="false" class="prov" data-ttsprov="kokoro"><b>Kokoro</b></button></div>'
  + '<h3>Try it</h3><div class="card trysay"><div class="bt" data-say="tts-sample">Hi</div><div class="bm"><button class="say" data-sayid="tts-sample">Play</button></div></div>'
  + '<div class="row gap8 ttsbar"><h3 class="grow">Voice</h3><span class="faint small">Speed</span><div class="seg small"><button class="on" data-ttsrate="1">1x</button></div></div>'
  + '<div class="vgroup"><div class="vlist"><button class="vopt" data-ttsvoice="">The browser default</button></div></div></div>';
// The whole page in the small DOM, from a given web/settings.js source; ctx.put is recorded per element.
function rulePage(src, answer, viewCtx = {}) {
  const calls = [];
  const puts = new Map();
  const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout, requestAnimationFrame: () => 0 });
  ctx.fetch = async (url, o) => { const b = JSON.parse(o.body); calls.push(b); const r = await answer(b.args); return { ok: !r.error, json: async () => r }; };
  vm.runInContext(src, ctx);
  const s = ctx.orchSettings;
  const html = s.view(viewCtx);
  const dom = pageDom(html);
  let n = 0;
  const show = (c) => s.bind(dom.root, { put: (el, h) => { el.__k ??= `put${n++}`; puts.set(el.__k, h); }, voiceSection: () => TTS_HTML, ...c });
  // Everything a person sees or uses: per element its tag, data-*, disabled, value, text, hidden, classes, checked.
  const state = () => JSON.stringify({ els: dom.els.map((e) => [e.tagName, e.dataset, e.disabled, e.value, e.textContent, e.hidden, [...e.classList.set].sort(), e.attrs['aria-checked'] ?? null]), puts: [...puts] });
  return { s, T: s._t, html, dom, calls, show, state, puts, f: (k) => dom.find(`[data-oskey="${k}"]`) };
}
const SRC = fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8');
const sha = (x) => crypto.createHash('sha256').update(x).digest('hex');
const data191 = (extra = {}) => ({ ...data190({ bytes: GB9, at: at1840 }), ...extra, orch: { settings: { ...data190(null).orch.settings, model: 'sonnet', maxDevs: 3 } } });
const ORCH_FIELDS = () => T.FIELDS.map((f) => f[0]);
// What web/settings.js draws without settingsOwnerRule (updated when provider was added to Agents).
const V191 = {
  view: 'a24f95746008ea9978455cad70c22ce0582e7ed1e0d1899d750a034d1f61bdfa',
  markOff: '8f4c90458d2d0e933dd1eff5ece6e3e988063aa94a9c1211b55f6fe78b9a9d4a',
  markOn: 'b1a6bb69c4706ac5a4c8cfcfeef0f08a9d8dfb79bb73f32bf6d8452525f56dd2',
};

test('S6 state 1: without settingsOwnerRule the page is 1.9.1 byte for byte (skeleton, fields, lines, voice)', () => {
  const run = (data) => { const p = rulePage(SRC, () => ({}), { data }); p.show({ data }); return p; };
  const off = run(data191({ markOff: true }));
  if (process.env.HS_PRINT) console.log(JSON.stringify({ view: sha(off.html), markOff: sha(off.state()), markOn: sha(run(data191()).state()) }));
  assert.equal(sha(off.html), V191.view, 'the skeleton');
  assert.equal(sha(off.state()), V191.markOff, 'markOff without the flag: only Build cache limit is read only, as 1.9.1');
  assert.equal(sha(run(data191()).state()), V191.markOn);
  assert.equal(off.f('model').disabled, false);
  assert.equal(off.f('buildCacheGB').disabled, true);
  assert.equal(off.dom.find('[data-osmark]'), null, 'no mark-off line');
  assert.equal(sha(rulePage(SRC, () => ({}), { data: data191({ settingsOwnerRule: false, markOff: true }) }).html), V191.view, 'a flag that is not true is no flag');
});

test('S6 state 2: flag and mark on: every field open, no line, a field saves', async () => {
  const data = data191({ settingsOwnerRule: true });
  const p = rulePage(SRC, (a) => ({ result: { value: a.value } }), { data });
  p.show({ data });
  for (const k of ORCH_FIELDS()) assert.equal(p.f(k).disabled, false, k);
  assert.equal(p.dom.find('[data-ossave="buildCacheGB"]').disabled, false);
  const marks = p.dom.els.filter((e) => 'osmark' in e.dataset);
  assert.deepEqual(marks.map((e) => e.dataset.osmark), ['agents', 'voice', 'voice-notes', 'bell'], 'one line place per section with orch-wide fields');
  for (const m of marks) assert.equal(m.textContent, '', m.dataset.osmark);
  assert.doesNotMatch([...p.puts.values()].join(''), /<button disabled/, 'the read-aloud buttons stay open');
  p.f('model').value = 'haiku';
  p.dom.fire('focusout', p.f('model'));
  await tick(); await tick();
  assert.deepEqual(plain(p.calls), [{ name: 'settings.set', args: { key: 'model', value: 'haiku' } }]);
  assert.equal(p.dom.find('[data-osst="model"]').textContent, 'Saved');
});

test('S6 state 3: flag and markOff: every orch-wide field and Save read only with its value, the exact line under each head', async () => {
  const data = data191({ settingsOwnerRule: true, markOff: true });
  const p = rulePage(SRC, () => ({ result: {} }), { data });
  p.show({ data });
  for (const k of ORCH_FIELDS()) assert.equal(p.f(k).disabled, true, k);
  assert.equal(p.dom.find('[data-ossave="buildCacheGB"]').disabled, true, 'Save');
  assert.equal(p.dom.find('[data-otsw]'), null, 'the runner card draws with otHtml through put');
  assert.match([...p.puts.values()].join(''), /data-otsw aria-checked="false" aria-label="Owner-test runner" disabled/, 'the Owner-test switch is read only');
  assert.equal(p.f('model').value, 'sonnet', 'the stored value is kept');
  assert.equal(p.f('maxDevs').value, '3');
  assert.equal(p.f('commitAuthor').value, 'orch <orch@noreply.invalid>');
  for (const id of ['agents', 'voice', 'voice-notes', 'bell']) assert.equal(p.dom.find(`[data-osmark="${id}"]`).textContent, RULE_MARK_OFF, id);
  assert.equal(p.T.OWNER_TEXT.markOff, RULE_MARK_OFF);
  assert.equal(p.T.OWNER_TEXT.owner, OWNER_TEXT);
  assert.equal(p.dom.find('[data-oscache="buildCacheGB"]').textContent, MARK_OFF_TEXT, 'Build cache limit keeps its own line');
  assert.equal(p.dom.find('[data-otstate]').textContent, 'Restart orch at normal priority to use the owner-test runner.', 'the Owner-test runner keeps its own line');
  assert.equal(p.dom.find('[data-osoff]').hidden, true, 'not the offline line');
  // The read-aloud choices save the orch-wide tts: read only too; Play (not a setting) stays.
  const voice = [...p.puts.values()].join('');
  assert.equal((voice.match(/<button disabled [^>]*data-tts(prov|rate|voice)=/g) ?? []).length, 4);
  assert.doesNotMatch(voice, /<button disabled class="say"/);
  // Nothing can be sent.
  p.dom.fire('click', p.dom.find('[data-ossave="buildCacheGB"]'));
  p.dom.fire('click', p.f('bell'));
  p.dom.fire('focusout', p.f('model'));
  await tick();
  assert.equal(p.calls.length, 0);
  // The mark comes back (the owner restarted at normal priority): all open, the lines go.
  const on = data191({ settingsOwnerRule: true });
  p.show({ data: on });
  for (const k of ORCH_FIELDS()) assert.equal(p.f(k).disabled, false, k);
  assert.equal(p.dom.find('[data-osmark="agents"]').textContent, '');
});

test('S6 state 4: a refusal for who sent it shows its text in the field\'s error line and puts the old value back', async () => {
  for (const [k, typed, old] of [['model', 'haiku', 'sonnet'], ['maxDevs', '2', '3'], ['commitAuthor', 'A <a@b.invalid>', 'orch <orch@noreply.invalid>'], ['bellEveryMin', '30', '60']]) {
    const data = data191({ settingsOwnerRule: true });
    const p = rulePage(SRC, () => ({ error: OWNER_TEXT }), { data });
    p.show({ data });
    p.f(k).value = typed;
    p.dom.fire('focusout', p.f(k));
    await tick(); await tick();
    assert.equal(p.calls.length, 1, k);
    assert.equal(p.dom.find(`[data-osrefused="${k}"]`).textContent, OWNER_TEXT, `${k}: under the field`);
    assert.equal(p.dom.find(`[data-osst="${k}"]`).textContent, '', `${k}: not beside it`);
    assert.equal(p.f(k).value, old, `${k}: the old value is back`);
    p.show({ data });
    assert.equal(p.dom.find(`[data-osrefused="${k}"]`).textContent, OWNER_TEXT, `${k}: a redraw keeps it`);
  }
  // A switch too, and the mark-off refusal (an engine that turned the mark off after the page drew).
  const data = data191({ settingsOwnerRule: true });
  const p = rulePage(SRC, () => ({ error: RULE_MARK_OFF }), { data });
  p.show({ data });
  p.dom.fire('click', p.f('bell'));
  await tick(); await tick();
  assert.equal(p.dom.find('[data-osrefused="bell"]').textContent, RULE_MARK_OFF);
  assert.equal(p.f('bell').attrs['aria-checked'], 'true', 'the switch shows the stored side');
  // A value refusal keeps what was typed, to be fixed (1.9.1).
  const q = rulePage(SRC, () => ({ error: 'Between 1 and 16. Not saved.' }), { data });
  q.show({ data });
  q.f('maxDevs').value = '99';
  q.dom.fire('focusout', q.f('maxDevs'));
  await tick(); await tick();
  assert.equal(q.f('maxDevs').value, '99');
  assert.equal(q.dom.find('[data-osrefused="maxDevs"]').textContent, 'Between 1 and 16. Not saved.');
  assert.equal(T.whoRefusal('Only the owner changes orch-wide settings.'), true, 'the token text is about who too');
  assert.equal(T.whoRefusal('Between 1 and 16. Not saved.'), false);
});

test('S6 state 4: an answer that lands after the lock never opens a locked field', async () => {
  for (const answer of [{ error: RULE_MARK_OFF }, { result: { value: 'haiku', also: { rndModel: '' } } }]) {
    const on = data191({ settingsOwnerRule: true });
    let release;
    const p = rulePage(SRC, () => new Promise((ok) => { release = () => ok(answer); }), { data: on });
    p.show({ data: on });
    p.f('model').value = 'haiku';
    p.dom.fire('focusout', p.f('model'));
    p.show({ data: data191({ settingsOwnerRule: true, markOff: true }) }); // the mark goes off while the save is out
    release();
    await tick(); await tick();
    for (const k of ['model', 'rndModel']) assert.equal(p.f(k).disabled, true, `${JSON.stringify(answer)}: ${k} stays read only`);
    if (answer.error) assert.equal(p.f('model').value, 'sonnet', 'the old value is back');
  }
});

test('S6 state 5: offline is as today: read only, Needs orch to be running, no mark-off line', () => {
  const data = data191({ settingsOwnerRule: true, markOff: true });
  const p = rulePage(SRC, () => ({}), { data });
  p.show({ data, offline: true });
  for (const k of ORCH_FIELDS()) assert.equal(p.f(k).disabled, true, k);
  assert.equal(p.dom.find('[data-osoff]').hidden, false);
  assert.equal(p.dom.find('[data-oscache="buildCacheGB"]').textContent, CACHE.offline);
  for (const id of ['agents', 'voice', 'voice-notes', 'bell']) assert.equal(p.dom.find(`[data-osmark="${id}"]`).textContent, '', id);
  assert.doesNotMatch([...p.puts.values()].join(''), /<button disabled/, 'web/app.js disables the read-aloud buttons offline itself');
  // The same with no flag (a 1.9.1 engine's saved payload).
  const q = rulePage(SRC, () => ({}), { data: data191({ markOff: true }) });
  q.show({ data: data191({ markOff: true }), offline: true });
  for (const k of ORCH_FIELDS()) assert.equal(q.f(k).disabled, true, k);
});

// ── 1.10.0 P1, P2: web/app.css rules for home (.oset) and project (.pform) Settings; measured in a browser too ──
test('P1: under 820 px every field of home and project Settings is 16 px; the desktop rules stay', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
  const at = css.indexOf('/* P1 (1.10.0)');
  assert.ok(at > 0);
  const blk = css.slice(css.indexOf('@media (max-width: 819.98px) {', at), css.indexOf('\n}', at));
  assert.match(blk, /body \.page\.oset \.ofl :is\(input, select, textarea\), body \.page\.oset :is\(input, select, textarea\),\s*body \.page\.pform \.fl :is\(input, select, textarea\), body \.page\.pform :is\(input, select, textarea\) \{ font-size: 16px; \}/);
  // It must outrank web/settings.js's own 14 px and 12 px rules (.oset .ofl input.path is 0,3,1): body adds an element.
  const css2 = SRC.slice(SRC.indexOf('const CSS = `'), SRC.indexOf('`;', SRC.indexOf('const CSS = `')));
  assert.match(css2, /\.oset \.ofl input\.path \{ font-family: var\(--mono\); font-size: 12px;/, 'the desktop path size is unchanged');
});

test('P2: a disabled button on home and project Settings has the disabled input\'s opacity and not-allowed', () => {
  const css = fs.readFileSync(path.join(ROOT, 'web/app.css'), 'utf8');
  assert.match(css, /input:disabled, textarea:disabled \{ opacity: \.55; \}/, 'the disabled input of today');
  assert.match(css, /\.oset button:disabled, \.oset button\[aria-disabled="true"\],\s*\.pform button:disabled:not\(:has\(\.qlock\)\), \.pform button\[aria-disabled="true"\]:not\(:has\(\.qlock\)\) \{ opacity: \.55; cursor: not-allowed; \}/);
  assert.match(css, /\.pform button\[aria-disabled="true"\]:has\(\.qlock\) \{ cursor: not-allowed; \}/, 'a mode card with its lock line keeps its colour fade');
  assert.match(SRC, /\.oset \.ofl input:disabled, \.oset \.ofl select:disabled, \.oset \.osw:disabled \{ opacity: \.55; cursor: not-allowed; \}/);
});
