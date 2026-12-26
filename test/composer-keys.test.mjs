// 1.3.0 S2 (C65): no key sends, in any box. Enter, Shift+Enter, Cmd+Enter and Ctrl+Enter are new lines in every
// message box, on a desktop and on a phone; Enter while an input method composes only ends the composition. In a
// one-line answer field (the form's Other..., the R&D Reject reason) Enter does nothing; only the field's own button
// sends. Not sending, so unchanged: the switcher filter (Enter opens the first match) and Settings (Enter saves).
// Replaces the 1.2.1 B1 key rule (Enter sent on a desktop, Cmd/Ctrl+Enter everywhere). The listeners are read out of
// web/app.js and run in a vm with a small stand-in document (no browser in npm test).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const APP = fs.readFileSync(path.join(WEB, 'app.js'), 'utf8');
const LEADMSG = fs.readFileSync(path.join(WEB, 'leadmsg.js'), 'utf8');
const SETTINGS = fs.readFileSync(path.join(WEB, 'settings.js'), 'utf8');

function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  throw new Error(`no ${name} in web/app.js`);
}
/** A listener of web/app.js, from its first line to its closing `});` (or `}, true);`). */
function listener(first) {
  const at = APP.indexOf(first);
  assert.ok(at > 0, first);
  const end = APP.slice(at).search(/\n\}(, true)?\);\n/);
  return APP.slice(at, at + end).concat(APP.slice(at + end).match(/^\n\}(, true)?\);/)[0]);
}

/** Every box where the owner writes a message or an answer: [what, element, one-line]. */
const el = (id, cls = '', attrs = {}) => ({ id, tagName: 'TEXTAREA', selectionStart: 5, selectionEnd: 5, setRangeText(t, a, b) { this.value = this.value.slice(0, a) + t + this.value.slice(b); }, dispatchEvent() { this.inputs = (this.inputs ?? 0) + 1; }, classList: { contains: (c) => cls.split(' ').includes(c) }, value: 'hello', dataset: {}, matches: (sel) => sel.split(',').map((x) => x.trim()).some((x) => (x === '[data-other]' ? 'other' in attrs : x === '.lm-why' ? cls.split(' ').includes('lm-why') : false)), closest: () => null, ...attrs });
const BOXES = () => [
  ['Lead room composer', el('chatText'), false],
  ['R&D composer', el('chatText'), false],
  ['form "Add a note (optional)"', el('note-Q1', 'qnote'), false],
  ['form "Other..."', el('oth-Q1-a', 'qother', { other: 'Q1', tagName: 'INPUT' }), true],
  ['R&D approval Edit text', el('lm-t-RM3', 'lm-field'), false],
  ['R&D Reject reason', el('lm-r-RM3', 'lm-field lm-why'), true],
];

/** The page at one width: its keydown listener, Send's clicks and composeSend's calls counted. */
function page(width) {
  const listeners = [];
  const sends = [];
  const ctx = {
    ui: { drawer: null, attach: [], sendMenu: false },
    Event: class { constructor(t) { this.type = t; } },
    matchMedia: (q) => ({ matches: /max-width: 819\.98px/.test(q) ? width < 820 : false }),
    closeDrawer: () => {},
    sendMenuKey: () => {},
    composeSend: () => sends.push('composeSend'),
    $: (s) => (s === '#sendBtn' ? { click: () => sends.push('click') } : null),
    document: { addEventListener: (type, fn) => listeners.push([type, fn]) },
  };
  vm.createContext(ctx);
  vm.runInContext([pick('ONE_LINE'), listener("document.addEventListener('keydown', (e) => {\n  if (e.key === 'Escape' && ui.drawer)"), pick('sendMenuKey')].join('\n'), ctx);
  ctx.sendMenuKey = () => {};
  const fns = listeners.filter(([t]) => t === 'keydown').map(([, f]) => f);
  const press = (target, k = {}) => {
    let prevented = false;
    const e = { key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 13, ...k, target, preventDefault: () => { prevented = true; } };
    for (const f of fns) f(e);
    return prevented;
  };
  return { sends, press };
}

const KEYS = [
  ['Enter', {}],
  ['Shift+Enter', { shiftKey: true }],
  ['Cmd+Enter', { metaKey: true }],
  ['Ctrl+Enter', { ctrlKey: true }],
  ['Alt+Enter', { altKey: true }],
  ['Enter while composing', { isComposing: true }],
  ['Enter while composing (keyCode 229)', { keyCode: 229 }],
  ['Cmd+Enter while composing', { metaKey: true, isComposing: true }],
];

test('S2: Enter, Shift+Enter, Cmd+Enter, Ctrl+Enter and IME Enter in every message box, 1440 and 390 px: 0 sends', () => {
  for (const width of [1440, 390]) {
    for (const [what, box, oneLine] of BOXES()) {
      for (const [key, k] of KEYS) {
        const p = page(width);
        const prevented = p.press(box, k);
        assert.deepEqual(p.sends, [], `${key} in the ${what} at ${width}: nothing sent`);
        const composing = !!k.isComposing || k.keyCode === 229;
        const cmd = !!(k.metaKey || k.ctrlKey) && !composing;
        // a box with lines keeps its new line (Cmd/Ctrl+Enter: the page adds it, the browser does not); a one-line field
        // drops Enter (but never an input method's own Enter)
        assert.equal(prevented, (oneLine || cmd) && !composing, `${key} in the ${what} at ${width}: ${oneLine ? 'no new line' : 'a new line'}`);
        if (cmd && !oneLine) assert.equal(box.value, 'hello\n', `${key} in the ${what}: a new line at the caret`);
        box.value = 'hello';
      }
    }
  }
});

test('S2: no key sends anywhere in the code: the 1.2.1 key rule is gone, and Send is only a click', () => {
  assert.doesNotMatch(APP, /composeKey|desktopKeys/, 'the 1.2.1 rule (Enter sends on a desktop) is gone');
  assert.doesNotMatch(APP, /\$\('#sendBtn'\)\??\.click\(\)/, 'nothing clicks Send for a key');
  // the only callers of composeSend are the Send button's click and a voice note stopped by Send
  const calls = [...APP.matchAll(/composeSend\(\)/g)].map((m) => APP.slice(APP.lastIndexOf('\n', m.index) + 1, APP.indexOf('\n', m.index)).trim()).filter((l) => !l.startsWith('async function'));
  assert.deepEqual(calls.sort(), ["if (t.id === 'sendBtn') return ui.sendBusy && !e.detail ? false : composeSend(); // Space or Enter on a busy Send: nothing, focus stays on Send", "return upload(a, blob).then(() => (r.send ? composeSend() : null));", "if (!r.keep || !chunks.length) { render(); return r.send ? composeSend() : null; } // nothing recorded: the text still goes"].sort());
  // web/leadmsg.js (Edit, Reject reason) listens to no key at all: its own buttons send
  assert.doesNotMatch(LEADMSG, /keydown|keyup|keypress/);
});

test('S2 and S1: sending keeps the focus in the box and empties it', () => {
  const send = pick('composeSend');
  assert.match(send, /box\.value = '';[\s\S]*n\?\.focus\(\{ preventScroll: true \}\);/);
});

test('S2: the switcher filter still opens the first match on Enter', () => {
  const listeners = [];
  const went = [];
  const first = { href: '/p/projb/' };
  const ctx = {
    ui: { swOpen: true },
    $: (s) => (s === '#switcher' ? { querySelector: (q) => (q === '.swlist .swrow' ? first : null), querySelectorAll: () => [] } : null),
    closeSwitcher: () => went.push('closed'),
    location: { set href(v) { went.push(v); } },
    document: { activeElement: null, addEventListener: (type, fn, cap) => listeners.push([type, fn, cap]) },
  };
  vm.createContext(ctx);
  vm.runInContext(listener("document.addEventListener('keydown', (e) => {\n  if (!ui.swOpen) return;"), ctx);
  const [, fn, cap] = listeners[0];
  assert.equal(cap, true, 'it listens first (capture), before the page');
  let prevented = false;
  fn({ key: 'Enter', target: { id: 'swFilter' }, preventDefault: () => { prevented = true; }, stopPropagation: () => {} });
  assert.deepEqual(went, ['closed', '/p/projb/']);
  assert.ok(prevented);
});

test('S2: a Settings field still saves on Enter', () => {
  assert.match(SETTINGS, /box\.addEventListener\('keydown', \(e\) => \{ if \(e\.key === 'Enter' && e\.target\.matches\?\.\('input\[data-oskey\]'\)\) \{ e\.preventDefault\(\); send\(e\.target\); \} \}\);/);
  // a project's Settings fields: Save is a button; Enter in a field is not a message and sends nothing
  assert.doesNotMatch(APP, /pf-[a-z-]+[^\n]*Enter[^\n]*cmd\('chat\.send'/);
});
