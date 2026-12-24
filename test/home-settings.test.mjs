// Home Settings (web/settings.js): the six sections, every field with its control and default, the Offline and
// Address lines. The page part (saving, "Saved" for 2 s, the red rule) is checked in a browser; the engine's rules
// are tested with lib/settings.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = path.resolve(import.meta.dirname, '..');
const load = () => { const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout }); vm.runInContext(fs.readFileSync(path.join(ROOT, 'web/settings.js'), 'utf8'), ctx); return ctx.orchSettings; };
const S = load();
const plain = (x) => JSON.parse(JSON.stringify(x)); // arrays from the vm context are of another realm
const T = S._t;

test('six sections in order, each with its anchor', () => {
  assert.deepEqual(plain(T.SECTIONS.map((s) => s[0])), ['agents', 'voice', 'voice-notes', 'bell', 'offline', 'address']);
  assert.deepEqual(plain(T.SECTIONS.map((s) => s[1])), ['Agents', 'Voice', 'Voice notes', 'Bell', 'Offline', 'Address']);
  const html = S.view({});
  assert.match(html, /<b>Settings<\/b> <span class="muted">for every project<\/span>/);
  let at = -1;
  for (const id of ['agents', 'voice', 'voice-notes', 'bell', 'offline', 'address']) {
    assert.match(html, new RegExp(`href="#/settings/${id}"`));
    const i = html.indexOf(`id="settings-${id}"`);
    assert.ok(i > at, `${id} after the one before`);
    at = i;
  }
});

test('every field of the table, with its label, control and default', () => {
  const want = [
    ['model', 'Model', 'text', 'opus'], ['rndModel', 'R&D model', 'text', ''], ['permissionMode', 'Permission mode', 'choice', 'bypassPermissions'],
    ['maxAgents', 'Agents at once', 'number', 8], ['maxDevs', 'Developers at once', 'number', 4], ['runTimeoutMin', 'Run limit, minutes', 'number', 120],
    ['defaultAnswerMin', 'Forms go on after, minutes', 'number', 20], ['remarkBatchMin', 'Remark batch, minutes', 'number', 30],
    ['buildCache', 'Shared build caches', 'switch', true], ['rndClones', 'R&D clones', 'text', '<repo>-rnd'],
    ['tsvgPlayer', 'TSVG player', 'path', ''], ['whisperBin', 'whisper', 'path', ''], ['whisperModel', 'whisper model', 'path', ''],
    ['ffmpegBin', 'ffmpeg', 'path', ''], ['bell', 'Ring when the owner is needed', 'switch', true], ['bellEveryMin', 'Ring again every, minutes', 'number', 60],
    ['commitAuthor', 'Commit author', 'text', 'orch <orch@noreply.invalid>'],
  ];
  assert.deepEqual(plain(T.FIELDS.map((f) => f.slice(0, 4))), want);
  const html = S.view({});
  for (const [k] of want) assert.match(html, new RegExp(`data-oskey="${k}"`), k);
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
    importScripts: () => {}, addEventListener: () => {}, fetch: async () => { throw new Error('offline'); },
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
