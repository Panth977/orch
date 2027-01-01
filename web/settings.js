// Home Settings: one page of orch-wide settings, the same for every project (release 1.0.0, "Orch-wide settings").
//
//   window.orchSettings = { view(ctx) -> html, bind(root, ctx) }      mounted by web/app.js on home #/settings
//
//   view   a skeleton that never changes, so the page's put() never replaces it (stable render, ST5)
//   bind   called after every render; fills each part in place and touches only what changed: a field's value is
//          set only when the stored value changed and the field is not being typed in
//
// Sections, in order, each with its anchor: Agents, Voice, Voice notes, Bell (and Commit author), Offline, Address,
// Owner-test runner (#/settings/<id>).
// A field saves on blur, on Enter, and at once for a switch or a choice, through the home command settings.set;
// "Saved" shows for 2 s; a refusal shows the engine's rule in red ("Between 1 and 16. Not saved.") and the stored
// value stays. Offline (the engine away) every field is read only with "Needs orch to be running".
// Build cache limit (1.9.0 B6) saves only with its own Save button; the line under it is cacheLine() (the last sweep's
// size from home /api/state buildCache), and on an engine whose settings have no buildCacheGB it stays read only.
// Settings > Offline asks the service worker (web/sw.js) what it holds: orch:usage, orch:save-all, orch:clear-media.
// A payload without `orch` (an engine before 1.0.0) shows only what works without it: Voice and Offline.
// The owner rule (1.10.0 S6): an engine that applies it to every key says so with settingsOwnerRule: true in home
// /api/state. With it and the agent mark off (markOff) the engine cannot tell the owner from an agent, so every
// orch-wide field is read only and each section with one says OWNER_TEXT.markOff under its head. Without the flag (an
// engine before 1.10.0) the page draws as 1.9.1.
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // B1: no browser autofill pop-up on any box (the same attributes as web/app.js NOFILL; test/no-autofill.test.mjs)
  const NOFILL = 'autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-form-type="other"';

  // Agent CLI providers (lib/provider.mjs) and permission modes (lib/settings.mjs).
  const PROVIDERS = ['claude', 'agy'];
  const PROVIDER_LABEL = { claude: 'claude (Claude Code)', agy: 'agy (Antigravity)' };
  const MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan'];

  // [key, label, control, default, hint]. Controls: text, number, choice, provider, switch, path, gb (a number in GB with Save). Defaults as the release
  // document's "Every field" table; a path's default is the engine's own (shown from the payload).
  const SECTIONS = [
    ['agents', 'Agents', 'How every project\'s team runs. A change applies from each project\'s next job; a running job keeps its values.', [
      ['provider', 'Provider', 'provider', 'claude', 'Which coding agent CLI runs jobs (claude or agy). Switching copies paused agents\' transcripts so they carry on.'],
      ['model', 'Model', 'text', 'opus', 'Not empty, at most 80 characters. Claude aliases (opus, sonnet, haiku) map automatically on agy.'],
      ['rndModel', 'R&D model', 'text', '', 'Empty: the same as Model.'],
      ['permissionMode', 'Permission mode', 'choice', 'bypassPermissions', 'How the agent asks before it acts.'],
      ['maxAgents', 'Agents at once', 'number', 8, '1 to 16, per project.'],
      ['maxDevs', 'Developers at once', 'number', 4, '1 to Agents at once.'],
      ['runTimeoutMin', 'Run limit, minutes', 'number', 120, '10 to 600. Then the run is stopped and resumed.'],
      ['defaultAnswerMin', 'Forms go on after, minutes', 'number', 20, '1 to 1440. Then a form goes on with its recommended answers.'],
      ['remarkBatchMin', 'Remark batch, minutes', 'number', 30, '0 to 240. Remarks wait this long to be settled together.'],
      ['buildCache', 'Shared build caches', 'switch', true, 'Compiler and package caches shared by every agent.'],
      // 1.9.0 B6: the cap of those caches, in GB, with its own Save; the line under it is cacheLine() (no fixed hint).
      ['buildCacheGB', 'Build cache limit', 'gb', 10, ''],
      ['rndClones', 'R&D clones', 'text', '<repo>-rnd', '<repo> stands for each project\'s repository.'],
    ]],
    ['voice', 'Voice', 'Read-aloud, one voice for home and every project.', [
      ['tsvgPlayer', 'TSVG player', 'path', '', 'Plays the TSVG videos and voices tiny-voca.'],
    ]],
    ['voice-notes', 'Voice notes', 'A voice note in a chat is written out on this Mac.', [
      ['whisperBin', 'whisper', 'path', '', 'whisper.cpp\'s whisper-cli.'],
      ['whisperModel', 'whisper model', 'path', '', 'A ggml model file.'],
      ['ffmpegBin', 'ffmpeg', 'path', '', 'Converts the recording for whisper.'],
    ]],
    ['bell', 'Bell', 'This Mac rings when a form or an agent in the main room waits for you.', [
      ['bell', 'Ring when the owner is needed', 'switch', true, ''],
      ['bellEveryMin', 'Ring again every, minutes', 'number', 60, '5 to 1440.'],
      // Who signs the lead's commits in a repository with no git email (1.1.0 S2): the engine checks Name <email>.
      ['commitAuthor', 'Commit author', 'text', 'orch <orch@noreply.invalid>', 'Used when a repository has no git email of its own.'],
    ]],
    ['offline', 'Offline', 'What this device keeps so orch opens with the engine away.', []],
    ['address', 'Address', 'Where orch is reached. Set in config.json; shown here.', []],
    // 1.6.0 P1: last. Its switch is not a FIELDS row: Off to On asks in a dialog first, and a refusal is a toast.
    ['owner-tests', 'Owner-test runner', 'Lets QAQC and developers run their owner-only test scripts at normal priority in a closed run folder, instead of asking you in the room.', []],
  ];
  const FIELDS = SECTIONS.flatMap(([, , , f]) => f);
  // Fields whose refusal shows in red on its own line under the hint (a long rule), not beside the field.
  const REFUSED_UNDER = new Set(['commitAuthor', 'buildCacheGB']);
  // Fields that save only with their own Save button: never on blur, and Enter sends nothing (1.9.0 B6).
  const SAVE_BUTTON = new Set(['buildCacheGB']);
  const NEEDS_ORCH = new Set(['agents', 'voice-notes', 'bell', 'address']);
  // Sections whose fields save an orch-wide key and so carry the shared mark-off line (1.10.0 S6). The Owner-test
  // runner keeps its own line (otState), and Offline and Address save nothing on the engine.
  const MARK_LINE = new Set(['agents', 'voice', 'voice-notes', 'bell']);
  const SAVED_MS = 2000;

  // ── the look: injected once, so web/app.css needs nothing ──
  const CSS = `
.oset { max-width: 860px; }
.oset > h2 { font-size: 20px; }
.oset .onav { display: flex; flex-wrap: wrap; gap: 6px; margin-top: -6px; }
.oset .onav a { color: var(--text2); text-decoration: none; font-size: 13px; padding: 5px 11px; border: 1px solid var(--line); border-radius: 6px; background: var(--bg2); }
.oset .onav a:hover, .oset .onav a.on { color: var(--text); border-color: var(--line2); background: var(--panel3); }
.oset .osec { scroll-margin-top: 12px; display: flex; flex-direction: column; gap: 12px; }
.oset .osec[hidden] { display: none; }
.oset .osec h3 { margin: 6px 0 0; font-size: 16px; }
.oset .osec > p { margin: -6px 0 0; }
.oset .ofl { display: grid; grid-template-columns: 220px minmax(0, 1fr); gap: 4px 16px; align-items: center; padding: 10px 0; border-top: 1px solid var(--line); }
.oset .ofl:first-child { border-top: 0; padding-top: 0; }
.oset .ofl > label { color: var(--text2); font-weight: 550; font-size: 13px; }
.oset .ofl .oin { display: flex; align-items: center; gap: 10px; min-width: 0; flex-wrap: wrap; }
.oset .ofl input[type=text], .oset .ofl input[type=number], .oset .ofl select { font: inherit; font-size: 14px; background: var(--bg); color: var(--text); border: 1px solid var(--line2); border-radius: 10px; padding: 7px 10px; min-width: 0; }
.oset .ofl input[type=number] { width: 8em; }
/* Build cache limit (1.9.0 B6): the GB unit and the Save beside the box. */
.oset .ofl .ounit { color: var(--text2); font-size: 14px; }
.oset .ofl input[type=text] { flex: 1 1 220px; }
.oset .ofl input.path { font-family: var(--mono); font-size: 12px; flex: 1 1 320px; }
/* The D2 ring (1.2.1): the 2 px --accent outline of web/app.css, never removed here; the border turns accent too. */
.oset .ofl input:focus, .oset .ofl select:focus { border-color: var(--accent); }
.oset .ofl input:focus-visible, .oset .ofl select:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.oset .ofl input:disabled, .oset .ofl select:disabled, .oset .osw:disabled { opacity: .55; cursor: not-allowed; }
.oset .ofl input.bad { border-color: var(--bad); }
.oset .ofl small { grid-column: 2; color: var(--text3); font-size: 13px; }
.oset .ost { font-size: 12px; font-weight: 600; white-space: nowrap; }
.oset .ost.ok { color: var(--ok); }
.oset .ost.bad { color: var(--bad); white-space: normal; }
.oset .ofl small.orule { color: var(--bad); }
.oset .ofl small.orule:empty { display: none; }
.oset .ofound { font-size: 12px; font-weight: 600; }
.oset .ofound.y { color: var(--ok); } .oset .ofound.n { color: var(--warn); }
/* A switch: the button is the tap target (44 px tall under 820 px), its track a 26 px layer of its own. */
.oset .osw { position: relative; width: 44px; height: 26px; border-radius: 14px; border: 0; background: transparent; cursor: pointer; padding: 0; flex: none; }
.oset .osw::before { content: ""; position: absolute; left: 0; right: 0; top: 50%; height: 26px; margin-top: -13px; box-sizing: border-box; border-radius: 14px; border: 1px solid var(--line2); background: var(--bg2); transition: background-color .15s, border-color .15s; }
.oset .osw::after { content: ""; position: absolute; top: 50%; margin-top: -9px; left: 4px; width: 18px; height: 18px; border-radius: 50%; background: var(--text3); transition: transform .15s, background-color .15s; }
.oset .osw[aria-checked=true]::before { background: var(--accent-soft); border-color: var(--accent); }
.oset .osw[aria-checked=true]::after { transform: translateX(18px); background: var(--accent); }
.oset .ooff { color: var(--warn); font-size: 13px; }
.oset .omark { margin: -6px 0 0; color: var(--warn); font-size: 13px; }
.oset .omark:empty { display: none; }
.oset .ouse b { font-size: 16px; }
.oset .ouse .warn { color: var(--warn); }
.oset .obtns { display: flex; gap: 8px; flex-wrap: wrap; }
.oset [data-osoffline] { display: flex; flex-direction: column; gap: 14px; }
.oset [data-osaddress] { display: flex; flex-direction: column; gap: 10px; }
.oset [data-osaddress] h4 { margin: 6px 0 0; font-size: 14px; }
.oset .oaddr { display: grid; grid-template-columns: 180px minmax(0, 1fr); gap: 8px 16px; font-size: 13px; }
.oset .oaddr > span:nth-child(odd) { color: var(--text2); font-weight: 550; }
.oset .oaddr code { font-family: var(--mono); font-size: 12px; word-break: break-all; }
.oset ol.osteps { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.oset ol.osteps code { font-family: var(--mono); font-size: 12px; }
/* Owner-test runner (1.6.0 P1-P4): the state line, the switch with Off/On, the limits line, the last runs. */
.oset .otstate { margin: -6px 0 0; color: var(--warn); font-size: 13px; }
.oset .otstate:empty { display: none; }
.oset [data-osot] { display: flex; flex-direction: column; gap: 10px; }
.oset [data-osot]:empty { display: none; }
.oset .otsw { display: flex; align-items: center; gap: 10px; }
.oset .otsw > span { font-size: 14px; font-weight: 600; }
.oset .osw[aria-busy=true] { cursor: progress; }
.oset .otlim { margin: 0; color: var(--text3); font-size: 13px; }
.oset .otruns { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; border-top: 1px solid var(--line); }
.oset .otruns a { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 12px; padding: 8px 0; border-bottom: 1px solid var(--line); color: var(--text); text-decoration: none; font-size: 13px; }
.oset .otruns a:hover { background: var(--raised); }
.oset .otruns .otn { flex: 1 1 220px; min-width: 0; overflow-wrap: anywhere; }
.oset .otruns .ots { font-weight: 600; white-space: nowrap; }
.oset .otnone { margin: 0; color: var(--text3); font-size: 13px; }
/* Under 820 px (the drawer, D6: 820 px is desktop) every target is at least 44 x 44 px (D1). */
@media (max-width: 819.98px) {
  .oset .onav a { min-height: 44px; min-width: 44px; display: inline-flex; align-items: center; justify-content: center; }
  .oset .osw { height: 44px; }
  .oset .otruns a { min-height: 44px; }
  .oset .seg > * { min-width: 44px; min-height: 44px; }
  .oset .ofl input[type=text], .oset .ofl input[type=number], .oset .ofl select { min-height: 44px; }
  .oset .ofl input.ocap { font-size: 16px; }
  .oset .ofl .ocsave { min-height: 44px; min-width: 44px; }
}
@media (max-width: 700px) {
  .oset .ofl { grid-template-columns: minmax(0, 1fr); }
  .oset .ofl small { grid-column: 1; }
  .oset .ofl input[type=text], .oset .ofl input.path { flex-basis: 100%; }
  .oset .oaddr { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .oset .oaddr > span:nth-child(even) { margin-bottom: 8px; }
}`;
  function style() {
    if (typeof document === 'undefined' || document.getElementById('orch-settings-css')) return;
    const s = document.createElement('style');
    s.id = 'orch-settings-css';
    s.textContent = CSS;
    document.head.append(s);
  }

  // ── pure parts (tested in test/home-settings.test.mjs) ──
  // The rndClones rule, the same as the engine's (lib/settings.mjs rndEnding, RND_RULE). Checked here too, so a stored
  // value written by hand into config.json shows the refusal under the field on any engine (the engine uses
  // <repo>-rnd instead of it, 1.0.2 R5b).
  const RND_RULE = 'rndClones must be <repo> followed by a name ending (letters, digits, - _ .), for example <repo>-rnd.';
  function rndFits(v) {
    const m = /^<repo>([A-Za-z0-9._-]{1,64})$/.exec(String(v ?? '').trim());
    return !!m && m[1] !== '.' && m[1] !== '..';
  }
  /** The text under a field for its stored value: the rule it breaks, or '' (only rndClones has one). */
  const storedRule = (key, v) => (key === 'rndClones' && v != null && v !== '' && !rndFits(v) ? RND_RULE : '');
  /** The stored value of a field, or its default when the payload has none. */
  function valueOf(orch, key) {
    const v = orch?.settings?.[key];
    if (v !== undefined && v !== null) return v;
    return FIELDS.find((f) => f[0] === key)?.[3] ?? '';
  }
  /** What the field's control sends to settings.set. */
  function parse(control, raw) {
    if (control === 'switch') return !!raw;
    if (control === 'number') return String(raw ?? '').trim();
    return String(raw ?? '');
  }
  // Megabytes the way the cap is counted: a cap of 500 * 1024 * 1024 is shown as 500 MB, and so is 500 000 000.
  const unit = (cap) => (cap && cap % 1e6 === 0 ? 1e6 : 1048576);
  const mb = (bytes, cap) => {
    const n = (bytes ?? 0) / unit(cap);
    return n >= 10 || n === 0 ? `${Math.round(n)} MB` : `${n.toFixed(1)} MB`;
  };
  // ── Build cache limit (1.9.0 B6): pure parts ──
  const CACHE_TEXT = {
    head: 'Kept under this size, oldest files first.',
    none: 'Not measured yet.',
    offline: 'Needs orch to be running',
    old: 'Restart orch to set the build cache limit.',
    markOff: 'Restart orch at normal priority to set the build cache limit.',
  };
  /** A size as the engine's log lines write it (safety-net N10): one decimal from 1 GB, whole MB from 1 MB, else whole
   *  KB. Decimal units as lib/cleanup.mjs fmtSize counts them (1 GB = 10^9 bytes), so a 10 GB cap trimmed to 90% reads
   *  9.0 GB here and in engine.log. */
  function cacheSize(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
    if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
    return `${Math.round(b / 1e3)} KB`;
  }
  /** An engine whose settings payload has no buildCacheGB (1.8.1 and older) cannot store the limit. */
  const cacheOld = (orch) => !orch?.settings || !Object.prototype.hasOwnProperty.call(orch.settings, 'buildCacheGB');
  /** The field is read only on an old engine, and with the agent mark off (1.9.1 S1): the engine then refuses the
   *  owner's own set, since it cannot tell the owner from an agent. */
  const cacheRo = (data) => cacheOld(data?.orch) || !!data?.markOff;
  /** The line under the field, in the B6 table's order: offline, an old engine, the agent mark off (1.9.1), no sweep
   *  yet, the last sweep. */
  function cacheLine(ctx) {
    if (ctx?.offline) return CACHE_TEXT.offline;
    if (cacheOld(ctx?.data?.orch)) return CACHE_TEXT.old;
    if (ctx?.data?.markOff) return CACHE_TEXT.markOff;
    const c = ctx?.data?.buildCache;
    const at = c && c.at != null ? hhmm(c.at) : '';
    if (!c || typeof c.bytes !== 'number' || !Number.isFinite(c.bytes) || !at) return `${CACHE_TEXT.head} ${CACHE_TEXT.none}`;
    return `${CACHE_TEXT.head} Now ${cacheSize(c.bytes)} (measured ${at}).`;
  }
  const hhmm = (t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  /** The usage lines of Settings > Offline, from the service worker's orch:usage answer. */
  function usageHtml(u, busy) {
    if (!u) return '<p class="faint">Asking this device what it keeps...</p>';
    const cap = u.cap || 500 * 1048576;
    const total = (u.textBytes ?? 0) + (u.mediaBytes ?? 0);
    const last = u.lastFullSave ? hhmm(u.lastFullSave) : '';
    const items = Number(u.mediaItems) || 0;
    return `<div class="ouse"><div>Saved on this device: <b>${mb(total, cap)} of ${mb(cap, cap)}</b></div>`
      + `<div class="faint small">Text and documents ${mb(u.textBytes, cap)} · media ${mb(u.mediaBytes, cap)} (${items} item${items === 1 ? '' : 's'}) · ${busy ? esc(busy) : `last full save ${last || 'not yet'}`}</div>`
      + `${(u.textBytes ?? 0) > cap ? '<div class="warn small">Text alone is over 500 MB. Media is not kept until it is under.</div>' : ''}</div>`;
  }
  /** The read-aloud controls (web/app.js ttsBody) cut in two for the Voice section: the provider and the rate above
   *  the TSVG player field, Try it and the voice list below it. Their own "Voice" heading goes: the section has one
   *  (1.0.0 F16, the field sat 5,005 px under the heading, past every voice chip). Html it cannot cut stays whole above. */
  function splitVoice(html) {
    let h = String(html ?? '').trim();
    const wrap = /^<div class="tts">([\s\S]*)<\/div>$/.exec(h);
    if (wrap) h = wrap[1];
    const bar = /<div class="row gap8 ttsbar">([\s\S]*?)<\/div><\/div>/.exec(h);
    const at = h.indexOf('<h3>Try it</h3>');
    if (!bar || at < 0 || bar.index < at) return [String(html ?? ''), ''];
    const rate = `<div class="row gap8 ttsbar">${bar[1].replace(/<h3 class="grow">Voice<\/h3>/, '<span class="grow"></span>')}</div></div>`;
    const head = h.slice(0, at).replace(/<h2 class="tight">Read aloud<\/h2>/, '<h4 class="tight">Read aloud</h4>');
    const rest = h.slice(at, bar.index) + h.slice(bar.index + bar[0].length);
    return [`<div class="tts">${head}${rate}</div>`, `<div class="tts">${rest}</div>`];
  }
  /** The Address section, read only, from payload orch. */
  function addressHtml(orch, here) {
    const s = orch?.secure;
    const day = (t) => { const d = new Date(t); return Number.isNaN(+d) ? esc(t) : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); };
    return `<div class="card oaddr">
      <span>Secure name</span><span>${s ? `<code>${esc(s.url)}/</code>` : 'None'}</span>
      <span>Certificate ends</span><span>${s?.until ? day(s.until) : '-'}</span>
      <span>http port</span><span><code>${esc(orch?.httpPort ?? '-')}</code></span>
      <span>https port</span><span><code>${orch?.httpsPort ? esc(orch.httpsPort) : 'off'}</code></span>
      <span>This page</span><span><code>${esc(here ?? '')}</code></span>
    </div>
    <h4 class="tight">${s ? 'How the secure name is set up' : 'How to set up a secure name'}</h4>
    <ol class="osteps">
      <li>Turn on HTTPS certificates for your tailnet in the Tailscale admin (DNS page, HTTPS Certificates).</li>
      <li>Set <code>tailscaleCert</code> in orch's <code>config.json</code> to this Mac's Tailscale name, for example <code>mac.tailnet.ts.net</code>.</li>
      <li>Run <code>jo doctor --fix</code>: it fetches the certificate (and renews it later). Install and offline then work on <code>https://&lt;name&gt;:${esc(orch?.httpsPort || 4791)}/</code>.</li>
    </ol>`;
  }
  // ── The owner rule (1.10.0 S6): pure parts ──
  // The engine's texts, word for word (lib/settings.mjs exports them; docs/projects.html quotes markOff).
  const OWNER_TEXT = {
    owner: 'Only the owner can change orch-wide settings, on the page or from their own terminal.',
    markOff: 'Restart orch at normal priority to change orch-wide settings.',
  };
  /** The engine applies the owner rule to every key and runs too nice to mark its agents: every orch-wide field is
   *  read only (the engine would refuse the owner's own set). An engine without the flag draws as 1.9.1. */
  const ownerLocked = (data) => data?.settingsOwnerRule === true && !!data?.markOff;
  /** A refusal of who sent it, not of the value: the field goes back to the stored value (S6 "A refusal answer").
   *  A value refusal ("Between 1 and 16. Not saved.") keeps what was typed, to be fixed, as in 1.9.1. */
  const whoRefusal = (text) => /^(Only the owner|Restart orch at normal priority)/.test(String(text ?? ''));
  /** A field is read only offline, in the locked state, and Build cache limit also on an old engine or with the mark
   *  off (cacheRo). One rule for bind() and for a save's answer, so an answer never opens a locked field. */
  const fieldRo = (ctx, key) => !!ctx?.offline || ownerLocked(ctx?.data) || (key === 'buildCacheGB' && cacheRo(ctx?.data));
  /** The line under a section head: the mark-off line in the locked state, else nothing (offline says it at the top). */
  const markLine = (ctx, id) => (MARK_LINE.has(id) && !ctx?.offline && ownerLocked(ctx?.data) ? OWNER_TEXT.markOff : '');
  /** The Voice section's read-aloud buttons (web/app.js ttsBody) save the orch-wide tts: read only when locked. */
  const lockTts = (html) => String(html ?? '').replace(/<button ([^>]*data-tts(?:prov|voice|rate)=)/g, '<button disabled $1');

  // ── Owner-test runner (1.6.0 P1-P4): pure parts ──
  const OT_TEXT = {
    limits: '2 at a time · 30 min (up to 60) · log 5 MB · kept 7 days · loopback only',
    none: 'No owner-test runs yet.',
    loading: 'Loading...',
    old: 'Restart orch to use the owner-test runner.',
    offline: 'Needs orch to be running',
    markOff: 'Restart orch at normal priority to use the owner-test runner.',
    dlgTitle: 'Turn on the owner-test runner?',
    dlgBody: "QAQC agents of a release in QAQC, and developers with a task in build, can then run test scripts at normal priority on a copy of the build or of the working tree, with no network beyond this machine's loopback and no access to your projects or orch data. To orch they stay agents.",
    on: 'Owner-test runner on',
    off: 'Owner-test runner off',
  };
  // P3 colour per run state; the grey is --text3 (web/app.css has no --ink3; decision M871).
  const OT_COLOUR = { queued: '--warn', running: '--accent', passed: '--ok', failed: '--bad', 'timed-out': '--bad', stopped: '--text3' };
  /** The page's value rule for ownerTests: only the stored "on" is On; anything else (absent, "off", a hand edit) is Off. */
  const otOn = (v) => v === 'on';
  /** The section's state, in the order the engine's gates hold: no payload, offline, agent mark off, an old engine. */
  function otState(ctx) {
    const d = ctx?.data;
    if (!d) return { line: OT_TEXT.loading, draw: false, disabled: true };
    if (ctx.offline) return { line: OT_TEXT.offline, draw: true, disabled: true };
    if (d.markOff) return { line: OT_TEXT.markOff, draw: true, disabled: true };
    if (!d.ownerTestRunner) return { line: OT_TEXT.old, draw: true, disabled: true };
    return { line: '', draw: true, disabled: false };
  }
  /** A run's length: "40 s", "4 min 12 s", "30 min"; `whole` drops the seconds (a running run, a timed-out one). */
  function otDur(ms, whole = false) {
    const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
    if (s < 60) return `${s} s`;
    const m = Math.floor(s / 60);
    const rest = s % 60;
    return whole || !rest ? `${m} min` : `${m} min ${rest} s`;
  }
  const otMs = (a, b) => new Date(b) - new Date(a);
  /** P3 words of a run's state. */
  function otWords(r, now) {
    const at = hhmm(r.endedAt);
    const tail = at ? ` · ${at}` : '';
    switch (r.state) {
      case 'queued': return 'waiting for a place';
      case 'running': return `running · ${otDur(otMs(r.startedAt, now), true)}`;
      case 'passed': return `passed · ${otDur(otMs(r.startedAt, r.endedAt))}${tail}`;
      case 'failed': return `failed${r.exit != null ? ` · exit ${r.exit}` : ''}${tail}`;
      case 'timed-out': return `timed out · ${r.timeoutMin ? `${r.timeoutMin} min` : otDur(otMs(r.startedAt, r.endedAt), true)}${tail}`;
      case 'stopped': return `stopped${tail}`;
      default: return String(r.state ?? '');
    }
  }
  const otProject = (r) => (r.project && typeof r.project === 'object' ? { id: r.project.id, name: r.project.name ?? r.project.id } : { id: r.project ?? r.projectId, name: r.projectName ?? r.name ?? r.project ?? r.projectId });
  /** Who ran it (1.8.0 D11): "T2 developer" for a developer run, the aspect for a QAQC run; nothing for an item
   *  without role (an engine before 1.8.0 draws the 1.6.x row). */
  function otWho(r) {
    if (r.role === 'developer') return `${typeof r.task === 'string' && r.task ? `${r.task} ` : ''}developer`;
    if (r.role === 'qaqc' && typeof r.aspect === 'string') return r.aspect;
    return '';
  }
  /** The last 5 runs, newest first by queuedAt; each opens its release thread on the project's page. */
  function otRunsHtml(runs, now = Date.now()) {
    const list = [...runs].filter((r) => r && r.id).sort((a, b) => String(b.queuedAt ?? '').localeCompare(String(a.queuedAt ?? ''))).slice(0, 5);
    if (!list.length) return `<p class="otnone">${OT_TEXT.none}</p>`;
    return `<ul class="otruns">${list.map((r) => {
      const p = otProject(r);
      const to = `/p/${encodeURIComponent(p.id ?? '')}/#/r/${encodeURIComponent(r.release ?? '')}/thread`;
      return `<li data-key="${esc(r.id)}"><a href="${esc(to)}"><span class="otn">${esc(`${r.id} · ${p.name ?? ''} ${r.release ?? ''} · ${otWho(r) ? `${otWho(r)} · ` : ''}${r.script ?? ''}`)}</span><span class="ots" data-otrun="${esc(r.state)}" style="color: var(${OT_COLOUR[r.state] ?? '--text3'})">${esc(otWords(r, now))}</span></a></li>`;
    }).join('')}</ul>`;
  }
  /** The section's card: the switch with its Off/On word, the limits line, the runs (not drawn with no ownerTestRuns). */
  function otHtml(ctx, value, pending) {
    const s = otState(ctx);
    if (!s.draw) return '';
    const on = otOn(value);
    const runs = Array.isArray(ctx.data?.ownerTestRuns) ? otRunsHtml(ctx.data.ownerTestRuns) : '';
    return `<div class="otsw"><button type="button" class="osw" role="switch" id="os-ownerTests" data-otsw aria-checked="${on}" aria-label="Owner-test runner"${pending ? ' aria-busy="true"' : ''}${s.disabled ? ' disabled' : ''}></button><span>${on ? 'On' : 'Off'}</span></div>`
      + `<p class="otlim">${OT_TEXT.limits}</p>${runs}`;
  }

  const control = ([key, label, type, , hint], value, ro, rule = false) => {
    const id = `os-${key}`;
    const dis = ro ? ' disabled' : '';
    let input;
    if (type === 'switch') input = `<button type="button" class="osw" role="switch" id="${id}" data-oskey="${key}" aria-checked="${!!value}" aria-label="${esc(label)}"${dis}></button>`;
    else if (type === 'provider') input = `<select id="${id}" data-oskey="${key}"${dis}>${PROVIDERS.map((p) => `<option value="${p}"${p === value ? ' selected' : ''}>${esc(PROVIDER_LABEL[p] ?? p)}</option>`).join('')}</select>`;
    else if (type === 'choice') input = `<select id="${id}" data-oskey="${key}"${dis}>${MODES.map((m) => `<option${m === value ? ' selected' : ''}>${m}</option>`).join('')}</select>`;
    else if (type === 'gb') input = `<input type="number" inputmode="numeric" min="1" max="500" step="1" class="ocap" id="${id}" data-oskey="${key}" value="${esc(value)}"${dis} name="search-${id}" ${NOFILL}><span class="ounit">GB</span><button type="button" class="btn ocsave" data-ossave="${key}"${dis}>Save</button>`;
    else if (type === 'number') input = `<input type="number" inputmode="numeric" id="${id}" data-oskey="${key}" value="${esc(value)}"${dis} name="search-${id}" ${NOFILL}>`;
    else input = `<input type="text" id="${id}" data-oskey="${key}" value="${esc(value)}" spellcheck="false" name="search-${id}" ${NOFILL}${type === 'path' ? ' class="path"' : ''}${key === 'model' || key === 'rndModel' ? ` list="os-models" maxlength="80"${key === 'rndModel' ? ' placeholder="(same as Model)"' : ''}` : ''}${dis}>`;
    return `<div class="ofl"><label for="${id}">${esc(label)}</label><div class="oin">${input}<span class="ofound" data-osfound="${key}"></span><span class="ost" data-osst="${key}" aria-live="polite"></span></div>${hint ? `<small>${esc(hint)}</small>` : ''}${type === 'gb' ? `<small data-oscache="${key}" role="status">${esc(CACHE_TEXT.old)}</small>` : ''}${key === 'rndClones' ? '<small class="orule" data-osrule="rndClones" role="status"></small>' : ''}${REFUSED_UNDER.has(key) || rule ? `<small class="orule" data-osrefused="${key}" role="status"></small>` : ''}</div>`;
  };

  /** The page's skeleton: constant, so a re-render never replaces it. bind() fills it. With the owner rule flag
   *  (1.10.0 S6) it also holds the mark-off line of each section and an error line under every field; without it, the
   *  1.9.1 skeleton byte for byte. */
  function view(ctx) {
    style();
    const rule = ctx?.data?.settingsOwnerRule === true;
    const nav = SECTIONS.map(([id, title]) => `<a href="#/settings/${id}" data-osnav="${id}">${title}</a>`).join('');
    const sec = ([id, title, what, fields]) => `<section class="osec" id="settings-${id}" data-ossec="${id}"><h3>${title}</h3>${rule && MARK_LINE.has(id) ? `<p class="omark" data-osmark="${id}" role="status"></p>` : ''}${id === 'owner-tests' ? '<p class="otstate" data-otstate role="status"></p>' : ''}<p class="muted">${esc(what)}</p>`
      + (id === 'voice' ? '<div data-osvoice></div>' : '')
      + (fields.length ? `<div class="card" data-osfields="${id}">${fields.map((f) => control(f, f[3], true, rule)).join('')}</div>` : '')
      + (id === 'voice' ? '<div data-osvoice2></div>' : '')
      + (id === 'offline' ? '<div class="card" data-osoffline></div>' : '')
      + (id === 'address' ? '<div data-osaddress></div>' : '')
      + (id === 'owner-tests' ? '<div class="card" data-osot></div>' : '')
      + '</section>';
    return `<div class="page oset"><h2 class="tight"><b>Settings</b> <span class="muted">for every project</span></h2>
      <nav class="onav" aria-label="Sections">${nav}</nav>
      <p class="ooff" data-osoff hidden>Needs orch to be running: the fields are read only until the engine is back.</p>
      <datalist id="os-models"><option value="opus"><option value="sonnet"><option value="haiku"><option value="fable"><option value="gemini-4-neon-high"><option value="gemini-4-neon-xhigh"><option value="gemini-4-neon-medium"><option value="gemini-helium-high"><option value="gemini-4-carbon-high"><option value="gemini-pro-orchestrator-neon"><option value="claude-opus-5-5-high"><option value="claude-sonnet-5-5-high"></datalist>
      ${SECTIONS.map(sec).join('')}</div>`;
  }

  // ── the live part ──
  // status: a field's "Saved" or refusal; shown: a value saved and not yet in the payload; saving: the key's request in
  // flight; next: the last value asked for while one was in flight (sent after it, if it still differs).
  // ot: the Owner-test runner switch; pending the value asked for while the answer is out, shown a saved value not yet
  // in the payload, tick the redraw of a running run's minutes.
  const st = { status: {}, timers: {}, shown: {}, saving: new Set(), next: {}, usage: null, busy: '', swOk: null, swErr: '', lastRoute: '', ot: { pending: null, shown: undefined, tick: null } };
  /** The value the page last knew as stored: a save not yet in the payload, else the payload's. */
  const known = (ctx, key) => (key in st.shown ? st.shown[key] : key === 'rndModel' ? (ctx.data?.orch?.settings?.rndModel ?? '') : current(ctx, key));
  const same = (a, b) => String(a ?? '') === String(b ?? '');

  function setStatus(root, key, kind, text) {
    st.status[key] = kind ? { kind, text } : null;
    const el = root.querySelector(`[data-osst="${key}"]`);
    const under = root.querySelector(`[data-osrefused="${key}"]`);
    const beside = under && kind === 'bad' ? '' : text ?? '';
    // "Saved" cross-fades in and out (D4, 150 ms): the word stays while it fades, then goes.
    if (el && kind && beside) { el.className = `ost ${kind}`; el.textContent = beside; }
    else if (el) { el.className = 'ost'; setTimeout(() => { if (el.className === 'ost') el.textContent = ''; }, 160); }
    if (under) { const t = kind === 'bad' ? text ?? '' : ''; if (under.textContent !== t) under.textContent = t; }
    root.querySelector(`[data-oskey="${key}"]`)?.classList.toggle('bad', kind === 'bad');
    clearTimeout(st.timers[key]);
    if (kind === 'ok') st.timers[key] = setTimeout(() => setStatus(root, key, null), SAVED_MS);
  }

  /** settings.set on home. Its own fetch, so the refusal's text shows beside the field (not as a toast). */
  async function save(root, ctx, key, value) {
    if (ctx.offline) return setStatus(root, key, 'bad', 'Needs orch to be running. Not saved.');
    if (st.saving.has(key)) { st.next[key] = value; return; } // Enter then blur, or a second click: after this one
    st.saving.add(key);
    let r; let body = {};
    try {
      r = await fetch('/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'settings.set', args: { key, value } }) });
      body = await r.json().catch(() => ({}));
    } catch { r = null; }
    st.saving.delete(key);
    const c = root.__osCtx ?? ctx;
    const isSwitch = FIELDS.find((f) => f[0] === key)?.[2] === 'switch';
    if (!r || !r.ok) {
      setStatus(root, key, 'bad', r ? body.error ?? 'Not saved.' : 'Needs orch to be running. Not saved.');
      // A switch shows what is stored (the rule says why); a text field keeps what was typed, to be fixed.
      // The build cache limit goes back to the stored value too (B6: the old value stays), and so does every field
      // the engine refused for who sent it (1.10.0 S6): there is nothing to fix in the value.
      if (isSwitch || SAVE_BUTTON.has(key) || (r && whoRefusal(body.error))) syncField(root, key, known(c, key), fieldRo(c, key), true);
    } else {
      // Saved: keep the value as the stored one until the payload brings it, so a re-render does not flip it back.
      st.shown[key] = body.result?.value !== undefined ? (body.result.value ?? '') : value;
      // The engine stored something else than what was typed ('' sets the default again): the field shows it at once.
      // Not when the owner typed on after pressing Enter: what they type is never overwritten.
      const el = root.querySelector(`[data-oskey="${key}"]`);
      if (!isSwitch && !same(st.shown[key], value) && el && same(el.value, value)) syncField(root, key, st.shown[key], fieldRo(c, key), true);
      for (const [k, v] of Object.entries(body.result?.also ?? {})) { st.shown[k] = v; syncField(root, k, v, fieldRo(c, k), true); }
      setStatus(root, key, 'ok', 'Saved');
    }
    if (key in st.next) {
      const v = st.next[key];
      delete st.next[key];
      if (!same(v, known(c, key)) || st.status[key]?.kind === 'bad') save(root, c, key, v);
    }
  }

  function current(ctx, key) { return valueOf(ctx.data?.orch, key); }

  /** Puts a field's value in place: only when it changed, never while it is being typed in. */
  function syncField(root, key, value, ro, force = false) {
    const el = root.querySelector(`[data-oskey="${key}"]`);
    if (!el) return;
    // The field being typed in is never disabled: that would take the focus and the cursor away when the engine goes
    // (1.1.0 S8). It stays open; leaving it while offline says "Needs orch to be running. Not saved.", then it locks.
    const typingHere = typeof document !== 'undefined' && document.activeElement === el && el.tagName === 'INPUT';
    if (el.disabled !== !!ro && !(ro && typingHere)) {
      // The engine went away with an edit not saved: it stays in the field, marked, to be saved when orch is back.
      if (ro && !el.classList.contains('osw') && el.__osv !== undefined && el.value !== el.__osv && st.status[key]?.kind !== 'bad') setStatus(root, key, 'bad', !root.__osCtx?.offline && ownerLocked(root.__osCtx?.data) ? `${OWNER_TEXT.markOff} Not saved.` : 'Needs orch to be running. Not saved.');
      el.disabled = !!ro;
    }
    const sv = root.querySelector(`[data-ossave="${key}"]`);
    if (sv && sv.disabled !== el.disabled) sv.disabled = el.disabled;
    if (!force && typeof document !== 'undefined' && document.activeElement === el) return;
    if (el.classList.contains('osw')) { const v = String(!!value); if (el.getAttribute('aria-checked') !== v) el.setAttribute('aria-checked', v); return; }
    const v = value == null ? '' : String(value);
    if (el.__osv === v && !force) return;
    if (st.status[key]?.kind === 'bad' && !force) return; // the refused text stays to be fixed
    el.__osv = v;
    if (el.value !== v) el.value = v;
  }

  /** The progress a message from the service worker carries ({ done, of }), else null (the final answer). The one
   *  reader of the shape web/sw.js sends: OrchOutbox.sw in web/outbox.js (1.1.0 S9; docs/offline.html). */
  const progressOf = (m) => (globalThis.OrchOutbox?.sw?.progressOf ?? ((x) => (x && x.saving === true ? { done: x.done, of: x.of } : null)))(m);
  // The service worker (web/sw.js): a request on its own channel; progress notes before the final answer.
  // The page's only messenger to the service worker (app.js has none since 1.1.0).
  async function ask(ctx, type, onProgress) {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !globalThis.isSecureContext) throw new Error('off');
    const reg = await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error('off')), 4000))]);
    const to = navigator.serviceWorker.controller ?? reg.active;
    if (!to) throw new Error('off');
    return new Promise((ok, no) => {
      const ch = new MessageChannel();
      // A full save of every project can take a minute; anything else answers at once.
      let timer;
      const arm = () => { clearTimeout(timer); timer = setTimeout(() => { ch.port1.close(); no(new Error('no answer')); }, type === 'orch:save-all' ? 120000 : 8000); };
      ch.port1.onmessage = (e) => {
        const m = e.data ?? {};
        const p = progressOf(m);
        if (p) { arm(); onProgress?.(p); return; }
        clearTimeout(timer); ch.port1.close();
        if (m.error) no(new Error(m.error)); else ok(m);
      };
      arm();
      to.postMessage({ type }, [ch.port2]);
    });
  }
  const swAvailable = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && !!globalThis.isSecureContext;

  function drawOffline(root, ctx) {
    const box = root.querySelector('[data-osoffline]');
    if (!box) return;
    let html;
    if (st.swOk === false) html = '<p>Offline is off on this address. <a href="#/settings/address">Settings &gt; Address</a> says where it works.</p>';
    else {
      const dis = ctx.offline || st.busy ? ' disabled' : '';
      html = `${st.swErr && !st.usage ? `<p class="faint">${esc(st.swErr)}</p>` : usageHtml(st.usage, st.busy)}<div class="obtns"><button class="btn" data-osact="save-all"${dis}${ctx.offline ? ' title="Needs orch to be running"' : ''}>Save everything now</button><button class="btn" data-osact="clear-media"${st.busy ? ' disabled' : ''}>Clear saved media</button></div>${ctx.offline ? '<p class="faint small">Save everything now needs orch to be running.</p>' : ''}`;
    }
    ctx.put(box, html);
  }

  async function refreshUsage(root, ctx) {
    // Not a secure page, or no service worker: nothing is kept offline here, whatever the page offers.
    if (!swAvailable()) { st.swOk = false; return drawOffline(root, ctx); }
    if (st.asking) return drawOffline(root, ctx);
    st.asking = true;
    try { st.usage = { ...(st.usage ?? {}), ...(await ask(ctx, 'orch:usage')) }; st.swOk = true; st.swErr = ''; }
    catch (e) { if (e.message === 'off') st.swOk = false; else st.swErr = 'The offline store did not answer. Press a button to ask again.'; }
    st.asking = false;
    drawOffline(root, ctx);
  }

  async function act(root, ctx, what) {
    if (what === 'save-all') {
      if (ctx.offline || st.busy) return;
      st.busy = 'Saving...';
      drawOffline(root, ctx);
      try {
        const r = await ask(ctx, 'orch:save-all', (p) => { st.busy = `Saving ${p.done} of ${p.of} projects`; drawOffline(root, ctx); });
        st.usage = { ...(st.usage ?? {}), ...r };
      } catch (e) { st.busy = ''; st.swErr = `Not saved: ${e.message === 'off' ? 'no offline store here' : e.message}`; drawOffline(root, ctx); return; }
      st.busy = '';
      st.swErr = '';
      return refreshUsage(root, ctx);
    }
    if (what === 'clear-media') {
      try { st.usage = { ...(st.usage ?? {}), ...(await ask(ctx, 'orch:clear-media')) }; } catch { /* the numbers stay */ }
      drawOffline(root, ctx);
    }
  }

  // ── Owner-test runner (1.6.0 P2-P4): the live part ──
  /** The value the switch shows: the one asked for while its answer is out, then a saved one until the payload has it. */
  function otValue(ctx) {
    const stored = ctx?.data?.orch?.settings?.ownerTests;
    if (st.ot.pending) return st.ot.pending;
    if (st.ot.shown !== undefined && st.ot.shown !== stored) return st.ot.shown;
    st.ot.shown = undefined;
    return stored;
  }
  const otSay = (ctx, text) => { if (typeof ctx?.toast === 'function') ctx.toast(text); };
  function drawOt(root, ctx) {
    const line = root.querySelector('[data-otstate]');
    const card = root.querySelector('[data-osot]');
    if (!card) return;
    const s = otState(ctx);
    if (line && line.textContent !== s.line) line.textContent = s.line;
    ctx.put(card, otHtml(ctx, otValue(ctx), !!st.ot.pending));
    // A running run's minutes go on while nothing else changes.
    if (!st.ot.tick && (ctx.data?.ownerTestRuns ?? []).some?.((x) => x?.state === 'running')) {
      st.ot.tick = setTimeout(() => { st.ot.tick = null; const c = root.__osCtx ?? ctx; if (root.isConnected !== false) drawOt(root, c); }, 15000);
    }
  }
  /** settings.set ownerTests once; the switch shows the new side meanwhile and ignores presses (P2). */
  async function otSend(root, value) {
    if (st.ot.pending) return;
    st.ot.pending = value;
    drawOt(root, root.__osCtx);
    let r = null; let body = {};
    try {
      r = await fetch('/api/cmd', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'settings.set', args: { key: 'ownerTests', value } }) });
      body = await r.json().catch(() => ({}));
    } catch { r = null; }
    st.ot.pending = null;
    const c = root.__osCtx;
    if (r && r.ok) { st.ot.shown = body.result?.value ?? value; otSay(c, value === 'on' ? OT_TEXT.on : OT_TEXT.off); }
    else otSay(c, r ? body.error ?? 'Not saved.' : OT_TEXT.offline); // a refusal: the switch goes back to the stored side
    drawOt(root, c);
  }
  /** A press on the switch: On to Off at once; Off to On asks first in the page's dialog (Cancel has the focus). */
  function otPress(root) {
    const c = root.__osCtx;
    if (st.ot.pending || otState(c).disabled) return;
    if (otOn(otValue(c))) return otSend(root, 'off');
    if (typeof c.dlgOpen !== 'function') { // an app.js from before 1.6.0 still in this tab
      if (typeof confirm === 'function' && confirm(`${OT_TEXT.dlgTitle}\n\n${OT_TEXT.dlgBody}`)) otSend(root, 'on');
      return;
    }
    let sent = false;
    const d = c.dlgOpen(`<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="dlgT" aria-describedby="dlgD">
    <h2 id="dlgT">${esc(OT_TEXT.dlgTitle)}</h2>
    <p id="dlgD">${esc(OT_TEXT.dlgBody)}</p>
    <div class="dlgbtns"><button type="button" class="btn" data-dlg="cancel">Cancel</button><button type="button" class="btn primary" data-dlg="ot-on">Turn on</button></div></div>`, 'ownerTests', () => root.querySelector('[data-otsw]'), {
      onAct: (k) => { if (k !== 'ot-on' || sent) return; sent = true; c.dlgClose?.(); otSend(root, 'on'); },
    });
    d?.el?.querySelector?.('[data-dlg="cancel"]')?.focus?.();
  }

  /** The line under Build cache limit (B6), written only when it changed. */
  function drawCache(root, ctx) {
    const el = root.querySelector('[data-oscache="buildCacheGB"]');
    const t = cacheLine(ctx);
    if (el && el.textContent !== t) el.textContent = t;
  }

  /** Scrolls to the section the route names, when the route changed (#/settings/<id>). */
  function follow(root) {
    const h = typeof location === 'undefined' ? '' : location.hash;
    if (h === st.lastRoute) return false;
    const entered = !/^#\/settings/.test(st.lastRoute);
    st.lastRoute = h;
    const id = (h.match(/^#\/settings\/([\w-]+)/) ?? [])[1];
    root.querySelectorAll('[data-osnav]').forEach((a) => { const on = a.dataset.osnav === id; if (a.classList.contains('on') !== on) a.classList.toggle('on', on); });
    const sec = id && root.querySelector(`[data-ossec="${id}"]`);
    if (sec && !sec.hidden) requestAnimationFrame(() => sec.scrollIntoView({ block: 'start' }));
    return entered;
  }

  function bind(root, ctx) {
    const box = root?.querySelector?.('.oset');
    if (!box) return;
    if (!box.__osBound) {
      // A new page: what an earlier one showed (a refusal, a save not yet in the payload) does not carry over.
      for (const k of Object.keys(st.timers)) clearTimeout(st.timers[k]);
      st.status = {}; st.timers = {}; st.shown = {}; st.next = {}; st.ot.shown = undefined;
    }
    box.__osCtx = ctx;
    const orch = ctx.data?.orch;
    // Sections that need the 1.0.0 engine are hidden on an older one.
    for (const sec of box.querySelectorAll('[data-ossec]')) { const hide = !orch && NEEDS_ORCH.has(sec.dataset.ossec); if (sec.hidden !== hide) sec.hidden = hide; }
    box.querySelectorAll('[data-osnav]').forEach((a) => { const hide = !orch && NEEDS_ORCH.has(a.dataset.osnav); if (a.hidden !== hide) a.hidden = hide; });
    const off = box.querySelector('[data-osoff]');
    if (off && off.hidden !== !ctx.offline) off.hidden = !ctx.offline;
    for (const m of box.querySelectorAll('[data-osmark]')) { const t = markLine(ctx, m.dataset.osmark); if (m.textContent !== t) m.textContent = t; }
    // The Voice section is the page's own read-aloud controls (web/app.js), split around the TSVG player field.
    const voice = box.querySelector('[data-osvoice]');
    const voice2 = box.querySelector('[data-osvoice2]');
    if (voice && voice2 && typeof ctx.voiceSection === 'function') {
      const [top, rest] = splitVoice(ctx.voiceSection());
      const lock = !ctx.offline && ownerLocked(ctx.data) ? lockTts : (h) => h;
      ctx.put(voice, lock(top));
      ctx.put(voice2, lock(rest));
    }
    // tsvgPlayer stays in the Voice section even on an old engine: hide its field there (it needs settings.set).
    const voiceFields = box.querySelector('[data-osfields="voice"]');
    if (voiceFields && voiceFields.hidden !== !orch) voiceFields.hidden = !orch;
    if (orch) {
      for (const f of FIELDS) {
        const key = f[0];
        const stored = current(ctx, key);
        // A value just saved shows until the payload has it.
        if (key in st.shown && String(st.shown[key] ?? '') !== String(orch.settings?.[key] ?? '')) syncField(box, key, st.shown[key], fieldRo(ctx, key));
        else { delete st.shown[key]; syncField(box, key, key === 'rndModel' ? (orch.settings?.rndModel ?? '') : stored, fieldRo(ctx, key)); }
        const rule = box.querySelector(`[data-osrule="${key}"]`);
        if (rule) { const t = storedRule(key, orch.settings?.[key]); if (rule.textContent !== t) rule.textContent = t; }
        if (key in (orch.found ?? {})) {
          const el = box.querySelector(`[data-osfound="${key}"]`);
          const t = orch.found[key] ? 'Found' : 'Not found';
          if (el && el.textContent !== t) { el.textContent = t; el.className = `ofound ${orch.found[key] ? 'y' : 'n'}`; }
        }
      }
      drawCache(box, ctx);
      const addr = box.querySelector('[data-osaddress]');
      if (addr) ctx.put(addr, addressHtml(orch, typeof location === 'undefined' ? '' : location.origin));
    }
    drawOt(box, ctx);
    const entered = follow(box) || !box.__osBound;
    if (!box.__osBound) {
      box.__osBound = true;
      box.__osCtx = ctx;
      const send = (el, byButton = false) => {
        const key = el.dataset.oskey;
        const f = FIELDS.find((x) => x[0] === key);
        if (!f || el.disabled) return;
        if (SAVE_BUTTON.has(key) && !byButton) return; // Enter and blur send nothing for it (B6)
        const value = parse(f[2], el.classList.contains('osw') ? el.getAttribute('aria-checked') === 'true' : el.value);
        const c = box.__osCtx;
        // Nothing changed and nothing to fix: no command (a save in flight takes the newest value after it).
        if (!st.saving.has(key) && same(value, known(c, key)) && st.status[key]?.kind !== 'bad') return;
        save(box, c, key, value);
      };
      box.addEventListener('change', (e) => { if (e.target.matches?.('select[data-oskey]')) send(e.target); });
      box.addEventListener('focusout', (e) => {
        if (!e.target.matches?.('input[data-oskey]')) return;
        send(e.target);
        if (box.__osCtx?.offline || ownerLocked(box.__osCtx?.data)) e.target.disabled = true; // kept open while typed in offline (syncField), locked once left
      });
      box.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches?.('input[data-oskey]')) { e.preventDefault(); send(e.target); } });
      box.addEventListener('input', (e) => { const k = e.target.dataset?.oskey; if (k && st.status[k]?.kind === 'bad') setStatus(box, k, null); });
      box.addEventListener('click', (e) => {
        const ot = e.target.closest?.('[data-otsw]');
        if (ot) { if (!ot.disabled) otPress(box); return; }
        const sw = e.target.closest?.('.osw');
        if (sw && !sw.disabled) { sw.setAttribute('aria-checked', String(sw.getAttribute('aria-checked') !== 'true')); send(sw); return; }
        const sv = e.target.closest?.('[data-ossave]');
        if (sv) { const el = box.querySelector(`[data-oskey="${sv.dataset.ossave}"]`); if (!sv.disabled && el) send(el, true); return; }
        const a = e.target.closest?.('[data-osact]');
        if (a && !a.disabled) act(box, box.__osCtx, a.dataset.osact);
      });
    }
    box.__osCtx = ctx;
    // Asked once when the page is entered; after that only the buttons ask again.
    if (entered) refreshUsage(box, ctx);
    else drawOffline(box, ctx);
  }

  const api = { view, bind, _t: { SECTIONS, FIELDS, PROVIDERS, MODES, valueOf, parse, mb, hhmm, usageHtml, addressHtml, control, splitVoice, rndFits, storedRule, RND_RULE, progressOf, ask, act, save, st, OT_TEXT, OT_COLOUR, CACHE_TEXT, cacheSize, cacheLine, cacheOld, cacheRo, drawCache, syncField, OWNER_TEXT, ownerLocked, whoRefusal, markLine, lockTts, fieldRo, MARK_LINE, otOn, otState, otDur, otWords, otRunsHtml, otWho, otHtml, otValue, otSend, otPress, drawOt } };
  if (typeof window !== 'undefined') window.orchSettings = api;
  else globalThis.orchSettings = api;
})();
