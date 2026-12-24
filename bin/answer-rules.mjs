#!/usr/bin/env node
// answer-rules: give every existing Persona Memory the rules on how the owner reads (orch 1.0.0, R1 to R5).
//
//   ORCH_HOME=<folder> node bin/answer-rules.mjs [--dry-run]
//
// New projects get the rules from templates/memory/; projects made before 1.0.0 do not. This is the deploy step
// for them (release 1.0.0, "How agents answer"): for every <persona>.md in ORCH_HOME/projects/<id>/memory/ (every
// project, archived too) and in the home's Main agent memory (ORCH_HOME/home/memory/), it appends the section
// "How <owner> reads (orch 1.0.0)" when the file does not have it yet. Append only: nothing in a file is removed
// or reworded, so a second run changes 0 files. The section is the one in templates/memory/<persona>.md (worded
// for that persona), with the owner's name filled in from the owner setting (ORCH_HOME/config.json "owner", else
// the login name, as the engine does); a persona with no template gets the common R1 to R5.
//
// ORCH_HOME must be set: a run never falls back to ~/.orch by itself (tests and rehearsals use a temp folder).
// It prints "files changed: N, files already had it: M". One run at a time (ORCH_HOME/answer-rules.lock); linked
// folders and files are skipped, never written through.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MARK = /^#{2,3} How .+ reads \(orch 1\.0\.0\)[ \t]*$/m;
// The heading counts only outside fenced code: a lesson that quotes it in a code block is not the section.
const hasSection = (text) => MARK.test(text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[ \t]*$/gm, ''));

// The rules for a persona with no template of its own: the table of roles/_common.md, as lines.
const COMMON = `## How {{OWNER}} reads (orch 1.0.0)

- R1: any explanation to {{OWNER}} (a report, how something works, what was done, a question that needs context) is
  a TSVG video (the \`tsvg\` skill) with real names and numbers; text beside it at most 700 characters.
- R2: any document page opens with its own video about that page, then a summary table; detail below. Never one
  video shared by several pages.
- R3: anything {{OWNER}} should try or compare (options, designs, colours, layouts, settings, timings) is an HTML
  playground: one self-contained file (no network, no outside library) in the document's \`assets/\` as
  \`playground-<name>.html\`, shown with \`<iframe class="playground">\`, or attached in the chat. Live controls; the
  recommended option shows first.
- R4: any matrix (two or more things compared on two or more properties) is a table, never prose or lists of pairs.
- R5: everything {{OWNER}} reads is short, result first, no emoji or pictographic characters.
`;

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

// The owner's name as one plain line: it goes into files every agent reads.
export function ownerOf(home) {
  const raw = readJson(path.join(home, 'config.json')).owner;
  let name = typeof raw === 'string' ? raw : '';
  if (!name.trim()) { try { name = os.userInfo().username; } catch { name = ''; } }
  name = name.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return name || 'the owner';
}

// The section of templates/memory/<persona>.md that starts at the marker heading, up to the next heading.
export function sectionFor(persona, tplDir = path.join(ROOT, 'templates/memory')) {
  let t = '';
  try { t = fs.readFileSync(path.join(tplDir, `${persona}.md`), 'utf8'); } catch {}
  const m = MARK.exec(t);
  if (!m) return COMMON;
  const rest = t.slice(m.index + m[0].length);
  const next = rest.search(/^#{1,3} /m);
  return (m[0] + (next < 0 ? rest : rest.slice(0, next))).replace(/\s+$/, '') + '\n';
}

// Every memory folder: each project's (archived too; a project.json memoryDir wins) and the home's.
export function memoryDirs(home) {
  const dirs = [];
  const projects = path.join(home, 'projects');
  let ids = [];
  try { ids = fs.readdirSync(projects, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(); } catch {}
  for (const id of ids) {
    const p = readJson(path.join(projects, id, 'project.json'));
    // An imported project may keep its memory elsewhere; only an absolute path is trusted (a relative one would
    // depend on where the script runs).
    dirs.push(typeof p.memoryDir === 'string' && path.isAbsolute(p.memoryDir) ? p.memoryDir : path.join(projects, id, 'memory'));
  }
  dirs.push(path.join(home, 'home', 'memory'));
  return dirs;
}

export function run({ home, owner = ownerOf(home), dry = false, tplDir } = {}) {
  const out = { changed: [], had: [], skipped: [] };
  for (const dir of memoryDirs(home)) {
    try { if (!fs.lstatSync(dir).isDirectory()) { out.skipped.push(dir); continue; } } catch { continue; } // never follow a linked folder
    let files = [];
    try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.name.endsWith('.md')).map((d) => d.name).sort(); } catch { continue; }
    for (const name of files) {
      const f = path.join(dir, name);
      // Never through a link: O_NOFOLLOW refuses a file swapped for a link after the listing.
      let fd;
      try { fd = fs.openSync(f, fs.constants.O_RDWR | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW); } catch { out.skipped.push(f); continue; }
      try {
        if (!fs.fstatSync(fd).isFile()) { out.skipped.push(f); continue; }
        const text = fs.readFileSync(fd, 'utf8');
        if (hasSection(text)) { out.had.push(f); continue; }
        const section = sectionFor(name.slice(0, -3), tplDir).replaceAll('{{OWNER}}', () => owner); // a function: "$&" in a name stays as written
        const sep = text === '' ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n';
        if (!dry) fs.writeSync(fd, sep + section);
        out.changed.push(f);
      } finally { fs.closeSync(fd); }
    }
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const bad = args.filter((a) => a !== '--dry-run');
  if (bad.length) { console.error(`answer-rules: unknown argument ${bad[0]} (usage: ORCH_HOME=<folder> node bin/answer-rules.mjs [--dry-run])`); process.exit(2); }
  if (!process.env.ORCH_HOME) { console.error('answer-rules: set ORCH_HOME to the orch data folder (for the live one: ORCH_HOME=~/.orch).'); process.exit(2); }
  const home = path.resolve(process.env.ORCH_HOME);
  if (!fs.existsSync(home)) { console.error(`answer-rules: ${home} does not exist.`); process.exit(2); }
  const dry = args.includes('--dry-run');
  // One run at a time: two at once would both find a file without the section and both append it.
  const lock = path.join(home, 'answer-rules.lock');
  try { fs.closeSync(fs.openSync(lock, 'wx')); } catch { console.error(`answer-rules: another run holds ${lock} (remove it if no run is going on).`); process.exit(2); }
  let r;
  try { r = run({ home, dry }); } finally { fs.rmSync(lock, { force: true }); }
  for (const f of r.changed) console.log(`${dry ? 'would append' : 'appended'}: ${f}`);
  for (const f of r.skipped) console.log(`skipped (not a plain file): ${f}`);
  console.log(`files changed: ${dry ? 0 : r.changed.length}, files already had it: ${r.had.length}${dry ? ` (dry run: ${r.changed.length} would change)` : ''}`);
}
