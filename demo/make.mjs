// Fake data: what the page looks like a few days after the owner sent the lead
// his zip. 5.0.0 failed QAQC and shipped as patch 5.0.1, 5.1.0 is being built,
// the roadmap holds 6 releases. Times are relative to now; a small simulation
// keeps the running agents moving.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MIN = 60_000;

// The documents behind the demo are real files in demo/docs/knowledge (HTML pages, a TSVG video).

// Persona Memory in the demo = the real starter memory (templates/memory) + the lessons a few releases would add.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const starter = (p) => { try { return fs.readFileSync(path.join(ROOT, 'templates', 'memory', `${p}.md`), 'utf8'); } catch { return `# ${p}\n`; } };
// The real memory may already hold lessons (agents add them); then the demo's go on top of its own.
const withLessons = (p, lessons) => {
  const m = starter(p);
  const list = lessons.map((l) => `- ${l}`).join('\n') + '\n';
  return /\(none yet[^)]*\)/.test(m) ? m.replace(/\(none yet[^)]*\)\n?/, list) : `${m.trimEnd()}\n${list}`;
};
const memory = {
  lead: '# Lead\n\nThe lead is a script, not an AI: it has no memory. It passes messages between the owner and the personas, opens releases and patches, commits each release when its build is done, and tags and ships it when it is achieved.',
  'product-owner': withLessons('product-owner', [
    'List every network path of a webview page (fetch, XHR, service worker, beacon, prefetch, EventSource) in any expectation about the network: 5.0.0 E4 named only fetch and XHR, QAQC found service workers (F1, via developer remark M12).',
    'Give a start-time and a memory budget per device in every release that touches start-up: 5.0.0 had none for memory.',
    'Say whether a permission decision survives an App update: the task manager had to ask in 5.1.0 (M19).',
  ]),
  'task-manager': withLessons('task-manager', [
    'The bridge task blocks almost everything: give it no paths others share, so it never waits (5.1.0).',
    'Plan a Security aspect for any release that touches the network or the sandbox (5.0.0 F1).',
    'Copy the document\'s list of network paths into the task verbatim; do not summarise it as "fetch and XHR" (5.0.0 F1).',
  ]),
  developer: withLessons('developer', [
    'Open SQLite stores lazily, on first use, never all in Registry::new(): 14 stores at start cost 2.4 s cold start on Pixel 7 (5.0.0 F2, core/src/registry.rs:57).',
    'Never hard-code line-height or px sizes in os-web CSS; use the type and spacing tokens: QAQC measured the dock label 2 px off the mockup (5.0.0 F3, os-web/dock/dock.css:41).',
    'Measure cold start on a real Pixel 7 (am start -W, 20 runs, p50), not the emulator: the emulator said 0.9 s when the phone took 2.4 s (5.0.0 F2).',
    'DEVELOPER_DIR is unset under launchd; export it before xcodebuild (5.0.0 E1).',
  ]),
  qaqc: withLessons('qaqc', [
    'Settings > Devices: add a duplicate-device probe (The owner reported it on 5.0.1; not reproduced, C14).',
  ]),
  main: withLessons('main', ['DEVELOPER_DIR was unset under launchd; fixed in the engine env (5.0.0 E1).']),
};

export function demoState(now = Date.now()) {
  const at = (minAgo) => new Date(now - minAgo * MIN).toISOString();
  const span = (stages) => Object.fromEntries(stages.map(([s, a, b]) => [s, { started_at: at(a), ended_at: b == null ? null : at(b) }]));
  let m = 0;
  const msg = (minAgo, by, kind, text, extra = {}) => ({ id: `M${++m}`, at: at(minAgo), by, agent: extra.agent ?? null, kind, text, refs: extra.refs ?? [], ...extra });
  const task = (id, title, status, deps, paths, extra = {}) => ({ id, title, desc: extra.desc ?? `${title}. See the release document.`, accept: extra.accept ?? 'Tests pass; the expectations it serves are met in the running app.', deps, paths, status, agent: extra.agent ?? null, attempts: extra.attempts ?? (status === 'todo' ? 0 : 1), remark: extra.remark ?? null, done_at: extra.done ? at(extra.done) : null, reworked: extra.reworked ?? 0 });
  const plan = (ids) => ids.map(([id, title, why]) => ({ id, title, why }));
  const run = (aspect, title, agent, verdict, summary, a, b, failures = [], metrics = null, doc = null) => ({ aspect, title, agent, status: 'done', verdict, summary, metrics, failures, doc, started_at: at(a), ended_at: at(b) });

  // ── 5.0.0: failed QAQC ───────────────────────────────────────────────────
  const r500 = {
    id: '5.0.0', title: 'Core and shells', kind: 'major', parent: null,
    goal: 'nimbusOS installs on Android and macOS, opens to the home screen, signs in, Settings and App Info.',
    stage: 'patched',
    stages: span([['queued', 4320, 4320], ['planning', 4320, 4200], ['tasking', 4200, 4150], ['build', 4150, 3020], ['qaqc', 3020, 2890], ['patched', 2890, null]]),
    ops: [
      { id: 'O1', title: 'Update the cloud', what: 'cd nimbus/cloud && make deploy  # main + router on the droplet, then systemctl restart nimbus-cloud', verify: 'curl https://main.nimbus.app/health shows 5.0.0', status: 'todo', note: null, at: null },
      { id: 'O2', title: 'Rebuild the Mac DMG and the APK', what: 'nimbus/shells: make dmg apk; upload both to gs://nimbus-releases/5.0.0/', verify: 'the bucket lists both; the DMG opens on a clean Mac', status: 'todo', note: null, at: null },
    ],
    doc: 'knowledge/releases/5.0.0/index.html',
    thread: [
      msg(4320, 'lead', 'lead', 'Release 5.0.0 opened for the product owner: Core and shells.'),
      msg(4200, 'lead', 'lead', 'Release document ready. Task manager: split it into the biggest parallel tasks and plan QAQC.', { refs: ['knowledge/releases/5.0.0/index.html'] }),
      msg(4190, 'task-manager', 'remark', 'E3 says "match the mockup": which mockup pages, 01-phone and 02-desktop only, or tablet too?', { agent: 'A3', to: 'product-owner', status: 'resolved', resolution: 'Phone and desktop only in 5.0.0; tablet comes with 5.6.0. Document updated.', resolved_by: 'A4' }),
      msg(4150, 'lead', 'lead', '6 tasks and 5 QAQC aspects. Developer team: take every unblocked task.'),
      msg(3900, 'developer', 'decision', 'UniFFI proc-macros instead of UDL files: one source of truth in Rust.', { agent: 'A5', to: 'task-manager', status: 'resolved', task: 'T1', resolution: 'Accepted.', refs: ['core/src/ffi.rs'] }),
      msg(3860, 'lead', 'lesson', 'Developer had to decide on T1: "UniFFI proc-macros instead of UDL files". Settled: "Accepted." Product owner: update your memory with how the release document missed this.', { to: 'product-owner', status: 'resolved', task: 'T1', resolution: 'Binding style is a developer call; no change to the document.', resolved_by: 'A11' }),
      msg(3020, 'lead', 'lead', 'Build committed: 3f9c2a1e7. QAQC: review it with `git show 3f9c2a1e7`.'),
      msg(2950, 'qaqc', 'qaqc', 'Security: FAIL. Service workers bypass the relay shim. Failures: [major] Service workers fetch() outside the relay shim', { agent: 'A14', aspect: 'security', refs: ['knowledge/releases/5.0.0/qaqc/security.html'] }),
      msg(2930, 'qaqc', 'qaqc', 'Performance: FAIL. Cold start 2.4 s vs 1.0 s. Failures: [major] Cold start 2.4 s on Pixel 7', { agent: 'A15', aspect: 'perf', refs: ['knowledge/releases/5.0.0/qaqc/perf.html'] }),
      msg(2890, 'lead', 'lead', 'QAQC says 5.0.0 needs a patch (Security, Performance). Opened 5.0.1.'),
      msg(2875, 'developer', 'note', 'Lessons from QAQC: F2 and F3 were development (2 lessons in the developer memory); F1 came from the document (remark to the task manager).', { agent: 'A46' }),
      msg(2874, 'developer', 'remark', 'F1: the task said "patch fetch and XHR" because E4 listed only those; service workers, beacons and prefetch were never named.', { agent: 'A46', to: 'task-manager', status: 'resolved', resolution: 'Passed to the product owner; the 5.0.1 document lists every network path.', resolved_by: 'A17' }),
    ],
    tasks: [
      task('T1', 'nimbus-core: registry, stores, UniFFI surface', 'done', [], ['core/'], { agent: 'A5', done: 3800, remark: 'core/ with 41 tests; proc-macros (M5).' }),
      task('T2', 'Android shell: activity, webview host, core binding', 'done', ['T1'], ['shells/android/'], { agent: 'A8', done: 3300 }),
      task('T3', 'macOS shell: window, webview pool, core binding', 'done', ['T1'], ['shells/macos/'], { agent: 'A7', done: 3250, attempts: 3, remark: 'Third try passed after the main orch fixed DEVELOPER_DIR (E1).' }),
      task('T4', 'OS screens: home, dock, App grid, Settings, App Info', 'done', [], ['os-web/'], { agent: 'A6', done: 3100 }),
      task('T5', 'Sign-in and the shared user instance', 'done', [], ['cloud/'], { agent: 'A9', done: 3600 }),
      task('T6', 'Network policy and the relay shim', 'done', ['T1'], ['core/net/', 'os-web/shim/'], { agent: 'A10', done: 3150 }),
    ],
    qaqcPlan: plan([['product', 'Product expectation', 'always'], ['uiux', 'UI/UX review', 'new screens at phone and desktop size'], ['code', 'Code review', 'a new core and two shells'], ['security', 'Security', 'the network policy is new'], ['perf', 'Performance', 'start-time budget in E2']]),
    qaqc: [
      run('product', 'Product expectation', 'A12', 'pass', 'E1, E3 met; E2 and E4 left to Performance and Security.', 3020, 2960),
      run('uiux', 'UI/UX review', 'A13', 'pass', 'Matches 01-phone and 02-desktop; 3 minor spacing notes.', 3020, 2970, [{ id: 'F3', aspect: 'uiux', sev: 'minor', title: 'Dock label baseline 2 px off', detail: 'Phone home screen, every dock icon.', where: 'Home > Dock > App label (os-web/dock/dock.css:41)', proof: 'Label baseline at y=812 px, mockup 01-phone at y=810 px (390x844 screenshot, boundingBox); line-height 18 px hard-coded instead of the type token label.sm (16 px).', expected: 'Baseline 810 px, line-height from label.sm', actual: 'Baseline 812 px, line-height: 18px', shot: null }]),
      run('security', 'Security', 'A14', 'fail', 'Service workers bypass the relay shim.', 3020, 2950, [{ id: 'F1', aspect: 'security', sev: 'major', title: 'Service workers fetch() outside the relay shim', detail: 'Register a SW in an App page; fetch any host.', where: 'os-web/shim/relay.ts:88 patches window.fetch only; core/net/policy.rs:131 never sees worker requests', proof: 'navigator.serviceWorker.register("/sw.js") then fetch("https://example.org") from the worker: HTTP 200 in the device log, no relay entry (adb logcat | grep relay: 0 lines).', expected: 'Every network path of an App page goes through the policy (E4)', actual: 'Service worker fetch reaches any host' }], null, 'knowledge/releases/5.0.0/qaqc/security.html'),
      run('perf', 'Performance', 'A15', 'fail', 'Cold start 2.4 s vs 1.0 s.', 3020, 2930, [{ id: 'F2', aspect: 'perf', sev: 'major', title: 'Cold start 2.4 s on Pixel 7', detail: 'Every SQLite store opens at start.', where: 'core/src/registry.rs:57 opens all 14 stores in Registry::new()', proof: 'am start -W com.example.nimbus/.Main, 20 cold runs on Pixel 7: TotalTime p50 2410 ms, p95 2630 ms; simpleperf: 71 % in rusqlite::Connection::open.', expected: 'Cold start under 1000 ms p50 on Pixel 7 (E2)', actual: '2410 ms p50' }], { 'cold start, Pixel 7': '2.4 s', 'cold start, M1': '0.6 s', 'idle memory': '96 MB' }, 'knowledge/releases/5.0.0/qaqc/perf.html'),
      run('code', 'Code review', 'A16', 'pass', 'Clean; two dead modules to remove.', 3020, 2955),
    ],
    failures: [], notes: null, created_at: at(4320), updated_at: at(2890),
    git: { build: { status: 'done', sha: '3f9c2a1e7b4d08c51a9e2f6b7c3d1e0a9b8c7d6e', at: at(3020), error: null } },
    lessonsDue: [], lessons_at: at(2870),
    story: { video: 'story-500.html', text: '6 tasks, 1 remark, 1 question; QAQC failed Security and Performance, patch 5.0.1 fixed both; $66 over 3 days.', at: at(2860), agent: 'A48' },
  };

  const r501 = {
    id: '5.0.1', title: 'Patch of 5.0.0', kind: 'patch', parent: '5.0.0',
    goal: 'QAQC failed Security, Performance',
    stage: 'achieved',
    stages: span([['queued', 2890, 2890], ['planning', 2890, 2850], ['tasking', 2850, 2830], ['build', 2830, 2600], ['qaqc', 2600, 2470], ['deploy', 2470, 2440], ['knowledge', 2440, 2420], ['achieved', 2420, null]]),
    carried_ops: [{ from: '5.0.0', id: 'O1', title: 'Update the cloud', what: 'cd nimbus/cloud && make deploy' }, { from: '5.0.0', id: 'O2', title: 'Rebuild the Mac DMG and the APK', what: 'make dmg apk; upload to gs://nimbus-releases' }],
    ops: [
      { id: 'O1', title: 'Update the cloud', what: 'cd nimbus/cloud && make deploy  # with the relay policy fix', verify: 'curl https://main.nimbus.app/health shows 5.0.1', status: 'done', note: 'Deployed rev 2026-12-14.3; /health says 5.0.1; relay logs show the worker probe blocked.', agent: 'A49', at: at(2455) },
      { id: 'O2', title: 'Rebuild the Mac DMG and the APK', what: 'nimbus/shells: make dmg apk; upload both to gs://nimbus-releases/5.0.1/', verify: 'the bucket lists both; cold start on Pixel 7 under 1 s', status: 'done', note: 'nimbus-5.0.1.dmg (41 MB) and nimbus-5.0.1.apk (23 MB) uploaded; Pixel 7 cold start 0.8 s.', agent: 'A49', at: at(2442) },
    ],
    doc: 'knowledge/releases/5.0.1/index.html',
    thread: [
      msg(2890, 'lead', 'lead', 'Patch 5.0.1 opened from 5.0.0: QAQC failed Security, Performance. 2 failure(s) to fix: Service workers fetch() outside the relay shim; Cold start 2.4 s on Pixel 7.'),
      msg(2850, 'lead', 'lead', 'Release document ready. Task manager: split it into the biggest parallel tasks and plan QAQC.', { refs: ['knowledge/releases/5.0.1/index.html'] }),
      msg(2700, 'developer', 'decision', 'Service workers are disabled for App origins (WebSettings + CSP worker-src none) instead of routed through the shim.', { agent: 'A19', to: 'task-manager', status: 'resolved', task: 'T1', resolution: 'Accepted: matches the document ("no page path outside the policy").' }),
      msg(2470, 'lead', 'lead', 'QAQC says 5.0.1 works. Product owner: update the Product Knowledge.'),
    ],
    tasks: [
      task('T1', 'Block service workers and every page path around the shim', 'done', [], ['core/net/', 'os-web/shim/'], { agent: 'A19', done: 2650 }),
      task('T2', 'Open stores lazily; measure cold start on Pixel 7 in CI', 'done', [], ['core/store/', 'shells/android/'], { agent: 'A20', done: 2600 }),
    ],
    qaqcPlan: plan([['product', 'Product expectation', 'always'], ['security', 'Security', 'F1'], ['perf', 'Performance', 'F2']]),
    qaqc: [
      run('product', 'Product expectation', 'A21', 'pass', 'All 5.0.0 expectations still met.', 2600, 2540),
      run('security', 'Security', 'A22', 'pass', 'No page path skips the policy (10 probes).', 2600, 2500),
      run('perf', 'Performance', 'A23', 'pass', 'Cold start 0.8 s on Pixel 7.', 2600, 2470, [], { 'cold start, Pixel 7': '0.8 s', 'cold start, M1': '0.4 s', 'idle memory': '71 MB' }, 'knowledge/releases/5.0.1/qaqc/perf.html'),
    ],
    failures: [r500.qaqc[2].failures[0], r500.qaqc[3].failures[0]],
    notes: 'Service workers blocked in App pages; cold start 0.8 s on Pixel 7.',
    next_asked: true, no_story: true, created_at: at(2890), updated_at: at(2420),
    git: {
      build: { status: 'done', sha: 'a81d4c09e2f7b3a6c5d4e3f2a1b0c9d8e7f6a5b4', at: at(2600), error: null },
      ship: { status: 'done', sha: 'c7e2b91f04a3d6e5f8a7b6c5d4e3f2a1b0c9d8e7', tag: 'v5.0.1', shipped: at(2419), cmd: 'git push origin HEAD && git push origin "$JO_TAG"', at: at(2419), error: null },
    },
  };

  // ── 5.1.0: being built ───────────────────────────────────────────────────
  const r510 = {
    id: '5.1.0', title: 'Apps runtime', kind: 'major', parent: null,
    goal: 'An App installs from a local bundle and runs: sealed Frontend, Wasm Backend, permissions, the os.* bridge.',
    stage: 'build',
    stages: span([['queued', 2400, 2400], ['planning', 2400, 2150], ['tasking', 2150, 2060], ['build', 2060, null]]),
    ops: [
      { id: 'O1', title: 'Update the cloud with the App host', what: 'cd nimbus/cloud && make deploy  # adds the Wasm Backend host', verify: 'curl https://main.nimbus.app/health shows 5.1.0 and apps: on', status: 'todo', note: null, at: null },
      { id: 'O2', title: 'Rebuild the Mac DMG and the APK', what: 'nimbus/shells: make dmg apk; upload both to gs://nimbus-releases/5.1.0/', verify: 'Hello installs from a local bundle on both', status: 'todo', note: null, at: null },
    ],
    doc: 'knowledge/releases/5.1.0/index.html',
    thread: [
      msg(2400, 'lead', 'lead', 'Release 5.1.0 opened for the product owner: Apps runtime.'),
      msg(2150, 'lead', 'lead', 'Release document ready. Task manager: split it into the biggest parallel tasks and plan QAQC.', { refs: ['knowledge/releases/5.1.0/index.html'] }),
      msg(2140, 'task-manager', 'remark', 'E4: is a tier 2 decision kept after an App update that adds no permission? The document does not say.', { agent: 'A26', to: 'product-owner', status: 'resolved', resolution: 'Kept (The owner answered Q3). E4 updated.', resolved_by: 'A27' }),
      msg(2060, 'lead', 'lead', '8 tasks and 5 QAQC aspects. Developer team: take every unblocked task.'),
      msg(1500, 'developer', 'decision', 'Bridge messages are CBOR, not JSON: half the size, 3x faster to decode.', { agent: 'A29', to: 'task-manager', status: 'resolved', task: 'T1', resolution: 'Accepted.', refs: ['core/bridge/codec.rs'] }),
      msg(1450, 'lead', 'lesson', 'Developer had to decide on T1: "Bridge messages are CBOR". Settled: "Accepted." Product owner: update your memory with how the release document missed this.', { to: 'product-owner', status: 'resolved', task: 'T1', resolution: 'Wire formats are a developer call; the document now names the budget (5 ms) only.', resolved_by: 'A31' }),
      msg(42, 'developer', 'remark', 'T6 cannot be built as written: App Info needs the per-App API log that T5 does not record.', { agent: 'A40', to: 'task-manager', status: 'open', task: 'T6' }),
      msg(4, 'developer', 'remark', 'Does a removed App keep its Inbox items? The release document does not say.', { agent: 'A47', to: 'product-owner', status: 'open', task: 'T7' }),
      msg(18, 'developer', 'decision', 'os.sql runs each statement in its own transaction unless the App opens one; the document does not say.', { agent: 'A43', to: 'task-manager', status: 'open', task: 'T5' }),
    ],
    tasks: [
      task('T1', 'os.* bridge: Frontend <-> core <-> Backend', 'done', [], ['core/bridge/', 'os-web/bridge/'], { agent: 'A29', done: 1400, remark: 'Round trip 1.8 ms on Pixel 7. Decision M14.' }),
      task('T2', 'Bundle format, verify, install from Files', 'done', [], ['core/bundle/'], { agent: 'A30', done: 1650 }),
      task('T3', 'Wasm Backend host on wasmtime, WASI p1', 'doing', ['T1'], ['core/wasm/'], { agent: 'A41' }),
      task('T4', 'Permissions: tiers, the ask sheet, per-App decisions', 'doing', ['T1'], ['core/perms/', 'os-web/perms/'], { agent: 'A42' }),
      task('T5', 'os.kv, os.fs, os.sql, os.notify, os.net', 'doing', ['T1'], ['core/api/'], { agent: 'A43' }),
      task('T6', 'App Info: APIs used, storage, decisions', 'rejected', ['T4', 'T5'], ['os-web/appinfo/'], { agent: null, attempts: 1 }),
      task('T7', 'nimbus CLI: build and pack a bundle', 'doing', ['T2'], ['cli/'], { agent: 'A47' }),
      task('T8', 'Hello App end to end on Android and macOS', 'todo', ['T3', 'T6', 'T7'], ['apps/hello/', 'tests/e2e/']),
    ],
    qaqcPlan: plan([['product', 'Product expectation', 'always'], ['security', 'Security', 'the sandbox walls are new'], ['perf', 'Performance', 'the 5 ms call budget in E3'], ['uiux', 'UI/UX review', 'the ask sheet and App Info'], ['code', 'Code review', 'a new runtime']]),
    qaqc: [], failures: [], notes: null, created_at: at(2400), updated_at: at(18),
  };

  // ── agents ───────────────────────────────────────────────────────────────
  const agent = (id, role, job, rel, extra = {}) => ({
    id, role, job, release: rel, task: extra.task ?? null, aspect: extra.aspect ?? null, chat: extra.chat ?? null,
    status: extra.status ?? 'done', session_id: `demo-${id}`, pid: extra.status === 'running' ? 40000 + Number(id.slice(1)) : null,
    runs: extra.runs ?? 1, resumes: extra.resumes ?? 0, started_at: at(extra.a ?? 100), run_started_at: at(extra.r ?? extra.a ?? 100),
    last_output_at: at(extra.o ?? extra.b ?? 0), ended_at: extra.b != null ? at(extra.b) : null, cost_usd: extra.cost ?? 1.2,
    summary: extra.summary ?? null, question: extra.question ?? null, waiting_on: extra.waiting_on ?? null, demo_log: extra.log ?? null,
    ...(extra.todo ? { todo: td(extra.todo), todo_at: at(extra.o ?? 1) } : {}),
  });
  // 'x' done, '>' doing, '-' skipped, else todo
  const td = (l) => l.map((t) => ({ text: t.replace(/^[x>-] /, ''), status: t.startsWith('x ') ? 'done' : t.startsWith('> ') ? 'doing' : t.startsWith('- ') ? 'skipped' : 'todo' }));
  const agents = [
    agent('A1', 'product-owner', 'intake', null, { chat: 'C1', a: 4460, b: 4330, cost: 11.8, runs: 3, summary: 'Product Knowledge written (6 files); roadmap of 6; asked for 5.0.0.' }),
    agent('A2', 'product-owner', 'plan', '5.0.0', { a: 4320, b: 4200, cost: 4.1, summary: 'Release document: 4 expectations, mock, tokens.' }),
    agent('A3', 'task-manager', 'tasking', '5.0.0', { a: 4200, b: 4150, cost: 2.3, runs: 2, summary: '6 tasks, 5 QAQC aspects.' }),
    agent('A4', 'product-owner', 'remarks', '5.0.0', { a: 4190, b: 4185, cost: 0.6, summary: 'Answered the mockup question.' }),
    agent('A5', 'developer', 'build', '5.0.0', { task: 'T1', a: 4150, b: 3800, cost: 7.4, runs: 2, summary: 'nimbus-core, 41 tests.' }),
    agent('A6', 'developer', 'build', '5.0.0', { task: 'T4', a: 4150, b: 3100, cost: 9.3, summary: 'OS screens.' }),
    agent('A7', 'developer', 'build', '5.0.0', { task: 'T3', a: 3800, b: 3250, cost: 8.8, runs: 3, summary: 'macOS shell.' }),
    agent('A8', 'developer', 'build', '5.0.0', { task: 'T2', a: 3800, b: 3300, cost: 7.1, summary: 'Android shell.' }),
    agent('A9', 'developer', 'build', '5.0.0', { task: 'T5', a: 4150, b: 3600, cost: 6.2, summary: 'Sign-in.' }),
    agent('A10', 'developer', 'build', '5.0.0', { task: 'T6', a: 3800, b: 3150, cost: 5.5, summary: 'Network policy.' }),
    agent('A11', 'product-owner', 'remarks', '5.0.0', { a: 3860, b: 3855, cost: 0.4, summary: 'Lesson noted.' }),
    ...r500.qaqc.map((q) => agent(q.agent, 'qaqc', 'qaqc', '5.0.0', { aspect: q.aspect, a: 3020, b: 2950, cost: 2.6, summary: q.summary })),
    agent('A17', 'task-manager', 'remarks', '5.0.0', { a: 3880, b: 3870, cost: 0.5, summary: 'Accepted the UniFFI decision.' }),
    agent('A48', 'task-manager', 'story', '5.0.0', { a: 2885, b: 2860, cost: 1.4, summary: 'The story of 5.0.0: one video.' }),
    agent('A46', 'developer', 'lessons', '5.0.0', { a: 2888, b: 2870, cost: 0.9, summary: '2 lessons in memory (F2, F3); F1 sent to the task manager.' }),
    agent('A18', 'product-owner', 'plan', '5.0.1', { a: 2890, b: 2850, cost: 1.9, summary: 'Patch document for F1, F2; lesson in memory.' }),
    agent('A19', 'developer', 'build', '5.0.1', { task: 'T1', a: 2830, b: 2650, cost: 3.9, summary: 'Service workers blocked.' }),
    agent('A20', 'developer', 'build', '5.0.1', { task: 'T2', a: 2830, b: 2600, cost: 4.4, summary: 'Lazy stores; 0.8 s.' }),
    ...r501.qaqc.map((q) => agent(q.agent, 'qaqc', 'qaqc', '5.0.1', { aspect: q.aspect, a: 2600, b: 2480, cost: 1.5, summary: q.summary })),
    agent('A49', 'developer', 'deploy', '5.0.1', { a: 2470, b: 2440, cost: 1.9, summary: 'O1 cloud deployed (5.0.1), O2 DMG + APK in the bucket.' }),
    agent('A24', 'product-owner', 'knowledge', '5.0.1', { a: 2440, b: 2420, cost: 2.7, summary: 'Product Knowledge up to date; release notes.' }),
    agent('A25', 'product-owner', 'next', '5.0.1', { a: 2410, b: 2400, cost: 0.6, summary: 'Asked for 5.1.0 Apps runtime.' }),
    agent('A26', 'task-manager', 'tasking', '5.1.0', { a: 2150, b: 2060, cost: 3.1, runs: 2, summary: '8 tasks, 5 QAQC aspects.' }),
    agent('A27', 'product-owner', 'remarks', '5.1.0', { a: 2140, b: 2100, cost: 0.9, summary: 'Asked the owner (Q3), answered E4.' }),
    agent('A28', 'qaqc', 'bug', '5.0.1', { chat: 'C12', a: 2300, b: 2280, cost: 1.1, summary: 'Could not reproduce on 5.0.1; duplicate-device probe added to memory.' }),
    agent('A29', 'developer', 'build', '5.1.0', { task: 'T1', a: 2060, b: 1400, cost: 9.1, runs: 2, summary: 'The bridge, 1.8 ms round trip.' }),
    agent('A30', 'developer', 'build', '5.1.0', { task: 'T2', a: 2060, b: 1650, cost: 5.3, summary: 'Bundles install from Files.' }),
    agent('A31', 'product-owner', 'remarks', '5.1.0', { a: 1450, b: 1440, cost: 0.4, summary: 'Lesson noted.' }),
    agent('A32', 'product-owner', 'feature', null, { chat: 'C15', a: 1300, b: 1290, cost: 0.8, summary: 'Hide-on-scroll dock goes into 5.1.0 as E7.' }),
    agent('A40', 'developer', 'build', '5.1.0', { task: 'T6', a: 60, b: 42, cost: 1.9, summary: 'Rejected T6: needs the API log from T5.' }),
    agent('A41', 'developer', 'build', '5.1.0', { task: 'T3', status: 'running', a: 1400, r: 38, o: 0.2, runs: 2, resumes: 1, cost: 8.7, todo: ['x Read T3 and the runtime section of the document', 'x WASI fd_write with tests', '> os_call host import: CBOR to the bridge', 'Run the Hello App end to end', 'Review and finish'], log: [
      { kind: 'say', text: 'Resumed after the 120-minute limit. WASI fd_write works; next the os_call host import.' },
      { kind: 'tool', text: 'Bash cargo test -p nimbus-wasm' },
      { kind: 'say', text: '23 tests pass. Adding os_call, which hands CBOR to the bridge.' },
      { kind: 'tool', text: 'Edit core/wasm/src/host.rs' },
    ] }),
    agent('A42', 'developer', 'build', '5.1.0', { task: 'T4', status: 'running', a: 1395, r: 95, o: 0.5, cost: 6.4, todo: ['x Read T4 and the permissions mock', 'x Silent tier 1 grants', '> Tier 2 ask sheet (os-web/perms/sheet.ts)', 'Revoke from App Info', 'Tests and review'], log: [
      { kind: 'say', text: 'Tier 1 grants are silent; tier 2 opens the sheet. Building the sheet from the mock in the release document.' },
      { kind: 'tool', text: 'Agent Compare the ask sheet with the release document mock' },
      { kind: 'tool', text: 'Write os-web/perms/sheet.ts' },
    ] }),
    agent('A43', 'developer', 'build', '5.1.0', { task: 'T5', status: 'running', a: 1390, r: 61, o: 0.1, cost: 7.9, todo: ['x Read T5 and apis.md', 'x os.kv with tests', 'x os.fs with tests', '> os.sql: one SQLite file per App', 'API log for T6', 'Review and finish'], log: [
      { kind: 'say', text: 'os.kv and os.fs done with tests. os.sql: one SQLite file per App.' },
      { kind: 'tool', text: 'Bash jo thread post --kind decision "os.sql runs each statement in its own transaction..."' },
      { kind: 'tool', text: 'Bash cargo test -p nimbus-api sql' },
    ] }),
    agent('A44', 'task-manager', 'remarks', '5.1.0', { status: 'running', a: 6, r: 6, o: 0.3, cost: 0.4, todo: ['x Read both remarks', '> Move the API log into T5', 'Make T6 depend on T5', 'Answer A43 on os.sql'], log: [
      { kind: 'say', text: 'Two remarks for me: the T6 rejection and the os.sql decision.' },
      { kind: 'tool', text: 'Bash jo show 5.1.0' },
      { kind: 'say', text: 'T6 is right: App Info needs the API log. Moving the log into T5 and making T6 depend on it.' },
    ] }),
    agent('A47', 'developer', 'build', '5.1.0', { task: 'T7', status: 'waiting', a: 70, b: 4, cost: 2.2, todo: ['x Read T7', 'x Inbox list and swipe actions', '> Removed App: what happens to its items (asked the product owner)', 'Tests and review'], waiting_on: [r510.thread.find((m) => m.agent === 'A47').id], summary: 'Waits for the product owner: does a removed App keep its Inbox items?', log: [
      { kind: 'say', text: 'T7 is built except one case: what happens to the Inbox items of a removed App. The release document does not say.' },
      { kind: 'tool', text: 'Bash jo remark --to product-owner "Does a removed App keep its Inbox items?"' },
    ] }),
    agent('A45', 'product-owner', 'feature', null, { status: 'waiting', chat: 'C19', a: 30, b: 25, cost: 1.3, question: 'Q4', summary: 'Asked the owner how 5.2.0 Sync behaves on mobile data.' }),
  ];

  // ── the owner's chat with the lead ───────────────────────────────────────────
  let c = 0;
  const say = (minAgo, from, text, extra = {}) => ({ id: `C${++c}`, at: at(minAgo), from, text, ...extra });
  const talk = (minAgo, id, ag, kind, text, extra = {}) => say(minAgo, 'agent', text, { kind, talk: id, agent: ag, role: agents.find((a) => a.id === ag).role, ...extra });
  const chat = [
    say(4470, 'owner', 'Build me Nimbus v5. Everything we decided is in the zip: the repository, the verdicts, the mockups. Skip the App ideas, I build those.', { kind: 'feature', status: 'done', attachments: ['nimbus-v5.zip'] }),
    say(4470, 'lead', 'Feature noted. The product owner takes it from here; I will bring you their questions.', { kind: 'ack' }),
    say(4440, 'lead', 'The product owner needs 2 decisions: Two decisions before the roadmap', { kind: 'question', question: 'Q1' }),
    say(4392, 'owner', 'Answered 2 decisions.', { kind: 'answer', question: 'Q1' }),
    say(4392, 'lead', 'Passed your answers to the product owner.', { kind: 'ack' }),
    say(4335, 'lead', 'We expect the roadmap of 6 releases.', { kind: 'roadmap' }),
    say(4320, 'lead', 'Release 5.0.0 started: Core and shells (1 of 6).', { kind: 'release', release: '5.0.0' }),
    say(2890, 'lead', '5.0.0 did not pass QAQC (Security, Performance); patch 5.0.1 is under way.', { kind: 'release', release: '5.0.1' }),
    say(2860, 'lead', 'How 5.0.0 went: 6 tasks, 1 remark, 1 question; QAQC failed Security and Performance, patch 5.0.1 fixed both; $66 over 3 days.', { kind: 'story', release: '5.0.0', video: 'story-500.html' }),
    say(2420, 'lead', '5.0.1 is achieved (Core and shells). Service workers blocked in App pages; cold start 0.8 s on Pixel 7. Try it and tell me what you find.', { kind: 'release', release: '5.0.1' }),
    say(2310, 'owner', 'Settings > Devices showed my Mac twice once.', { kind: 'bug', status: 'done', outcome: 'Could not reproduce on 5.0.1.' }),
    say(2310, 'lead', 'Bug noted. QAQC reproduces it first, then it becomes a patch release.', { kind: 'ack' }),
    say(2280, 'lead', 'QAQC could not reproduce your bug: Could not reproduce on 5.0.1; duplicate-device probe added to memory.', { kind: 'ack' }),
    say(2400, 'lead', 'Release 5.1.0 started: Apps runtime (2 of 6).', { kind: 'release', release: '5.1.0' }),
    say(2120, 'lead', 'The product owner needs 1 decision: Permissions after an App update', { kind: 'question', question: 'Q3' }),
    say(2105, 'owner', 'Answered 1 decision.', { kind: 'answer', question: 'Q3' }),
    say(1310, 'owner', 'The dock should hide when I scroll the App grid.', { kind: 'feature', status: 'done', outcome: 'Goes into 5.1.0 as E7.' }),
    say(1310, 'lead', 'Feature noted. The product owner takes it from here; I will bring you their questions.', { kind: 'ack' }),
    say(32, 'owner', 'Sync should feel instant between my phone and Mac.', { kind: 'feature', status: 'working' }),
    say(32, 'lead', 'Feature noted. The product owner takes it from here; I will bring you their questions.', { kind: 'ack' }),
    talk(152, 'K1', 'A42', 'join', 'Try the permission sheet on your Pixel'),
    talk(152, 'K1', 'A42', 'say', 'The ask sheet is on your Pixel. Open Hello and tap Photo: does the sheet cover the dock?', { options: ['Covers it', 'Dock is visible'] }),
    say(149, 'owner', 'dock is visible but the Allow button is too close to the edge', { kind: 'talk', to: ['A42'], read: ['A42'] }),
    talk(141, 'K1', 'A42', 'say', 'Moved up 12 px, new build is on the phone. Better?', { options: ['Yes', 'No'] }),
    say(140, 'owner', 'yes', { kind: 'talk', to: ['A42'], read: ['A42'] }),
    talk(139, 'K1', 'A42', 'leave', 'Allow button sits 12 px higher; the owner checked it on the Pixel.', { by: 'agent' }),
    talk(25, 'K2', 'A45', 'join', 'How 5.2.0 Sync behaves'),
    talk(25, 'K2', 'A45', 'question', 'How 5.2.0 Sync behaves', { question: 'Q4' }),
    talk(9, 'K3', 'A43', 'join', 'A failed os.sql migration'),
    talk(9, 'K3', 'A43', 'say', 'When an App update breaks its own database, should T5 keep the old data or start empty?', { options: ['Keep the old data', 'Start empty'] }),
    say(6, 'owner', 'keep it, never lose data', { kind: 'talk', to: ['A43'], read: ['A43'] }),
    talk(2, 'K3', 'A43', 'say', 'Done: the old data stays and the App opens read only. One more: show a message in the App, or only in App Info?', { options: ['In the App', 'Only App Info'] }),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  // Ids follow time order, as they would live.
  const remap = new Map();
  chat.forEach((x, i) => { remap.set(x.id, `C${i + 1}`); x.id = `C${i + 1}`; });
  for (const a of agents) if (a.chat) a.chat = remap.get(a.chat) ?? a.chat;
  const feat = chat.find((x) => x.text.startsWith('Sync should'));
  agents.find((a) => a.id === 'A45').chat = feat.id;
  agents.find((a) => a.id === 'A1').chat = chat[0].id;
  agents.find((a) => a.id === 'A28').chat = chat.find((x) => x.kind === 'bug').id;
  agents.find((a) => a.id === 'A32').chat = chat.find((x) => x.text.startsWith('The dock')).id;

  const questions = [
    { id: 'Q1', at: at(4440), from: 'product-owner', agent: 'A1', release: null, text: 'Two decisions before the roadmap', video: 'q-sync.html', status: 'answered', answered_at: at(4392),
      form: [{ id: 'platforms', q: 'Which platforms ship first?', options: ['Android and macOS', 'Android only', 'Everything at once'], recommended: 0, why: '' }, { id: 'vm', q: 'Is the cloud VM (os.vm) in the first roadmap?', options: ['In the roadmap', 'After 1.0'], recommended: 0, why: '' }],
      answers: { platforms: 'Android and macOS', vm: 'In the roadmap, last' }, answer: '- Which platforms ship first?\n  -> Android and macOS\n- Is the cloud VM (os.vm) in the first roadmap?\n  -> In the roadmap, last', note: null },
    { id: 'Q3', at: at(2120), from: 'product-owner', agent: 'A27', release: '5.1.0', text: 'Permissions after an App update', video: 'q-sync.html', status: 'answered', answered_at: at(2105),
      form: [{ id: 'keep', q: 'Is a permission kept after an update that adds none?', options: ['Keep it', 'Ask again'], recommended: 0, why: '' }], answers: { keep: 'Keep it' }, answer: 'Keep it', note: null },
    { id: 'Q4', talk: 'K2', at: at(25), from: 'product-owner', agent: 'A45', release: null, text: 'How 5.2.0 Sync behaves', video: 'q-sync.html', status: 'open', answer: null, answers: null,
      form: [
        { id: 'mobile', q: 'Does a phone sync over mobile data by default?', options: ['Mobile data on', 'Wi-Fi only until allowed', 'Ask on first sync'], recommended: 2, why: 'Photos can be large; most plans are capped' },
        { id: 'lan', q: 'When phone and Mac share a Wi-Fi, do they sync directly?', options: ['Yes, LAN first', 'No, always through the cloud'], recommended: 0, why: 'LAN is instant and free; the cloud is the fallback' },
        { id: 'conflict', q: 'Two devices edit the same note offline. What does the person see?', options: ['Merged silently', 'Merged, with a dot on the note', 'Asked to pick'], recommended: 1, why: '' },
      ] },
  ];
  const escalations = [
    { id: 'E1', key: 'task:5.0.0:T3', at: at(3400), text: '5.0.0 T3 failed 3 times: xcodebuild cannot find the macOS SDK.', status: 'closed', release: '5.0.0', fix: 'DEVELOPER_DIR was unset under launchd; set it in the engine env and in developer memory. Retried, passed.', closed_at: at(3330) },
  ];
  const ev = (minAgo, kind, text, rel = null) => ({ at: at(minAgo), kind, text, release: rel });
  const events = [
    ev(4470, 'chat', 'The owner sent a feature'), ev(4460, 'agent', 'A1 product-owner started: intake'), ev(4335, 'roadmap', 'Roadmap: 6 release(s)'),
    ev(4320, 'release', '5.0.0 opened: Core and shells', '5.0.0'), ev(4200, 'stage', '5.0.0 -> Task manager splits tasks and plans QAQC', '5.0.0'),
    ev(4150, 'stage', '5.0.0 -> Developer team builds', '5.0.0'), ev(3820, 'agent', 'A5 timeout; resuming (1/4)', '5.0.0'),
    ev(3400, 'escalation', 'Main orch woken: 5.0.0 T3 failed 3 times', '5.0.0'), ev(3330, 'escalation', 'E1 closed: DEVELOPER_DIR fixed', '5.0.0'),
    ev(3020, 'stage', '5.0.0 -> QAQC team checks', '5.0.0'), ev(3020, 'git', '5.0.0 build committed 3f9c2a1e7', '5.0.0'),
    ev(2870, 'agent', 'A46 developer lessons done: 2 lessons, 1 remark', '5.0.0'), ev(2600, 'git', '5.0.1 build committed a81d4c09e', '5.0.1'),
    ev(2419, 'git', '5.0.1 tagged v5.0.1 and shipped', '5.0.1'), ev(2890, 'release', '5.0.1 opened as a patch of 5.0.0', '5.0.1'),
    ev(2600, 'stage', '5.0.1 -> QAQC team checks', '5.0.1'), ev(2420, 'stage', '5.0.1 -> Achieved', '5.0.1'),
    ev(2400, 'release', '5.1.0 opened: Apps runtime', '5.1.0'), ev(2060, 'stage', '5.1.0 -> Developer team builds', '5.1.0'),
    ev(1400, 'agent', 'A29 developer build done: the bridge', '5.1.0'), ev(42, 'agent', 'A40 developer rejected T6', '5.1.0'),
    ev(38, 'agent', 'A41 timeout; resuming (1/4)', '5.1.0'), ev(25, 'question', 'product-owner asks the owner: 5.2.0 sync over mobile data?'),
    ev(6, 'agent', 'A44 task-manager started: remarks', '5.1.0'),
  ];

  return {
    version: 2,
    engine: { paused: false, stopped: null, pid: 4242, started_at: at(4470), heartbeat_at: at(0), rate_limited_until: null, error: null },
    roadmap: { n: 6, set_at: at(4335), note: null },
    setup: { done: true, at: at(4480), by: 'owner', summary: null }, // set up before its first release: the Lead room shows (1.2.7 S1)
    talks: [
      { id: 'K1', agent: 'A42', role: 'developer', release: '5.1.0', task: 'T4', topic: 'Try the permission sheet on your Pixel', status: 'closed', at: at(152), asks_at: null, closed_at: at(139), closed_by: 'agent', outcome: 'Allow button sits 12 px higher.' },
      { id: 'K2', agent: 'A45', role: 'product-owner', release: null, task: null, topic: 'How 5.2.0 Sync behaves', status: 'open', at: at(25), asks_at: at(25) },
      { id: 'K3', agent: 'A43', role: 'developer', release: '5.1.0', task: 'T5', topic: 'A failed os.sql migration', status: 'open', at: at(9), asks_at: at(2) },
    ],
    rnd: { seq: { session: 2, msg: 6 }, sessions: [ // the owner's own agent, outside the team
      { id: 'R2', pinned: 1, title: 'Is cr-sqlite fast enough for 10k notes?', created_at: at(40), updated_at: at(1), session_id: 'demo-r2', started: true, status: 'running', pid: null, runs: 2, cost_usd: 1.84, activity: 'Bash: cargo bench in the clone (nimbus-sync, 10k rows)', todo: [{ text: 'Clone the repo', status: 'done' }, { text: 'Bench 10k-row merge on the Mac', status: 'done' }, { text: 'Same bench on the emulator', status: 'doing' }, { text: 'Write the verdict for the owner', status: 'todo' }], messages: [
        { id: 'r4', at: at(40), from: 'owner', text: 'Is cr-sqlite fast enough for 10k notes on the Pixel? Measure, do not guess.', attachments: [], sent: true },
        { id: 'r5', at: at(31), from: 'rnd', text: 'Plan:\n\n1. Clone the repo (done: `Manager-rnd/R2`).\n2. Bench `nimbus-sync` merge of 10k rows on the Mac first.\n3. Then the same on the emulator.\n\nMac result: **10k inserts 0.9 s, merge of 10k changes 1.4 s.** Emulator run is next.' },
        { id: 'r6', at: at(2), from: 'owner', text: 'Also try 50k.', attachments: [], sent: true },
      ] },
      { id: 'R1', title: 'Feature definition: shared lists', created_at: at(300), updated_at: at(250), session_id: 'demo-r1', started: true, status: 'idle', pid: null, runs: 1, cost_usd: 0.62, activity: null, messages: [
        { id: 'r1', at: at(300), from: 'owner', text: 'Define shared lists between two people: what it is, what it is not, the first version.', attachments: [], sent: true },
        { id: 'r2', at: at(290), from: 'rnd', text: '**Shared lists, v1**\n\n- Two or more accounts edit one list; every change syncs like any App data.\n- Not in v1: comments, roles, public links.\n- Open question for you: does a removed person keep a copy?\n\nI only read the Sync and Permissions verdicts; nothing was built.' },
        { id: 'r3', at: at(250), from: 'sys', text: 'Stopped.' },
      ] },
    ] },
    chat, releases: [r500, r501, r510], agents, questions, escalations, events,
    seq: { agent: 47, question: 4, escalation: 1, msg: m, chat: chat.length, failure: 3 },
    memory,
  };
}

/** A store-like object the server can serve, with a little life in it. */
export function createDemo() {
  let state = demoState();
  const listeners = new Set();
  const notify = () => { for (const l of listeners) l(state); };
  const lines = [
    { kind: 'tool', text: 'Bash cargo test --workspace' },
    { kind: 'say', text: 'Tests pass. Checking the release document expectation before moving on.' },
    { kind: 'tool', text: 'Agent Review my diff against the release document' },
    { kind: 'tool', text: 'Read knowledge/runtime.md' },
    { kind: 'say', text: 'One case left: a refused permission must reject the call with PermissionDenied, not hang.' },
    { kind: 'tool', text: 'Edit core/perms/src/lib.rs' },
  ];
  let n = 0;
  setInterval(() => {
    n += 1;
    const now = new Date().toISOString();
    state.engine.heartbeat_at = now;
    const running = state.agents.filter((a) => a.status === 'running' && a.id !== 'A43');
    const a = running[n % running.length];
    a.last_output_at = now;
    a.cost_usd = Math.round((a.cost_usd + 0.03) * 100) / 100;
    a.demo_log.push(lines[n % lines.length]);
    if (a.demo_log.length > 30) a.demo_log.shift();
    if (n % 200 === 0) state = demoState();
    notify();
  }, 3000).unref();
  return {
    get state() { return state; },
    save() { notify(); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
