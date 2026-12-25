// 1.2.1 B1: the composer keys by device. Desktop (820 px and up, not touch-only): Enter sends, Shift+Enter is a new
// line; phone (under 820 px or touch-only): Enter and Shift+Enter are new lines; Cmd/Ctrl+Enter sends on both; Enter
// while an input method composes never sends. The functions and the key listener are read out of web/app.js and
// run in a vm with a small stand-in document (no browser in npm test).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const APP = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web', 'app.js'), 'utf8');

function pick(name) {
  const f = APP.match(new RegExp(`^(?:async )?function ${name}\\(`, 'm'));
  if (f) return APP.slice(f.index, APP.indexOf('\n}\n', f.index) + 2);
  const c = APP.match(new RegExp(`^const ${name} = .*;(?: \\/\\/.*)?$`, 'm'));
  if (c) return c[0];
  const m = APP.match(new RegExp(`^const ${name} = `, 'm'));
  if (m && /=> \{$/.test(APP.slice(m.index, APP.indexOf('\n', m.index)))) return APP.slice(m.index, APP.indexOf('\n};\n', m.index) + 3);
  throw new Error(`no ${name} in web/app.js`);
}
/** The page's own keydown listener (the one that closes the drawer and sends from the composer). */
function keyListener() {
  const at = APP.indexOf("document.addEventListener('keydown', (e) => {\n  if (e.key === 'Escape' && ui.drawer)");
  assert.ok(at > 0, 'the keydown listener of web/app.js');
  return APP.slice(at, APP.indexOf('\n});\n', at) + 4);
}

/** A matchMedia that answers the two queries the page asks, for a window of `width` px, touch-only or not. */
const media = (width, touch = false) => (q) => {
  if (q === '(max-width: 819.98px)') return { matches: width <= 819.98 };
  if (q === '(hover: none) and (pointer: coarse)') return { matches: touch };
  throw new Error(`unexpected query ${q}`);
};

/** The page at one size: the listener, a composer with text, and the Send button's clicks counted. */
function page(width, touch = false) {
  const listeners = [];
  const clicks = [];
  const chatText = { id: 'chatText', value: '', classList: { contains: () => false } };
  const ctx = {
    matchMedia: media(width, touch),
    ui: { drawer: null, attach: [] },
    closeDrawer: () => {},
    $: (s) => (s === '#sendBtn' ? { click: () => clicks.push(chatText.value) } : null),
    document: { addEventListener: (type, fn) => listeners.push([type, fn]) },
  };
  vm.createContext(ctx);
  vm.runInContext([pick('desktopKeys'), pick('composeKey'), keyListener()].join('\n'), ctx);
  const fn = listeners.find(([t]) => t === 'keydown')[1];
  const press = (text, k = {}) => {
    chatText.value = text;
    let prevented = false;
    fn({ key: 'Enter', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, isComposing: false, keyCode: 13, ...k, target: chatText, preventDefault: () => { prevented = true; } });
    return prevented;
  };
  return { ctx, clicks, press };
}

test('B1: the key table at 1440 (desktop) and at 390 and touch-only (phone)', () => {
  const rows = [
    // [what, keys, desktop sends, phone sends]
    ['Enter', {}, true, false],
    ['Shift+Enter', { shiftKey: true }, false, false],
    ['Cmd+Enter', { metaKey: true }, true, true],
    ['Ctrl+Enter', { ctrlKey: true }, true, true],
    ['Enter while composing', { isComposing: true }, false, false],
    ['Enter while composing (keyCode 229)', { keyCode: 229 }, false, false],
    ['Cmd+Enter while composing', { metaKey: true, isComposing: true }, false, false],
  ];
  for (const [what, k, desk, phone] of rows) {
    for (const [size, p, want] of [['1440', page(1440), desk], ['390', page(390), phone], ['1440 touch-only', page(1440, true), phone]]) {
      const prevented = p.press('hello', k);
      assert.deepEqual(p.clicks, want ? ['hello'] : [], `${what} at ${size}`);
      assert.equal(prevented, want, `${what} at ${size}: the new line is kept only when it does not send`);
    }
  }
});

test('B1: 820 px is desktop, 819 px is the phone (D6)', () => {
  const p820 = page(820); p820.press('a'); assert.deepEqual(p820.clicks, ['a']);
  const p819 = page(819); p819.press('a'); assert.deepEqual(p819.clicks, []);
});

test('B1: empty text and no files, Enter does nothing; files alone send', () => {
  const p = page(1440);
  p.press('');
  p.press('   \n ');
  p.press('', { metaKey: true });
  assert.deepEqual(p.clicks, []);
  p.ctx.ui.attach = [{ name: 'shot.png', path: '/x/shot.png' }];
  p.press('');
  assert.equal(p.clicks.length, 1);
});

test('B1: other keys and other fields never send', () => {
  const p = page(1440);
  p.press('hi', { key: 'a' });
  p.press('hi', { altKey: true });
  assert.deepEqual(p.clicks, []);
});

test('B1: the Send handler empties the field and puts the focus back in it (both composers)', () => {
  // The Lead room / room talk branch focuses #chatText after a send; the R&D branch does when the field had it.
  const chat = APP.slice(APP.indexOf("  if (t.id === 'sendBtn') {"), APP.indexOf("  if (t.dataset.engine) {"));
  assert.match(chat, /\$\('#chatText'\)\.value = '';[\s\S]*\$\('#chatText'\)\.focus\(\);/);
  const rnd = APP.slice(APP.indexOf("  if (t.id === 'sendBtn' && (ui.route[0] === 'rnd' || SETUP())) {"), APP.indexOf("  if (t.id === 'sendBtn') {"));
  assert.match(rnd, /\$\('#chatText'\)\.value = '';[\s\S]*if \(typed\) \$\('#chatText'\)\?\.focus\(/);
  assert.ok(APP.includes("const typed = document.activeElement?.id === 'chatText';"));
});
