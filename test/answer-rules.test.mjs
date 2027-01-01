// How agents answer (release 1.0.0): the rules R1 to R5 in every brief and every starter memory, the playground
// frame in the document style, and bin/answer-rules.mjs, the deploy step that gives existing memories the rules.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { ROOT, homeCfg } from '../lib/config.mjs';
import { openHome } from '../lib/home.mjs';
import { createProject, updateProject } from '../lib/projects.mjs';
import { systemPrompt } from '../lib/prompts.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-answer-rules-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const OWNER = 'ownerx';
const PERSONAS = ['developer', 'home', 'main', 'product-owner', 'qaqc', 'rnd', 'setup', 'task-manager'];
const SCRIPT = path.join(ROOT, 'bin/answer-rules.mjs');

// What each rule must say, wherever it is written.
const RULES = {
  R1: [/TSVG video/, /at most 700 characters/],
  R2: [/its own video about that page/, /summary table/],
  R3: [/playground/, /self-contained/],
  R4: [/table, never prose or lists of pairs/i],
  R5: [/short/i, /result first/, /no emoji or pictographic characters/],
};

// The rows of the "The rules" table of the release page, word for word ({{OWNER}} for "the owner").
const ROWS = [
  '| R1 | Any explanation to ownerx: a report, how something works, what was done, a question that needs context. | A TSVG video (the tsvg skill), with real names and numbers. Text beside it at most 700 characters. |',
  '| R2 | Any document page (Product Knowledge, release, QAQC, any HTML document). | Opens with its own video about that page, then a summary table; detail below. Never one video shared by several pages. |',
  '| R3 | Anything ownerx should try or compare: options, designs, colours, layouts, settings, timings. | An HTML playground: one self-contained file (no network, no outside library) in the document\'s `assets/` as `playground-<name>.html`, shown in the page with `<iframe class="playground">`, or attached in the chat. Live controls; the recommended option shows first. |',
  '| R4 | Any matrix: two or more things compared on two or more properties. | A table, never prose or lists of pairs. |',
  '| R5 | Everything ownerx reads. | Short, result first, no emoji or pictographic characters. |',
];

test('AR1: the brief of every persona carries R1 to R5 word for word', () => {
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
  const cfg = { repo, name: 'Demo', owner: OWNER, memoryDir: path.join(repo, 'memory'), commit: true, knowledge: 'knowledge' };
  for (const role of PERSONAS) {
    const p = systemPrompt(cfg, { id: 'A1', role });
    assert.match(p, /## How you answer ownerx\n/, role);
    for (const row of ROWS) assert.ok(p.includes(row), `${role}: ${row.slice(0, 8)}`);
  }
});

test('AR2: the Setup Agent answers by the rules, and its first Product Knowledge follows R2', () => {
  const t = fs.readFileSync(path.join(ROOT, 'roles/setup.md'), 'utf8');
  assert.match(t, /## How you answer \{\{OWNER\}\}/);
  for (const row of ROWS) assert.ok(t.includes(row.replaceAll('ownerx', '{{OWNER}}')), row.slice(0, 8));
  assert.match(t, /The first Product Knowledge you write follows R2: every page .* opens with its own video\s+about that page, then a summary table/);
});

// The section "How <owner> reads (orch 1.0.0)" of a memory file, R1 to R5 each on its own line.
function section(text, owner) {
  const at = text.indexOf(`## How ${owner} reads (orch 1.0.0)\n`);
  assert.ok(at >= 0, 'no section');
  const rest = text.slice(at + 3);
  const end = rest.search(/^#{1,3} /m);
  return end < 0 ? rest : rest.slice(0, end);
}
function checkRules(s, who) {
  for (const [r, words] of Object.entries(RULES)) {
    const line = s.split(/\n(?=- )/).find((l) => l.startsWith(`- ${r}:`));
    assert.ok(line, `${who}: no ${r}`);
    for (const w of words) assert.match(line.replace(/\s+/g, " "), w, `${who} ${r}`);
  }
}

// Words that show the rule was written for that persona, not copied.
const OWN = {
  developer: /R1: a report or explanation .* how something you built works/s,
  home: /R4: projects or options compared/,
  main: /R1: a report .* on what broke/s,
  'product-owner': /R2: every page of the Product Knowledge and of each release document/,
  qaqc: /R2: the QAQC document follows R2/,
  rnd: /R1: a research answer/,
  setup: /R2: the first Product Knowledge you write follows R2/,
  'task-manager': /R2: every page you write \(the QAQC plan/,
};

test('AR3: a new project and the home start with R1 to R5 worded for each persona', () => {
  const home = path.join(tmp, 'orch-ar3');
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
  const p = createProject(home, { name: 'Rules', repo });
  const hc = { ...homeCfg({ home, owner: OWNER }) };
  openHome(hc);
  const files = {};
  for (const f of fs.readdirSync(path.join(home, 'projects', p.id, 'memory'))) files[f.slice(0, -3)] = path.join(home, 'projects', p.id, 'memory', f);
  files.home = path.join(hc.memoryDir, 'home.md');
  assert.deepEqual(Object.keys(files).sort(), PERSONAS);
  for (const role of PERSONAS) {
    const text = fs.readFileSync(files[role], 'utf8').replaceAll('{{OWNER}}', OWNER);
    const s = section(text, OWNER);
    checkRules(s, role);
    assert.match(s, OWN[role], role);
    assert.doesNotMatch(s, /[\u{1F000}-\u{1FFFF}\u{2600}-\u{27BF}]/u, `${role}: pictographic character`);
  }
});

test('AR4: the document style frames a playground at full width, 520 px tall', () => {
  const css = fs.readFileSync(path.join(ROOT, 'templates/doc/assets/doc.css'), 'utf8');
  const rule = css.match(/iframe\.playground \{([^}]*)\}/);
  assert.ok(rule, 'no iframe.playground rule');
  assert.match(rule[1], /width: 100%/);
  assert.match(rule[1], /height: 520px/);
  assert.match(rule[1], /display: block/);
});

test('V1: the version is 1.10.1', () => {
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version, '1.10.1');
});

// Release 1.6.0 C3 (1.5.0 F165): roles/qaqc.md opened its failures-file example fence and never closed it, so the
// rest of the QAQC prompt (skills, memory, knowledge) sat inside a code block. The fence count is even, and in a
// built QAQC prompt the section after the example starts outside any code block.
const fences = (s) => s.split('\n').filter((l) => /^```/.test(l)).length;
test('C3: roles/qaqc.md closes every code fence, and the QAQC prompt reads past the example', () => {
  const brief = fs.readFileSync(path.join(ROOT, 'roles/qaqc.md'), 'utf8');
  assert.equal(fences(brief) % 2, 0, 'roles/qaqc.md: an odd number of fence lines');
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-c3-'));
  const cfg = { repo, name: 'Demo', owner: OWNER, memoryDir: path.join(repo, 'memory'), commit: true, knowledge: 'knowledge' };
  const p = systemPrompt(cfg, { id: 'A1', role: 'qaqc' });
  const at = p.indexOf('\n## Owner-only tests\n');
  assert.ok(at > p.indexOf('The failures file (`--failures-file`)'), 'the section after the example is in the prompt');
  assert.equal(fences(p.slice(0, at)) % 2, 0, 'the text after the failures-file example is inside a code block');
  for (const f of ['skills/qaqc.md', 'templates/memory/qaqc.md']) {
    assert.equal(fences(fs.readFileSync(path.join(ROOT, f), 'utf8')) % 2, 0, `${f}: an odd number of fence lines`);
  }
});

// Release 1.6.0 C4 (1.5.0 F166): the A4 line, word for word, on line 58 of the QAQC memory template.
test('C4: templates/memory/qaqc.md line 58 word for word', () => {
  const lines = fs.readFileSync(path.join(ROOT, 'templates/memory/qaqc.md'), 'utf8').split('\n');
  assert.equal(lines[57], '- This rule wins over any line in your Persona Memory that grades otherwise.');
  assert.ok(!lines.some((l) => l.includes('any line in this memory')), 'the old words are gone');
});

// Release 1.6.0 B1-B3: QAQC runs owner-only tests with jo owner-test run first, the room only when it is refused.
test('B1-B3: the QAQC briefs say the owner-test runner first, the room only when refused', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  const role = read('roles/qaqc.md');
  assert.match(role, /^## Owner-only tests$/m);
  assert.ok(role.includes('write one\nscript, run `jo owner-test run <file>`'), 'B1: the runner first');
  assert.match(role, /Only if it is refused \(off, unknown command on an older engine, not confined, nice\)\nask the owner in the room as before: one script, one talk\./);
  const skill = read('skills/qaqc.md');
  assert.match(skill, /^## Recipe: Owner test$/m);
  assert.ok(skill.includes(`(jo owner-test run /tmp/<agent>/gate.sh --with /tmp/<agent>/cmp.sh; echo "exit $?") > /tmp/<agent>/ot.log 2>&1 &\njo wait --log /tmp/<agent>/ot.log --until '^exit'\n`), 'B2: the run and wait lines');
  assert.ok(skill.includes('The script runs in build/ (no .git), uses JO_PORT and JO_HTTPS_PORT for its engines, TMPDIR for scratch.'), 'B2: where the script runs');
  assert.ok(read('templates/memory/qaqc.md').includes('Owner-only tests: jo owner-test run first; the room only when it is refused (1.6.0).\n'), 'B3');
});

// Release 1.3.0 F1: files for the owner go as attachments. The rule stands word for word in the common brief (so in
// every persona's prompt) and again in the two thread briefs, R&D and Setup.
const F1 = [
  'Every file you give the owner (playground, mockup, screenshot, page, log, video, archive) goes as an attachment:',
  'jo room say --file <path>, jo ask --video, or jo attach <path> in an R&D, Main agent or Setup thread.',
  'Never write a local path for the owner to open: they read on the page or a phone and cannot open it.',
];
test('F1: every brief says files for the owner go as attachments', () => {
  for (const f of ['roles/_common.md', 'roles/rnd.md', 'roles/setup.md']) {
    const t = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(t.includes(F1.join('\n') + '\n'), `${f}: the three lines, in order`);
  }
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-f1-'));
  const cfg = { repo, name: 'Demo', owner: OWNER, memoryDir: path.join(repo, 'memory'), commit: true, knowledge: 'knowledge' };
  for (const role of PERSONAS) {
    const p = systemPrompt(cfg, { id: 'A1', role });
    for (const line of F1) assert.ok(p.includes(line), `${role}: ${line.slice(0, 30)}`);
  }
});

// The deploy step. Memories made before 1.0.0: today's templates without the new section, plus lines of their own.
const OLD = (role) => {
  const t = fs.readFileSync(path.join(ROOT, 'templates/memory', `${role}.md`), 'utf8');
  return t.replace(/^## How \{\{OWNER\}\} reads \(orch 1\.0\.0\)\n[\s\S]*?(?=^#{1,3} |(?![\s\S]))/m, '') + `- a lesson of ${role}, written by an agent\n`;
};
const run = (home, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: process.env.HOME, ...(home ? { ORCH_HOME: home } : {}) } });

function oldHome(name, owner = OWNER) {
  const home = path.join(tmp, name);
  const mk = (dir, roles) => { fs.mkdirSync(dir, { recursive: true }); for (const r of roles) fs.writeFileSync(path.join(dir, `${r}.md`), OLD(r)); };
  const seven = PERSONAS.filter((r) => r !== 'home');
  for (const [id, archived] of [['alpha', false], ['beta', false], ['gamma', true]]) {
    fs.mkdirSync(path.join(home, 'projects', id), { recursive: true });
    fs.writeFileSync(path.join(home, 'projects', id, 'project.json'), JSON.stringify({ id, name: id, repo: '/nowhere', archived }));
    mk(path.join(home, 'projects', id, 'memory'), seven);
  }
  mk(path.join(home, 'home', 'memory'), ['home']);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner }));
  return home;
}
const snapshot = (home) => Object.fromEntries(execFileSync('find', [home, '-name', '*.md', '-type', 'f'], { encoding: 'utf8' }).trim().split('\n').sort().map((f) => [f, fs.readFileSync(f, 'utf8')]));

test('AR5: the deploy step appends the section once to every memory of every project and the home', () => {
  const home = oldHome('orch-ar5');
  const before = snapshot(home);
  assert.equal(Object.keys(before).length, 22); // 3 projects x 7 personas, plus the Main agent
  const first = run(home);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /^files changed: 22, files already had it: 0$/m);
  const after = snapshot(home);
  for (const [f, was] of Object.entries(before)) {
    const now = after[f];
    assert.ok(now.startsWith(was), `${f}: something removed or reworded`);
    const added = now.slice(was.length);
    assert.match(added, /^\n## How ownerx reads \(orch 1\.0\.0\)\n/, f);
    assert.doesNotMatch(added, /\{\{/, `${f}: a placeholder left`);
    const role = path.basename(f, '.md');
    checkRules(section(now, OWNER), f);
    assert.match(added, OWN[role], f);
  }
  const second = run(home);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /^files changed: 0, files already had it: 22$/m);
  assert.deepEqual(snapshot(home), after);
});

test('AR5 edges: no ORCH_HOME, a dry run, links, a file with no last newline, a persona with no template, new projects', () => {
  const none = run(null);
  assert.equal(none.status, 2);
  assert.match(none.stderr, /set ORCH_HOME/);
  assert.equal(run(path.join(tmp, 'missing')).status, 2);
  assert.equal(run(path.join(tmp, 'missing'), '--force').status, 2);

  const home = oldHome('orch-ar5-edges', 'Owner\nName');
  const mem = path.join(home, 'projects', 'alpha', 'memory');
  const outside = path.join(tmp, 'outside.md');
  fs.writeFileSync(outside, 'not orch memory\n');
  fs.symlinkSync(outside, path.join(mem, 'linked.md'));
  fs.writeFileSync(path.join(mem, 'designer.md'), '# Designer memory\n- no last newline');
  fs.writeFileSync(path.join(mem, 'empty.md'), '');
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-'));
  const fresh = createProject(home, { name: 'Fresh', repo }); // made from today's templates: already has it
  updateProject(home, fresh.id, { archived: true });

  const before = snapshot(home);
  const dry = run(home, '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^files changed: 0, files already had it: 7 \(dry run: 24 would change\)$/m);
  assert.deepEqual(snapshot(home), before);

  const r = run(home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^files changed: 24, files already had it: 7$/m);
  assert.match(r.stdout, /skipped \(not a plain file\): .*linked\.md/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'not orch memory\n');
  const designer = fs.readFileSync(path.join(mem, 'designer.md'), 'utf8');
  assert.ok(designer.startsWith('# Designer memory\n- no last newline\n\n## How Owner Name reads (orch 1.0.0)\n'));
  checkRules(section(designer, 'Owner Name'), 'designer');
  assert.ok(fs.readFileSync(path.join(mem, 'empty.md'), 'utf8').startsWith('## How Owner Name reads (orch 1.0.0)\n'));
  assert.match(run(home).stdout, /^files changed: 0, files already had it: 31$/m);
});

test('AR5 safety: a linked memory folder, "$&" in the name, the heading quoted in code, a run already going', () => {
  const home = oldHome('orch-ar5-safety', 'Jo$&x');
  const elsewhere = path.join(tmp, 'elsewhere');
  fs.mkdirSync(elsewhere);
  fs.writeFileSync(path.join(elsewhere, 'developer.md'), 'not orch memory\n');
  fs.rmSync(path.join(home, 'home', 'memory'), { recursive: true });
  fs.symlinkSync(elsewhere, path.join(home, 'home', 'memory'));
  const quoted = path.join(home, 'projects', 'beta', 'memory', 'qaqc.md');
  fs.appendFileSync(quoted, '\n```\n## How ownerx reads (orch 1.0.0)\n```\n');

  fs.writeFileSync(path.join(home, 'answer-rules.lock'), '');
  const busy = run(home);
  assert.equal(busy.status, 2);
  assert.match(busy.stderr, /another run holds/);
  fs.rmSync(path.join(home, 'answer-rules.lock'));

  const r = run(home);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^files changed: 21, files already had it: 0$/m);
  assert.equal(fs.readFileSync(path.join(elsewhere, 'developer.md'), 'utf8'), 'not orch memory\n');
  assert.ok(!fs.existsSync(path.join(home, 'answer-rules.lock')));
  const q = fs.readFileSync(quoted, 'utf8');
  assert.match(q, /```\n\n## How Jo\$&x reads \(orch 1\.0\.0\)\n/);
  checkRules(section(q, 'Jo$&x'), 'qaqc');
});

// Release 1.7.0 B1-B6: the briefs follow the QAQC modes and the status file, and each keeps its fallback for an
// engine before 1.7.0 (W1: roles/, skills/ and templates/ are read live before the owner restarts).
test('B1-B6 (1.7.0): the briefs follow the QAQC modes, the status file and the old-engine fallbacks', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\s+/g, ' ');
  const has = (f, ...bits) => { const t = read(f); for (const b of bits) assert.ok(t.includes(b), `${f}: ${b}`); };
  has('roles/product-owner.md', 'jo release mode <quick|normal|full>', '--risk logins,tokens', 'money, customer-data, logins, tokens, owner-check, file-routes',
    '"QAQC: Full. Why: ..."', 'Below the project\'s default only {{OWNER}} may go', 'names the project\'s test command',
    'a release that needs release operations is not Quick', 'unknown command: write the mode on the document only');
  has('skills/product-owner.md', 'jo release mode full --why', 'the line on the document only');
  has('templates/memory/product-owner.md', 'the mode on the document only');
  for (const f of ['roles/task-manager.md', 'skills/task-manager.md']) has(f, 'the QAQC plan needs both aspects', 'plan both', '"restart": true');
  has('templates/memory/task-manager.md', 'an older engine refuses one aspect, so there plan both');
  has('roles/developer.md', 'The project\'s test command: npm test', 'jo task done T1 --paths <every file you changed, by exact path>', 'last 50 log lines');
  has('skills/developer.md', '## Recipe: a Quick T1');
  has('templates/memory/developer.md', 'jo task done T1 --paths');
  has('roles/qaqc.md', 'Normal has only the behaviour agent', 'with kind security (real, it blocks)');
  has('skills/qaqc.md', 'still a finding, kind security');
  has('templates/memory/qaqc.md', 'A Normal release has only the behaviour agent');
  for (const f of ['roles/setup.md', 'templates/memory/setup.md']) has(f, 'package.json', 'deno.json', '--qaqc-mode', '--test', 'Settings > QAQC');
  // 1.7.1 K3 (F189): an old engine does not refuse the flags, jo does; the Setup Agent reruns without them on jo's
  // text and proposes mode and command in the Setup thread. Both texts word for word, each on one line.
  for (const f of ['roles/setup.md', 'templates/memory/setup.md']) {
    const raw = fs.readFileSync(path.join(ROOT, f), 'utf8');
    assert.ok(raw.includes('--qaqc-mode and --test need the restarted orch. Run jo setup done without them; the owner sets the QAQC mode and test command in project Settings > QAQC after the restart.'), `${f}: K3 setup text`);
    assert.ok(raw.includes('After the restart, set the QAQC mode and the test command in Settings > QAQC: I propose <mode> and <command>.'), `${f}: K3 Setup-thread line`);
    assert.ok(!/refuses (those two|the) flags as unknown|An older engine\s+refuses the flags/.test(raw), `${f}: the old refusal claim is gone`);
  }
  has('roles/setup.md', 'run the same command again without `--qaqc-mode` and `--test`');
  has('roles/_common.md', 'one agent per aspect of the release\'s QAQC mode', 'in the release thread and the status (`jo status`)');
  for (const f of ['roles/main.md', 'roles/rnd.md', 'roles/home.md', 'skills/main.md', 'templates/memory/main.md']) has(f, '`jo status --detail`');
  // The old rule words are gone from every brief: each hit states the 1.7.0 rule.
  for (const dir of ['roles', 'skills', 'templates/memory']) {
    for (const f of fs.readdirSync(path.join(ROOT, dir)).filter((x) => x.endsWith('.md'))) {
      const t = read(`${dir}/${f}`);
      for (const old of ['one of two aspects', 'always the two aspects', 'two agents, one per aspect', 'tells {{OWNER}} when a release is achieved']) {
        assert.ok(!t.includes(old), `${dir}/${f}: ${old}`);
      }
    }
  }
});

// Release 1.8.0 D12: developers run normal-priority checks with jo owner-test run on a copy of the working tree,
// proof for themselves only; QAQC never grades on a developer's run. Each brief keeps the old-engine fallback (W1).
test('D12 (1.8.0): the developer and QAQC briefs say when a developer runs an owner test and that it is never QAQC proof', () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\s+/g, ' ');
  for (const f of ['roles/developer.md', 'skills/developer.md', 'templates/memory/developer.md']) {
    const t = read(f);
    for (const b of ['jo owner-test run', 'never QAQC proof', 'Only a QAQC agent can run an owner test.', 'working tree', 'jo wait', 'in the room']) {
      assert.ok(t.includes(b), `${f}: ${b}`);
    }
  }
  assert.ok(read('roles/developer.md').includes('A developer\'s run is proof for you only, never QAQC proof: QAQC grades with its own runs on the build commit.'), 'roles/developer.md: the proof line');
  assert.ok(read('roles/developer.md').includes('while your task is open and the release in build'), 'roles/developer.md: when');
  for (const f of ['roles/qaqc.md', 'skills/qaqc.md', 'templates/memory/qaqc.md']) {
    const t = read(f);
    assert.ok(t.includes('A developer\'s run') && t.includes('is never QAQC proof'), `${f}: never QAQC proof`);
    assert.ok(t.includes('jo owner-test run') || t.includes('jo owner-test log'), `${f}: names the runner`);
    assert.ok(/as a lead/.test(t), `${f}: a developer's log is a lead`);
  }
  // The built developer prompt carries the section (roles/ is read live, per job).
  const repo = fs.mkdtempSync(path.join(tmp, 'repo-d12-'));
  const cfg = { repo, name: 'Demo', owner: OWNER, memoryDir: path.join(repo, 'memory'), commit: true, knowledge: 'knowledge' };
  const p = systemPrompt(cfg, { id: 'A1', role: 'developer' });
  assert.ok(p.includes('## Owner tests: checks at normal priority'), 'the developer prompt has the section');
  assert.ok(!p.includes('{{OWNER}}'), 'placeholders filled');
});

// Release 1.8.0 N5: the product owner brief says the lead may ask again when a done roadmap grows, once per change.
test('N5 (1.8.0): the product owner brief says a done roadmap that grows is asked about again, once per change', () => {
  const t = fs.readFileSync(path.join(ROOT, 'roles/product-owner.md'), 'utf8').replace(/\s+/g, ' ');
  assert.ok(t.includes('the lead may ask again when a done roadmap grows'), 'the line');
  assert.ok(t.includes('once per change of the roadmap, never in a loop'), 'once per change');
  assert.ok(t.includes('call it done again (`jo engine done`)'), 'the answers');
});
