// 1.3.0 B1 (the owner's C71): no box on the page opens the browser's password, autofill or saved-values pop-up. Every
// input, textarea and editable element that web/ draws, on every route, carries the NOFILL attributes
// (autocomplete, autocorrect, autocapitalize off, the password managers' ignore marks, a form type of "other") and a
// name with "search" in it, which Safari's AutoFill leaves alone. The boxes are found in the code itself, so a box
// added later without them fails here. Only a field that cannot autofill is exempt (file, checkbox, colour).
// 1.3.1 B1a (F137): web/draw.html, the drawing and mark-up editor orch frames over the page, draws its name box with
// React (h('input', {...})); those boxes are read too, their props mapped to the attributes React draws.
// web/vendor/excalidraw is Excalidraw's own code: never edited, not counted.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web');
const FILES = fs.readdirSync(WEB).filter((f) => /\.(js|html)$/.test(f)).sort(); // web/vendor is the vendored editor, not drawn by orch
const NOFILL = ['autocomplete="off"', 'autocorrect="off"', 'autocapitalize="off"', 'data-1p-ignore', 'data-lpignore="true"', 'data-form-type="other"'];
const EXEMPT = ['file', 'checkbox', 'color', 'radio', 'hidden', 'range', 'button', 'submit'];

// React props -> the attribute they draw (web/draw.html)
const PROP = { autoComplete: 'autocomplete', autoCorrect: 'autocorrect', autoCapitalize: 'autocapitalize' };
/** A React element's props as the attributes they draw: `h('input', { ... })` with a spread NOFILL object. */
function reactBox(src, at) {
  const open = src.indexOf('{', at);
  let j = open;
  for (let depth = 0; j < src.length; j++) { if (src[j] === '{') depth += 1; else if (src[j] === '}' && --depth === 0) break; }
  const props = src.slice(open, j + 1);
  const def = src.match(/const NOFILL = (\{[^\n]*\});/)?.[1] ?? '{}';
  const attrs = (o) => [...o.matchAll(/'?([\w-]+)'?: '([^']*)'/g)].map(([, k, v]) => (v === '' ? (PROP[k] ?? k) : `${PROP[k] ?? k}="${v}"`));
  return [...attrs(props), ...(props.includes('...NOFILL') ? attrs(def) : [])].join(' ');
}
/** Every box a source draws: the tag up to its closing >, skipping ${...} inside it. */
function boxes(src) {
  const out = [];
  for (const m of src.matchAll(/\bh\('(input|textarea)', \{/g)) out.push({ tag: m[1], at: m.index, text: `<${m[1]} ${reactBox(src, m.index + 2)}>`, react: true });
  for (const m of src.matchAll(/<(input|textarea)\b|contenteditable|createElement\(['"](input|textarea)['"]\)/g)) {
    if (m[0] === 'contenteditable' || m[0].startsWith('createElement')) { out.push({ tag: m[0], at: m.index, text: src.slice(m.index, src.indexOf('\n', m.index)) }); continue; }
    let j = m.index + 1;
    let depth = 0;
    for (; j < src.length; j++) {
      if (src.startsWith('${', j)) { depth += 1; j += 1; continue; }
      if (src[j] === '}' && depth) depth -= 1;
      else if (src[j] === '>' && !depth) break;
    }
    out.push({ tag: m[1], at: m.index, text: src.slice(m.index, j + 1) });
  }
  return out;
}
/** Why a box fails B1, or '' when it holds. */
function fault(b, src) {
  if (b.tag !== 'input' && b.tag !== 'textarea') return `${b.tag} is drawn without the NOFILL attributes`;
  const type = b.text.match(/\btype="([a-z]+)"/)?.[1] ?? 'text';
  if (b.tag === 'input' && EXEMPT.includes(type)) return '';
  const def = b.react ? '' : src.match(/const NOFILL = '([^']+)';/)?.[1] ?? '';
  const attrs = b.text.includes('${NOFILL}') ? `${b.text} ${def}` : b.text;
  const miss = NOFILL.filter((a) => !attrs.includes(a));
  if (miss.length) return `misses ${miss.join(' ')}`;
  if (!/\bname="search-[^"]*"/.test(b.text)) return 'has no name="search-..."';
  return '';
}

test('B1: every input, textarea and editable element in web/ carries the NOFILL attributes and a search name', () => {
  const found = [];
  const bad = [];
  for (const f of FILES) {
    const src = fs.readFileSync(path.join(WEB, f), 'utf8');
    for (const b of boxes(src)) {
      const why = fault(b, src);
      const id = b.text.match(/\bid="([^"$]*)/)?.[1] ?? b.text.match(/class="([^"]+)"/)?.[1] ?? b.text.match(/\bname="([^"]+)"/)?.[1] ?? '?';
      found.push(`${f} ${b.tag}#${id}`);
      if (why) bad.push(`${f}:${src.slice(0, b.at).split('\n').length} ${b.tag}#${id} ${why}`);
    }
  }
  assert.deepEqual(bad, []);
  // every box the release names, on every route, was found (so the scan cannot miss a whole file)
  for (const want of [
    'app.js input#swFilter', // the switcher's "Filter projects"
    'app.js textarea#chatText', // every composer: Lead room, R&D, Main agent and Setup threads
    'app.js input#oth-', 'app.js textarea#note-', // a form's "Other..." and "Add a note (optional)"
    'app.js input#threadName', 'app.js input#attName', // an R&D thread's name, an attachment's name
    'app.js input#pf-name', 'app.js input#pf-repo', 'app.js textarea#pf-desc', 'app.js input#pf-logotext', 'app.js input#pf-s-', // New project and project Settings
    'leadmsg.js textarea#lm-t-', 'leadmsg.js textarea#lm-r-', // R&D approval Edit and Reject reason
    'settings.js input#', // home Settings, text and number fields
    'draw.html input#search-attname', // B1a: the drawing and mark-up editor's "Name of the attachment"
  ]) assert.ok(found.some((x) => x.startsWith(want)), `${want} found`);
  assert.ok(!found.some((x) => x.startsWith('files.js')), 'the lightbox (web/files.js) draws no box today; one added is checked here');
});

test('B1: the check fails a box drawn without the attributes, and an editable element', () => {
  const src = "const NOFILL = 'autocomplete=\"off\" autocorrect=\"off\" autocapitalize=\"off\" data-1p-ignore data-lpignore=\"true\" data-form-type=\"other\"';\n"
    + 'a = `<input id="new" placeholder="Search">`;\nb = `<input id="ok" name="search-ok" ${NOFILL}>`;\nc = `<textarea id="t" ${NOFILL}></textarea>`;\nd = `<div contenteditable="true"></div>`;\ne = `<input type="checkbox" id="c">`;';
  const out = boxes(src).map((b) => fault(b, src));
  assert.deepEqual(out, ['misses autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-form-type="other"', '', 'has no name="search-..."', 'contenteditable is drawn without the NOFILL attributes', '']);
});

test('B1: each file\'s NOFILL is the same set', () => {
  for (const f of ['app.js', 'leadmsg.js', 'settings.js']) {
    const def = fs.readFileSync(path.join(WEB, f), 'utf8').match(/const NOFILL = '([^']+)';/)?.[1];
    assert.equal(def, NOFILL.join(' '), f);
  }
});

test('B1a: web/draw.html\'s name box draws all six attributes; without them, or without its NOFILL spread, it fails', () => {
  const src = fs.readFileSync(path.join(WEB, 'draw.html'), 'utf8');
  const l = boxes(src);
  assert.equal(l.length, 1, 'one box: the name of the attachment');
  assert.match(l[0].text, /aria-label="Name of the attachment"/);
  for (const x of NOFILL) assert.ok(l[0].text.slice(0, -1).split(' ').includes(x), `${x} in ${l[0].text}`);
  assert.equal(fault(l[0], src), '');
  const bare = src.replace(', ...NOFILL }', ' }');
  assert.notEqual(bare, src);
  assert.match(fault(boxes(bare)[0], bare), /^misses autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-form-type="other"$/);
  const noName = src.replace(" name: 'search-attname',", '');
  assert.equal(fault(boxes(noName)[0], noName), 'has no name="search-..."');
  const short = src.replace("'data-form-type': 'other' }", '}');
  assert.equal(fault(boxes(short)[0], short), 'misses data-form-type="other"');
});
