// Orch-wide settings: set once on home (Settings, `jo settings set`), one value for every project.
//
//   ORCH_KEYS     the settings that moved from each project to orch (1.0.0); a project keeps only major, ship,
//                 commit, knowledge (lib/config.mjs PROJECT_KEYS)
//   check()       the rule of each field: a value outside it is refused with the rule as the text ("Between 1 and
//                 16. Not saved.") and nothing is stored
//   saveSetting() writes one key into ORCH_HOME/config.json, every other key in it kept as it is
//   rndEnding()   the rndClones rule (RND_RULE); usableRndClones() what the engine uses for a stored value
//   parseAuthor() the commitAuthor rule (AUTHOR_RULE); usableAuthor() the identity lib/git.mjs commits with
//   buildCacheGB  the build cache cap in GB, a whole number 1 to 500 (default 10, 1.9.0 B2); BUILD_CACHE_RULE alone
//                 is the refusal; lib/cleanup.mjs reads it at every sweep (B5)
//   ownerTests    QAQC's owner-test runner, 'on' or 'off' (default off); only the owner sets it (OWNER_TESTS_ONLY)
//   SETTINGS_ONLY every key follows the owner rule (1.10.0 S1); a tokenless sender that is not the owner gets this
//                 text, SETTINGS_MARK_OFF with the agent mark off (ownerTests and buildCacheGB keep their own)
//   dropMoved()   at engine start: removes the moved keys from each project.json, one log line per project
//   secureName()  the trusted https name (tailscaleCert) while its certificate is valid, else null
//
// The engine reads config.json again when it changes (lib/engine.mjs reloadSettings), so a change reaches the next
// job, tick, bell, read-aloud and voice note without a restart; a running job keeps what it started with.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { X509Certificate } from 'node:crypto';
import { setSettings as ttsClean, settingsOf as ttsOf } from './tts.mjs';
import { PROVIDERS } from './provider.mjs';

export { PROVIDERS };
// The read-aloud voice is stored as `tts` ({ provider, voice, rate }); before 1.0.0 it was in each scope's state.
export const ORCH_KEYS = ['provider', 'model', 'rndModel', 'permissionMode', 'maxAgents', 'maxDevs', 'runTimeoutMin', 'defaultAnswerMin', 'remarkBatchMin', 'buildCache', 'buildCacheGB', 'rndClones', 'tts', 'tsvgPlayer', 'whisperBin', 'whisperModel', 'ffmpegBin', 'bell', 'bellEveryMin', 'commitAuthor', 'ownerTests'];
// The keys a project.json may have held before 1.0.0 that are orch-wide now (dropped at the first start).
export const MOVED_KEYS = ORCH_KEYS.filter((k) => k !== 'provider' && k !== 'tts' && k !== 'commitAuthor' && k !== 'ownerTests');
// Claude Code's permission modes (`claude --permission-mode`; mapped to agy flags by lib/provider.mjs).
export const PERMISSION_MODES = ['acceptEdits', 'auto', 'bypassPermissions', 'default', 'dontAsk', 'plan'];
// The example value `jo project create|update` shows when it refuses a moved flag.
export const EXAMPLE = { provider: 'agy', model: 'sonnet', rndModel: 'sonnet', permissionMode: 'bypassPermissions', maxAgents: '8', maxDevs: '4', runTimeoutMin: '120', defaultAnswerMin: '20', remarkBatchMin: '30', buildCache: 'on', buildCacheGB: '10', rndClones: '<repo>-rnd', tsvgPlayer: '/path/to/tsvg-player.js', whisperBin: '/opt/homebrew/bin/whisper-cli', whisperModel: '/path/to/ggml-small.en.bin', ffmpegBin: '/opt/homebrew/bin/ffmpeg', bell: 'on', bellEveryMin: '60', commitAuthor: 'orch <orch@noreply.invalid>', ownerTests: 'on' };

// The rndClones rule, as the refusal says it (docs/config.html quotes it). One form only: <repo> once, at the start,
// then a name ending of 1 to 64 letters, digits, - _ . (not . or .. alone, no /). The clone folder is the repository's
// path with the ending added, so it is beside the repository at every depth (/r -> /r-rnd). 1.0.1 checked a value
// on two stand-in repositories and let "<repo>/..<repo>" through, which is /r itself for a repository at /r (F39).
export const RND_RULE = 'rndClones must be <repo> followed by a name ending (letters, digits, - _ .), for example <repo>-rnd.';
export const RND_DEFAULT = '<repo>-rnd';
/** The name ending of a value that fits the rule ("-rnd" of "<repo>-rnd"), else null. */
export function rndEnding(v) {
  const m = /^<repo>([A-Za-z0-9._-]{1,64})$/.exec(String(v ?? '').trim());
  return m && m[1] !== '.' && m[1] !== '..' ? m[1] : null;
}
/** The value the engine uses: a stored value that does not fit (written by hand into config.json) is never used. */
export const usableRndClones = (v) => (rndEnding(v) ? String(v).trim() : RND_DEFAULT);

// Who signs the lead's commits when a repository has no git email of its own (lib/git.mjs). Name <email>: a name of
// 1 to 100 characters without < or >, an email with one @ and no spaces, 200 characters in all. The refusal is this
// text alone (the page shows it in red under the field, 1.1.0 S2b); '' sets the default again.
export const AUTHOR_RULE = 'Commit author must look like: Name <email>';
export const AUTHOR_DEFAULT = 'orch <orch@noreply.invalid>';
/** { name, email } of a value that fits the rule, else null. */
export function parseAuthor(v) {
  const s = String(v ?? '').trim();
  // No control character (a NUL cannot go into git's environment), and a name git does not strip to nothing
  // ("." or '""' saved, then every commit failed with "name consists only of disallowed characters").
  if (s.length > 200 || /[\x00-\x1f\x7f]/.test(s)) return null;
  const m = /^([^<>]{1,100}?) <([^\s<>@]+@[^\s<>@]+)>$/.exec(s);
  return m && /[^\s.,:;"'\\]/.test(m[1]) ? { name: m[1].trim(), email: m[2] } : null;
}
/** The identity the lead uses: a stored value that does not fit (written by hand into config.json) is never used. */
export const usableAuthor = (v) => parseAuthor(v) ?? parseAuthor(AUTHOR_DEFAULT);

// The owner-test runner (1.6.0 S6): on or off, nothing else; the refusal is this text alone. Setting it either way
// follows the owner rule of a drop (lib/home.mjs settingsSet): the owner on the page or from their own terminal.
export const OWNER_TESTS_RULE = 'ownerTests is on or off.';
export const OWNER_TESTS_ONLY = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
export const OWNER_TESTS_MARK_OFF = 'Restart orch at normal priority to turn the owner-test runner on or off.';
// Every other orch-wide key (1.10.0 S1, S2): the same owner rule, with one shared text each. A token sender and the
// main orch keep 'Only the owner changes orch-wide settings.'; these are for a tokenless sender (lib/home.mjs settingsGuard).
export const SETTINGS_ONLY = 'Only the owner can change orch-wide settings, on the page or from their own terminal.';
export const SETTINGS_MARK_OFF = 'Restart orch at normal priority to change orch-wide settings.';

// The build cache cap (1.9.0 B2): the refusal is this text alone, nothing stored ("0", "501", "2.5", "ten", "").
export const BUILD_CACHE_RULE = 'buildCacheGB must be a whole number of GB from 1 to 500';

const refuse = (rule) => { throw new Error(`${rule} Not saved.`); };
const between = (lo, hi, label) => (v) => {
  const s = String(v ?? '').trim();
  const n = Number(s);
  if (!s || !Number.isInteger(n) || n < lo || n > hi) refuse(`Between ${lo} and ${label ?? hi}.`);
  return n;
};
const onOff = (v) => {
  if (v === true || v === false) return v;
  const s = String(v ?? '').trim().toLowerCase();
  if (['on', 'true', 'yes', '1'].includes(s)) return true;
  if (['off', 'false', 'no', '0'].includes(s)) return false;
  return refuse('On or off.');
};
const text = (max, { empty = false } = {}) => (v) => {
  const s = v == null ? '' : String(v).trim();
  if (!s && !empty) refuse(`Not empty, at most ${max} characters.`);
  if (s.length > max) refuse(`${empty ? 'At most' : 'Not empty, at most'} ${max} characters.`);
  return s || null;
};
const aPath = (v) => {
  const s = String(v ?? '').trim().replace(/^~(?=\/|$)/, os.homedir());
  if (!s || !path.isAbsolute(s) || s.length > 400 || s.includes('\0')) refuse('A full path, starting with /.');
  return s;
};

/** Each field's rule: (value, the current settings) -> the value to store, or throws "<rule> Not saved." */
export const FIELDS = {
  provider: (v) => (PROVIDERS.includes(String(v ?? '').trim()) ? String(v).trim() : refuse(`One of ${PROVIDERS.join(', ')}.`)),
  model: text(80),
  rndModel: text(80, { empty: true }),
  permissionMode: (v) => (PERMISSION_MODES.includes(String(v ?? '').trim()) ? String(v).trim() : refuse(`One of ${PERMISSION_MODES.join(', ')}.`)),
  maxAgents: between(1, 16),
  maxDevs: (v, cur) => between(1, cur.maxAgents, `Agents at once (${cur.maxAgents})`)(v),
  runTimeoutMin: between(10, 600),
  defaultAnswerMin: between(1, 1440),
  remarkBatchMin: between(0, 240),
  buildCache: onOff,
  buildCacheGB: (v) => {
    const s = typeof v === 'number' ? String(v) : String(v ?? '').trim();
    if (!/^[1-9]\d{0,2}$/.test(s) || Number(s) > 500) throw Object.assign(new Error(BUILD_CACHE_RULE), { exact: true });
    return Number(s);
  },
  // <repo> is required: one folder for every project would mix their threads' clones (S1 of one, S1 of another).
  rndClones: (v) => (rndEnding(v) ? String(v).trim() : refuse(RND_RULE)),
  tts: (v, cur) => {
    let o = v;
    if (typeof o === 'string') { try { o = JSON.parse(o); } catch { refuse('The voice: { provider, voice, rate }.'); } }
    if (!o || typeof o !== 'object' || Array.isArray(o)) refuse('The voice: { provider, voice, rate }.');
    try { return ttsClean({ tts: cur.tts }, o); } catch (e) { return refuse(`${e.message[0].toUpperCase()}${e.message.slice(1)}.`); }
  },
  tsvgPlayer: aPath,
  whisperBin: aPath,
  whisperModel: aPath,
  ffmpegBin: aPath,
  bell: onOff,
  bellEveryMin: between(5, 1440),
  commitAuthor: (v) => {
    const s = v == null ? '' : String(v).trim();
    if (!s) return AUTHOR_DEFAULT;
    const a = parseAuthor(s);
    if (!a) throw new Error(AUTHOR_RULE);
    return `${a.name} <${a.email}>`;
  },
  ownerTests: (v) => {
    const s = v === true ? 'on' : v === false ? 'off' : String(v ?? '').trim().toLowerCase();
    if (s !== 'on' && s !== 'off') throw Object.assign(new Error(OWNER_TESTS_RULE), { exact: true });
    return s;
  },
};

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => { const t = `${f}.${process.pid}.tmp`; fs.writeFileSync(t, JSON.stringify(v, null, 2) + '\n'); fs.renameSync(t, f); };

/** The orch-wide values out of a loaded config (lib/config.mjs loadConfig): what the page and `jo settings` show. */
export function orchSettings(cfg) {
  const out = Object.fromEntries(ORCH_KEYS.filter((k) => k !== 'tts').map((k) => [k, cfg[k] ?? null]));
  out.tts = ttsOf({ tts: cfg.tts });
  return out;
}

/**
 * Checks and stores one orch-wide setting in ORCH_HOME/config.json; every other key there stays as it is.
 * `cur` is the settings now (for the rules that depend on another field). Returns { key, value, also }.
 * Lowering maxAgents under maxDevs lowers maxDevs with it (the rule "1 to Agents at once" keeps holding).
 */
export function saveSetting(home, key, value, cur) {
  if (!ORCH_KEYS.includes(key)) throw new Error(`unknown orch-wide setting ${key} (one of ${ORCH_KEYS.join(', ')})`);
  const v = FIELDS[key](value, cur);
  const file = path.join(home, 'config.json');
  const raw = fs.existsSync(file) ? readJson(file) : {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${file} is not valid JSON: fix it by hand first. Not saved.`);
  const also = {};
  if (key === 'rndModel' && v == null) delete raw.rndModel;
  else if (key === 'commitAuthor' && !String(value ?? '').trim()) delete raw.commitAuthor; // '': the default again
  else raw[key] = v;
  if (key === 'maxAgents' && Number(cur.maxDevs) > v) also.maxDevs = raw.maxDevs = v;
  fs.mkdirSync(home, { recursive: true });
  writeJson(file, raw);
  return { key, value: v, ...(Object.keys(also).length ? { also } : {}) };
}

/**
 * The first start of 1.0.0: each project.json loses the settings that are orch-wide now. One log line per project
 * that had any ("projA: dropped model, bell (now orch-wide)"). Safe to run on every start: nothing left, no line.
 */
export function dropMoved(home, log = () => {}) {
  const dir = path.join(home, 'projects');
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const id of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, id, 'project.json');
    const p = readJson(f);
    if (!p || typeof p !== 'object' || !p.settings || typeof p.settings !== 'object') continue;
    const gone = Object.keys(p.settings).filter((k) => MOVED_KEYS.includes(k));
    if (!gone.length) continue;
    for (const k of gone) delete p.settings[k];
    try { writeJson(f, p); } catch (e) { log(`${p.id ?? id}: could not drop ${gone.join(', ')}: ${e.message}`); continue; }
    log(`${p.id ?? id}: dropped ${gone.join(', ')} (now orch-wide)`);
    out.push({ id: p.id ?? id, dropped: gone });
  }
  return out;
}

/**
 * The secure name: https://<tailscaleCert>:<httpsPort>, with its certificate's end, while tlsCert is a certificate
 * for that name that has not expired. Null otherwise (the setting unset, no file, another name, expired), so the
 * next payload after the certificate ends has none. The certificate is read again only when its file changes.
 */
const certCache = new Map();
export function secureName(cfg, now = Date.now()) {
  const name = String(cfg.tailscaleCert ?? '').trim().replace(/\.$/, '').toLowerCase();
  if (!name || !cfg.httpsPort || !cfg.tlsCert) return null;
  let st; try { st = fs.statSync(cfg.tlsCert); } catch { return null; }
  let c = certCache.get(cfg.tlsCert);
  if (!c || c.mtime !== st.mtimeMs || c.size !== st.size) {
    try {
      const x = new X509Certificate(fs.readFileSync(cfg.tlsCert));
      c = { mtime: st.mtimeMs, size: st.size, end: Date.parse(x.validTo), start: Date.parse(x.validFrom), names: (x.subjectAltName ?? '').split(', ').filter((n) => n.startsWith('DNS:')).map((n) => n.slice(4).toLowerCase()) };
    } catch { c = { mtime: st.mtimeMs, size: st.size, end: 0, start: 0, names: [] }; }
    certCache.set(cfg.tlsCert, c);
  }
  if (!c.end || now >= c.end || now < c.start || !c.names.includes(name)) return null;
  return { url: `https://${name}:${cfg.httpsPort}`, until: new Date(c.end).toISOString() };
}

/** What every scope's payload carries as `orch`: the orch-wide settings, the secure name, the ports. */
export function orchPayload(cfg, now = Date.now()) {
  const settings = orchSettings(cfg);
  const found = Object.fromEntries(['tsvgPlayer', 'whisperBin', 'whisperModel', 'ffmpegBin'].map((k) => [k, !!(cfg[k] && fs.existsSync(cfg[k]))]));
  return { settings, found, secure: secureName(cfg, now), httpPort: cfg.port, httpsPort: cfg.httpsPort || 0 };
}
