// The 64 MB frame limit without a size header (1.2.2 F1). web/files.js reads a page or a TSVG video page through
// the page and frames it as srcdoc; a page over 64 MB opens by its address instead. The limit counts the bytes
// read, never the Content-Length header alone: a chunked answer, a copy web/sw.js answers (it drops the header)
// or a wrong header stops at 64 MB plus one part. files.js runs in a vm with a small DOM stand-in and the real
// fetch against a stand-in http server on 127.0.0.1; a counting reader sits between the answer and files.js.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import vm from 'node:vm';

const JS = fs.readFileSync(new URL('../web/files.js', import.meta.url), 'utf8');
const MB = 1048576;
const LIMIT = 64 * MB; // the document's number, written here as a literal
const PART = 64 * 1024;
const NOT_SAVED = 'Not saved on this device. Open it once online to keep it.';

// A stand-in element: innerHTML is kept as text; querySelector gives one stand-in per selector, and the framed
// file's iframe only while the html holds one.
function el(tag = 'div') {
  const kids = new Map();
  const attrs = new Map();
  const cls = new Set();
  let html = '';
  const e = {
    tagName: tag.toUpperCase(), src: '', srcdoc: undefined, textContent: '', title: '', href: '', isConnected: true, inert: false,
    get innerHTML() { return html; },
    set innerHTML(v) { html = String(v); kids.clear(); },
    classList: { add: (c) => cls.add(c), remove: (c) => cls.delete(c), toggle: (c, on) => (on ?? !cls.has(c)) ? cls.add(c) : cls.delete(c), contains: (c) => cls.has(c) },
    setAttribute: (k, v) => attrs.set(k, String(v)), getAttribute: (k) => attrs.get(k) ?? null, hasAttribute: (k) => attrs.has(k), removeAttribute: (k) => attrs.delete(k),
    addEventListener() {}, removeEventListener() {}, focus() {}, remove() { e.isConnected = false; }, insertAdjacentHTML(_, h) { html += h; },
    querySelector(sel) {
      if (sel === 'iframe[data-frame]' && !/<iframe[^>]*data-frame/.test(html)) return null;
      if (!kids.has(sel)) kids.set(sel, el(sel.startsWith('iframe') ? 'iframe' : 'div'));
      return kids.get(sel);
    },
    querySelectorAll: () => [],
  };
  return e;
}

// files.js in a vm. fetchImpl answers; every byte it gives files.js is counted per read (bytes, biggest part).
function load(fetchImpl) {
  const count = { bytes: 0, part: 0, done: false, cancelled: false };
  const wrap = async (url, o) => {
    const r = await fetchImpl(url, o);
    const body = r.body && {
      getReader() {
        const rd = r.body.getReader();
        return {
          async read() { const x = await rd.read(); if (x.done) count.done = true; else { count.bytes += x.value.byteLength; count.part = Math.max(count.part, x.value.byteLength); } return x; },
          cancel(why) { count.cancelled = true; return rd.cancel(why); },
        };
      },
      cancel(why) { count.cancelled = true; return r.body.cancel(why); },
    };
    return { ok: r.ok, status: r.status, headers: r.headers, body, text: () => r.text() };
  };
  const body = el('body');
  body.children = [];
  body.append = (c) => body.children.push(c);
  const document = { body, activeElement: null, createElement: (t) => el(t), querySelectorAll: () => [] };
  const window = {};
  const ctx = vm.createContext({
    window, document, console, URL, TextDecoder, AbortController, setTimeout, clearTimeout, Date,
    location: { pathname: '/p/projA/', origin: base, href: `${base}/p/projA/` },
    history: { state: null, pushState() {}, back() {} },
    requestAnimationFrame: () => 0, addEventListener() {}, removeEventListener() {}, fetch: wrap,
  });
  ctx.globalThis = ctx;
  vm.runInContext(JS, ctx);
  return { F: window.orchFiles, count, body };
}

// Open one page in the lightbox and wait until its frame has a srcdoc or an address, or the stage says Not saved.
async function openPage(F, body, url, online = true) {
  F.bind(null, { online: () => online, saved: async () => true });
  F.open([{ name: 'story.html', url, bytes: 10, kind: 'page' }], 0, {});
  const stage = body.children.at(-1).querySelector('.oflb-stage');
  const end = Date.now() + 20000;
  for (;;) {
    const fr = stage.querySelector('iframe[data-frame]');
    if (fr && (fr.srcdoc !== undefined || fr.src)) return { srcdoc: fr.srcdoc, src: fr.src, stage: stage.innerHTML };
    if (stage.innerHTML.includes('Not saved')) return { stage: stage.innerHTML };
    if (Date.now() > end) throw new Error('the lightbox never settled');
    await new Promise((r) => setTimeout(r, 5));
  }
}

// The stand-in server: /chunked/<MB> answers that many MB in 64 KB parts with no Content-Length.
let server, base;
before(async () => {
  server = http.createServer((req, res) => {
    const m = req.url.match(/^\/chunked\/(\d+)$/);
    if (!m) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html' }); // no content-length: node sends it chunked
    const part = Buffer.alloc(PART, 0x61);
    part.write('<!doctype html><html><head><title>t</title></head><body>');
    let left = Number(m[1]) * MB;
    const pump = () => {
      while (left > 0) {
        const n = Math.min(PART, left);
        left -= n;
        if (!res.write(n === PART ? part : part.subarray(0, n))) return res.once('drain', pump);
      }
      res.end();
    };
    res.on('close', () => { left = 0; });
    pump();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('F1: 70 MB chunked, no Content-Length: the read stops by 64 MB plus one part and the page opens by its address', async () => {
  const { F, count, body } = load(fetch);
  const r = await openPage(F, body, `${base}/chunked/70`);
  assert.equal(r.src, `${base}/chunked/70`, 'opened by its address');
  assert.equal(r.srcdoc, undefined, 'never framed as srcdoc');
  assert.ok(count.bytes > LIMIT, `read past the limit before it stopped (${count.bytes})`);
  assert.ok(count.bytes <= LIMIT + count.part, `read ${count.bytes} bytes, more than 64 MB plus one part`);
  assert.equal(count.done, false, 'the read stopped before the end of the answer');
  assert.equal(count.cancelled, true, 'the rest is cancelled');
});

test('F1: 1 MB chunked, no Content-Length: opens as before, as srcdoc with its <base>', async () => {
  const { F, count, body } = load(fetch);
  const r = await openPage(F, body, `${base}/chunked/1`);
  assert.equal(r.src, '', 'not opened by its address');
  assert.equal(r.srcdoc.length, MB + `<base href="${base}/chunked/1">`.length + r.srcdoc.match(/<script>[\s\S]*?<\/script>/)[0].length);
  assert.match(r.srcdoc, new RegExp(`^<!doctype html><html><head><base href="${base}/chunked/1"><script>`));
  assert.equal(count.bytes, MB);
  assert.equal(count.done, true);
});

// A copy answered with a header that is wrong (a small Content-Length over a 70 MB body), as a service worker or a
// proxy can: a real http client would stop at the header, so this answer comes from a stand-in fetch.
function bigAnswer(headers) {
  const made = { bytes: 0 };
  const part = new Uint8Array(PART).fill(0x61);
  let left = 70 * MB;
  const stream = new ReadableStream({
    pull(c) { if (left <= 0) return c.close(); const n = Math.min(PART, left); left -= n; made.bytes += n; c.enqueue(part.slice(0, n)); },
  });
  return { made, fetch: async () => new Response(stream, { status: 200, headers }) };
}

test('F1: a wrong small Content-Length over a 70 MB body also stops by 64 MB plus one part', async () => {
  const a = bigAnswer({ 'content-type': 'text/html', 'content-length': '1000' });
  const { F, count, body } = load(a.fetch);
  const r = await openPage(F, body, '/p/projA/file/story.html');
  assert.equal(r.src, '/p/projA/file/story.html');
  assert.ok(count.bytes <= LIMIT + count.part, `read ${count.bytes}`);
  assert.ok(a.made.bytes <= LIMIT + 2 * PART, `the answer made ${a.made.bytes} bytes: reading went on after the stop`);
  assert.equal(count.done, false);
});

test('F1: a Content-Length over 64 MB still refuses before reading a byte', async () => {
  const a = bigAnswer({ 'content-type': 'text/html', 'content-length': String(70 * MB) });
  const { F, count, body } = load(a.fetch);
  const r = await openPage(F, body, '/p/projA/file/story.html');
  assert.equal(r.src, '/p/projA/file/story.html');
  assert.equal(count.bytes, 0);
});

test('F1: offline, a saved copy over 64 MB with no header shows the Not saved text', async () => {
  const a = bigAnswer({ 'content-type': 'text/html' }); // web/sw.js answers its copy without content-length
  const { F, count, body } = load(a.fetch);
  const r = await openPage(F, body, '/p/projA/file/story.html', false);
  assert.ok(r.stage.includes(`<p>${NOT_SAVED}</p>`), r.stage);
  assert.equal(r.src, undefined, 'no frame left to open by its address offline');
  assert.ok(count.bytes <= LIMIT + count.part);
});

test('F1: offline, the service worker mark for no copy shows the Not saved text', async () => {
  const { F, body } = load(async () => new Response('', { status: 504, headers: { 'x-orch-offline': 'not-saved' } }));
  const r = await openPage(F, body, '/p/projA/file/story.html', false);
  assert.ok(r.stage.includes(`<p>${NOT_SAVED}</p>`), r.stage);
});
