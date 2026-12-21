// Documents: HTML for people, compact Markdown for agents (jo read), a checker (jo doc check).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { checkDoc, htmlToMd, pagesOf, readDoc } from '../lib/mdfy.mjs';

test('htmlToMd keeps the content and drops the styling', () => {
  const md = htmlToMd(`<!doctype html><html><head><title>T</title><style>body{}</style><script>x()</script></head><body>
    <nav><a href="a.html">A</a></nav><h1>Release 5.1.0</h1><p>An <b>App</b> runs &amp; <code>os.kv</code> works. <a href="x.html">More</a></p>
    <ul><li>one</li><li>two</li></ul><table><tr><th>a</th><th>b</th></tr><tr><td>1</td><td>2 | 3</td></tr></table>
    <pre><code>fn main() {\n  1 &lt; 2\n}</code></pre><iframe class="video" title="Video: walk" src="assets/w.html"></iframe>
    <svg aria-label="ask sheet"><rect/></svg><img src="s.png" alt="shot"></body></html>`);
  assert.match(md, /^# Release 5.1.0/);
  assert.match(md, /An \*\*App\*\* runs & `os.kv` works\. \[More\]\(x.html\)/);
  assert.match(md, /- one\n- two/);
  assert.match(md, /\| a \| b \|\n\| --- \| --- \|\n\| 1 \| 2 \\\| 3 \|/);
  assert.match(md, /```\nfn main\(\) \{\n {2}1 < 2\n\}\n```/);
  assert.match(md, /\[video: Video: walk\]\(assets\/w.html\)/);
  assert.match(md, /\[figure: ask sheet\]/);
  assert.match(md, /!\[shot\]\(s.png\)/);
  assert.doesNotMatch(md, /x\(\)|body\{\}|<[a-z/]|A\]/);
});

test('a document folder: pages, read, check', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-doc-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.mkdirSync(path.join(dir, 'qaqc'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<title>Home</title><h1>Home</h1><a href="b.html">b</a><a href="gone.html">x</a>');
  fs.writeFileSync(path.join(dir, 'b.html'), '<title>B</title><h1>B</h1><table><tr><td>1</td></tr></table>');
  fs.writeFileSync(path.join(dir, 'assets', 'v.html'), '<title>V</title>');
  fs.writeFileSync(path.join(dir, 'qaqc', 'perf.html'), '<title>P</title>');
  assert.deepEqual(pagesOf(dir, ['assets', 'qaqc']).map((p) => path.relative(dir, p)), ['index.html', 'b.html']);
  const one = readDoc(dir, { skip: ['assets', 'qaqc'] });
  assert.match(one, /# Home/);
  assert.match(one, /Other pages .*b\.html/);
  assert.match(readDoc(dir, { all: true, skip: ['assets', 'qaqc'] }), /# B/);
  const c = checkDoc(dir);
  assert.ok(c.problems.some((p) => p.includes('broken link gone.html')));
  assert.ok(c.missing.includes('video'));
  assert.equal(c.has.table, 1);
});
