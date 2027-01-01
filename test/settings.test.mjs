// Orch-wide settings (lib/settings.mjs): the rules of each field, config.json kept, old project values dropped at
// start, the secure name; form answers from the outbox applied once or refused with the reason. Then a scratch
// engine with 4 projects and the fake claude: a change reaches every project's next job without a restart, a
// running job keeps its value, jo settings / jo url / jo project open, agents refused.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { apply } from '../lib/commands.mjs';
import { loadConfig } from '../lib/config.mjs';
import { defaultAnswers } from '../lib/flow.mjs';
import { createProject } from '../lib/projects.mjs';
import { createServer } from '../lib/server.mjs';
import { markOff } from '../lib/runner.mjs';
import { clonesDir } from '../lib/rnd.mjs';
import { dropMoved, FIELDS, orchPayload, orchSettings, parseAuthor, RND_RULE, saveSetting, secureName, usableAuthor, usableRndClones } from '../lib/settings.mjs';
import { newState, openStore } from '../lib/store.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// A port the system gives (listen on 0 on 0.0.0.0, like the engine), only >= 50000: no test file picks a fixed range
// there, so two files running at once never meet on one (1.3.1 C3). The engine counts as started only when the state
// it serves names its own pid; else it starts again on new ports (another run may have taken one in between).
const freePort = async () => { for (;;) { const p = await new Promise((ok, bad) => { const s = net.createServer(); s.on('error', bad); s.listen(0, '0.0.0.0', () => { const { port } = s.address(); s.close(() => ok(port)); }); }); if (p >= 50_000) return p; } };
/** start(port, httpsPort) spawns the engine; answers { eng, port, httpsPort } once /api/state names eng's pid. */
async function engineOn(start) {
  for (let i = 0; i < 6; i++) {
    const [port, httpsPort] = [await freePort(), await freePort()];
    const eng = start(port, httpsPort);
    let gone = false;
    const done = new Promise((r) => eng.on('exit', () => { gone = true; r(); }));
    const end = Date.now() + 60_000;
    while (!gone && Date.now() < end) {
      try { if ((await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()).state.engine.pid === eng.pid) return { eng, port, httpsPort }; } catch {}
      await sleep(150);
    }
    eng.kill('SIGTERM');
    await done; // its pid file goes with it: the next start would refuse while it stands
  }
  throw new Error('the scratch engine did not start');
}
// fetch with a new connection each time: a spawnSync (jo) blocks this process for seconds on a loaded machine, the
// engine closes a kept-alive socket meanwhile and the next request got ECONNRESET ("fetch failed", 1.3.1 M497).
const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((ok, bad) => {
  const r = http.request(url, { method, headers, agent: false }, (res) => {
    const parts = [];
    res.on('data', (d) => parts.push(d));
    res.on('end', () => { const text = Buffer.concat(parts).toString('utf8'); ok({ ok: res.statusCode < 300, status: res.statusCode, headers: { get: (k) => res.headers[k.toLowerCase()] ?? null }, text: async () => text, json: async () => JSON.parse(text) }); });
    res.on('error', bad);
  });
  r.on('error', bad);
  r.end(body);
});
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-settings-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
// The tests never use the agent's own engine: no JO_ variable of the shell that runs them reaches a child.
const cleanEnv = (extra) => { const e = { ...process.env, ...extra }; for (const k of ['JO_TOKEN', 'JO_AGENT', 'JO_STATE_DIR', 'JO_REPO', 'JO_PROJECT', 'JO_MEMORY_DIR', 'JO_FLAG', 'JO_MAIN', 'JO_URL', 'JO_HOME_URL']) if (!(k in (extra ?? {}))) delete e[k]; return e; };

/** A certificate for `name`, valid from now for `days` (openssl, like lib/tls.mjs). */
function cert(dir, name, days = 2) {
  fs.mkdirSync(dir, { recursive: true });
  const key = path.join(dir, 'key.pem');
  const crt = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', String(days), '-keyout', key, '-out', crt, '-subj', `/CN=${name}`, '-addext', `subjectAltName=DNS:${name}`], { stdio: 'ignore' });
  return { key, crt };
}

test('rndClones (1.0.2 R5a, F39): <repo> plus a name ending, refused with the rule text otherwise; beside the repository at every depth', () => {
  const home = path.join(tmp, 'rnd-rule');
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ owner: 'Owner', rndClones: '<repo>-rnd' }));
  const cur = () => orchSettings(loadConfig({ ...JSON.parse(fs.readFileSync(file, 'utf8')) }));
  const before = fs.readFileSync(file, 'utf8');
  const refused = ['<repo>/..rnd', '<repo>/../..', 'rnd/<repo>', '<repo>', '<repo>/sub', '<repo>/../shared', '/abs/clones', '<repo>/..<repo>', '<repo>/../../..<repo>-rnd', '<repo>/../../a<repo>', '<repo><repo>', '<repo>..', `<repo>${'a'.repeat(65)}`];
  assert.equal(refused.length, 13);
  for (const bad of refused) assert.throws(() => saveSetting(home, 'rndClones', bad, cur()), { message: 'rndClones must be <repo> followed by a name ending (letters, digits, - _ .), for example <repo>-rnd. Not saved.' }, bad);
  for (const bad of ['<repo>.', '', '  ', '<repo>-a b', '<repo>-\0', null]) assert.throws(() => saveSetting(home, 'rndClones', bad, cur()), /rndClones must be <repo> followed by a name ending/, String(bad));
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a refused value is not saved');
  assert.equal(saveSetting(home, 'rndClones', `<repo>${'a'.repeat(64)}`, cur()).value, `<repo>${'a'.repeat(64)}`, '64 characters is the edge');
  let beside = 0;
  for (const good of ['<repo>-rnd', '<repo>.rnd', '<repo>_clones']) {
    assert.equal(saveSetting(home, 'rndClones', good, cur()).value, good);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).rndClones, good);
    for (const repo of ['/r', '/u/r', '/a/b/c/r']) {
      const dir = clonesDir({ repo, rndClones: good });
      assert.equal(dir, repo + good.slice(6));
      if (path.dirname(dir) === path.dirname(repo) && dir !== repo) beside++;
    }
  }
  assert.equal(beside, 9, '9 of 9 clone folders beside the repository');
  // Every refused value, if it reached clonesDir anyway (a hand edit), lands on <repo>-rnd, never on the repository.
  for (const bad of refused.filter((v) => v.includes('<repo>'))) for (const repo of ['/r', '/u/r', '/a/b/c/r']) assert.equal(clonesDir({ repo, rndClones: bad }), `${repo}-rnd`, `${bad} at ${repo}`);
  assert.equal(usableRndClones('<repo>/..<repo>'), '<repo>-rnd');
  assert.equal(usableRndClones('/abs/clones'), '<repo>-rnd', 'a stored folder without <repo> is not used either');
  assert.equal(usableRndClones('<repo>.rnd'), '<repo>.rnd');
  // The page checks the same rule (web/settings.js), for a stored value the engine does not use.
  const ctx = vm.createContext({ URL, URLSearchParams, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(path.join(HERE, '../web/settings.js'), 'utf8'), ctx);
  const W = ctx.orchSettings._t;
  assert.equal(W.RND_RULE, RND_RULE);
  for (const v of refused) assert.equal(W.rndFits(v), false, v);
  for (const v of ['<repo>-rnd', '<repo>.rnd', '<repo>_clones']) assert.equal(W.rndFits(v), true, v);
  assert.equal(W.storedRule('rndClones', '<repo>/..<repo>'), RND_RULE);
  assert.equal(W.storedRule('rndClones', '<repo>-rnd'), '');
  assert.equal(W.storedRule('model', '<repo>/..'), '');
});

test('commitAuthor (1.1.0 S2b): Name <email>, refused with the rule text and the old value kept; empty sets the default again', () => {
  const home = path.join(tmp, 'author');
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ owner: 'Owner', model: 'opus' }));
  const cur = () => orchSettings(loadConfig({ home }));
  assert.equal(cur().commitAuthor, 'orch <orch@noreply.invalid>', 'the default');
  assert.deepEqual(saveSetting(home, 'commitAuthor', 'Alpha Dev <dev@example.com>', cur()), { key: 'commitAuthor', value: 'Alpha Dev <dev@example.com>' });
  assert.equal(cur().commitAuthor, 'Alpha Dev <dev@example.com>');
  const before = fs.readFileSync(file, 'utf8');
  const refused = ['orch', '<a@b>', 'orch <ab>', `${'n'.repeat(100)} <${'e'.repeat(94)}@b.c>`, 'x <a b@c>', 'x <a@b@c>', 'a<b <a@b>', `${'n'.repeat(101)} <a@b>`, '   <a@b>', 'x <@b>', 'x <a@>', 'x a@b', '. <a@b>', '"" <a@b>', ", <a@b>", "'\\ <a@b>", 'x\u0000y <a@b>', 'n <a\u0000@b>', 'x\u0001 <a@b>', 'x\ny <a@b>'];
  assert.equal(refused[3].length, 201);
  for (const bad of refused) assert.throws(() => saveSetting(home, 'commitAuthor', bad, cur()), { message: 'Commit author must look like: Name <email>' }, bad);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'the old value stays');
  // The edges: a name of 100 characters, 200 characters in all.
  const n100 = `${'n'.repeat(100)} <a@b>`;
  assert.equal(saveSetting(home, 'commitAuthor', n100, cur()).value, n100);
  const all200 = `n <${'e'.repeat(194)}@b>`;
  assert.equal(all200.length, 200);
  assert.equal(saveSetting(home, 'commitAuthor', all200, cur()).value, all200);
  assert.equal(saveSetting(home, 'commitAuthor', '  Alpha Dev   <dev@example.com>  ', cur()).value, 'Alpha Dev <dev@example.com>', 'spaces around are cut');
  // '' and spaces: the default again, and the key leaves config.json.
  assert.equal(saveSetting(home, 'commitAuthor', '', cur()).value, 'orch <orch@noreply.invalid>');
  assert.equal('commitAuthor' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).model, 'opus', 'the other keys stay');
  assert.equal(cur().commitAuthor, 'orch <orch@noreply.invalid>');
  saveSetting(home, 'commitAuthor', 'Alpha Dev <dev@example.com>', cur());
  assert.equal(saveSetting(home, 'commitAuthor', '  ', cur()).value, 'orch <orch@noreply.invalid>');
  // A value written by hand that does not fit is never committed with.
  assert.deepEqual(parseAuthor('Alpha Dev <dev@example.com>'), { name: 'Alpha Dev', email: 'dev@example.com' });
  assert.deepEqual(usableAuthor('nobody'), { name: 'orch', email: 'orch@noreply.invalid' });
  assert.deepEqual(usableAuthor(null), { name: 'orch', email: 'orch@noreply.invalid' });
});

test('settings.set rules: saved with the other keys kept; refused with the rule text and nothing changes', () => {
  const home = path.join(tmp, 'rules');
  fs.mkdirSync(home, { recursive: true });
  const file = path.join(home, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ owner: 'Sam', port: 4999, tailscaleCert: 'mac.example.ts.net', model: 'opus' }));
  const cur = () => orchSettings(loadConfig({ ...JSON.parse(fs.readFileSync(file, 'utf8')) }));
  // SE2
  assert.deepEqual(saveSetting(home, 'maxDevs', '3', cur()), { key: 'maxDevs', value: 3 });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.maxDevs, 3);
  assert.equal(saved.owner, 'Sam');
  assert.equal(saved.port, 4999);
  assert.equal(saved.tailscaleCert, 'mac.example.ts.net');
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => saveSetting(home, 'maxDevs', 0, cur()), { message: 'Between 1 and Agents at once (8). Not saved.' });
  assert.throws(() => saveSetting(home, 'maxDevs', 99, cur()), { message: 'Between 1 and Agents at once (8). Not saved.' });
  assert.throws(() => saveSetting(home, 'model', '', cur()), { message: 'Not empty, at most 80 characters. Not saved.' });
  assert.throws(() => saveSetting(home, 'model', 'x'.repeat(81), cur()), /at most 80 characters/);
  assert.throws(() => saveSetting(home, 'maxAgents', 17, cur()), { message: 'Between 1 and 16. Not saved.' });
  assert.throws(() => saveSetting(home, 'maxAgents', 2.5, cur()), { message: 'Between 1 and 16. Not saved.' });
  assert.throws(() => saveSetting(home, 'runTimeoutMin', 9, cur()), { message: 'Between 10 and 600. Not saved.' });
  assert.throws(() => saveSetting(home, 'defaultAnswerMin', 1441, cur()), { message: 'Between 1 and 1440. Not saved.' });
  assert.throws(() => saveSetting(home, 'remarkBatchMin', -1, cur()), { message: 'Between 0 and 240. Not saved.' });
  assert.throws(() => saveSetting(home, 'bellEveryMin', 4, cur()), { message: 'Between 5 and 1440. Not saved.' });
  assert.throws(() => saveSetting(home, 'permissionMode', 'yolo', cur()), { message: 'One of acceptEdits, auto, bypassPermissions, default, dontAsk, plan. Not saved.' });
  assert.throws(() => saveSetting(home, 'bell', 'maybe', cur()), { message: 'On or off. Not saved.' });
  assert.throws(() => saveSetting(home, 'whisperBin', 'whisper', cur()), { message: 'A full path, starting with /. Not saved.' });
  // P12a, 1.0.2 R5a: only <repo> plus a name ending (the full list is in its own test below)
  for (const bad of ['/tmp/clones', '<repo>', '<repo>/clones', '<repo>/..', '<repo>/../..', '<repo>/..rnd', 'rel-<repo>', '<repo>/../shared', '~/<repo>-rnd']) assert.throws(() => saveSetting(home, 'rndClones', bad, cur()), { message: 'rndClones must be <repo> followed by a name ending (letters, digits, - _ .), for example <repo>-rnd. Not saved.' }, bad);
  assert.throws(() => saveSetting(home, 'tts', { provider: 'nope' }, cur()), /Provider is one of browser, voca, kokoro\. Not saved\./);
  assert.throws(() => saveSetting(home, 'port', 1, cur()), /unknown orch-wide setting port/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a refused value changes nothing');
  // the edges are allowed
  assert.equal(saveSetting(home, 'maxAgents', 16, cur()).value, 16);
  assert.equal(saveSetting(home, 'maxDevs', 16, cur()).value, 16);
  assert.equal(saveSetting(home, 'remarkBatchMin', 0, cur()).value, 0);
  assert.equal(saveSetting(home, 'defaultAnswerMin', 1, cur()).value, 1);
  assert.equal(saveSetting(home, 'bell', 'off', cur()).value, false);
  assert.equal(saveSetting(home, 'buildCache', true, cur()).value, true);
  assert.equal(saveSetting(home, 'permissionMode', 'acceptEdits', cur()).value, 'acceptEdits');
  assert.equal(saveSetting(home, 'rndClones', '<repo>-rnd', cur()).value, '<repo>-rnd');
  assert.throws(() => saveSetting(home, 'rndClones', '<repo>-rnd/clones', cur()), /rndClones must be <repo> followed by a name ending/, 'no / in the ending (1.0.2 R5a)');
  assert.equal(saveSetting(home, 'rndModel', '', cur()).value, null);
  assert.ok(!('rndModel' in JSON.parse(fs.readFileSync(file, 'utf8'))), 'empty R&D model: the same as model');
  // lowering the agents under the developers takes the developers down with it
  assert.deepEqual(saveSetting(home, 'maxAgents', 2, cur()), { key: 'maxAgents', value: 2, also: { maxDevs: 2 } });
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).maxDevs, 2);
  // the voice: changed in part, the rest kept
  saveSetting(home, 'tts', { provider: 'kokoro', voice: 'af_heart' }, cur());
  assert.deepEqual(saveSetting(home, 'tts', { rate: 1.5 }, cur()).value, { provider: 'kokoro', voice: 'af_heart', rate: 1.5 });
  // a config.json the owner broke by hand is never overwritten
  const last = cur();
  fs.writeFileSync(file, '{ broken');
  assert.throws(() => saveSetting(home, 'maxDevs', 2, last), /not valid JSON/);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  assert.equal(typeof FIELDS.model, 'function');
});

test('old per-project values of moved settings are dropped once, one log line per project', () => {
  const home = path.join(tmp, 'drop');
  const repo = path.join(tmp, 'drop-repo');
  fs.mkdirSync(repo, { recursive: true });
  for (const id of ['alpha', 'beta', 'gamma']) {
    fs.mkdirSync(path.join(repo, id));
    createProject(home, { id, name: id, repo: path.join(repo, id) });
  }
  const pj = (id) => path.join(home, 'projects', id, 'project.json');
  for (const id of ['alpha', 'beta']) { const p = JSON.parse(fs.readFileSync(pj(id), 'utf8')); p.settings = { major: 3, model: 'haiku', bell: false, maxDevs: 2 }; fs.writeFileSync(pj(id), JSON.stringify(p)); }
  const lines = [];
  const out = dropMoved(home, (m) => lines.push(m));
  assert.deepEqual(lines, ['alpha: dropped model, bell, maxDevs (now orch-wide)', 'beta: dropped model, bell, maxDevs (now orch-wide)']);
  assert.equal(out.length, 2);
  assert.deepEqual(JSON.parse(fs.readFileSync(pj('alpha'), 'utf8')).settings, { major: 3 });
  assert.deepEqual(dropMoved(home, (m) => lines.push(m)), [], 'the next start finds nothing');
  assert.equal(lines.length, 2);
});

// 1.6.0 S6: ownerTests is on or off, off by default; the owner rule of a drop decides who sets it (settingsSet).
test('ownerTests (1.6.0 S6): on or off, default off, the rule text; only a sure owner sets it, each refusal with its text', async () => {
  const { settingsSet } = await import('../lib/home.mjs');
  const { ORCH_KEYS } = await import('../lib/settings.mjs');
  assert.equal(ORCH_KEYS.length, 21); // provider + the 20 existing keys (buildCacheGB after buildCache, ownerTests last)
  assert.equal(ORCH_KEYS[0], 'provider');
  assert.equal(ORCH_KEYS.at(-1), 'ownerTests');
  assert.equal(ORCH_KEYS[ORCH_KEYS.indexOf('buildCache') + 1], 'buildCacheGB');
  assert.equal(loadConfig({ home: fs.mkdtempSync(path.join(tmp, 'ot-')) }).ownerTests, 'off');
  const home = fs.mkdtempSync(path.join(tmp, 'ot-set-'));
  const cur = () => orchSettings(loadConfig({ home }));
  assert.equal(cur().ownerTests, 'off');
  for (const [v, want] of [['on', 'on'], ['off', 'off'], [' ON ', 'on'], [true, 'on'], [false, 'off']]) assert.equal(saveSetting(home, 'ownerTests', v, cur()).value, want, String(v));
  for (const bad of ['yes', '1', '', null, 'onn', 0]) assert.throws(() => saveSetting(home, 'ownerTests', bad, cur()), { message: 'ownerTests is on or off.' }, String(bad));
  assert.equal(cur().ownerTests, 'off', 'a refusal keeps the value');
  const set = [];
  const orch = { set: (k, v) => { set.push([k, v]); return { key: k, value: v }; } };
  const ONLY = 'Only the owner can turn the owner-test runner on or off, on the page or from their own terminal.';
  for (const actor of [{ kind: 'agent', id: 'A1', role: 'qaqc' }, { kind: 'agent', id: 'A2', role: 'developer' }, { kind: 'rnd', id: 'R1' }, { kind: 'rnd', id: 'R2', role: 'setup' }, { kind: 'main' }, { kind: 'owner', origin: 'agent' }, { kind: 'owner', origin: null, late: 'not known within 1 s' }, { kind: 'owner' }]) {
    assert.throws(() => settingsSet(orch, { key: 'ownerTests', value: 'on' }, actor), { message: ONLY }, JSON.stringify(actor));
  }
  let e = null;
  try { settingsSet(orch, { key: 'ownerTests', value: 'on' }, { kind: 'owner', origin: 'agent' }); } catch (x) { e = x; }
  assert.equal(e.log, 'settings.set ownerTests refused: tokenless sender is agent');
  assert.throws(() => settingsSet(orch, { key: 'ownerTests', value: 'off' }, { kind: 'owner', origin: 'unmarked (agent mark off)' }), { message: 'Restart orch at normal priority to turn the owner-test runner on or off.' });
  assert.deepEqual(set, [], 'nothing set');
  assert.deepEqual(settingsSet(orch, { key: 'ownerTests', value: 'on' }, { kind: 'owner', origin: 'owner' }), { key: 'ownerTests', value: 'on' });
  // the other keys keep their 1.0 rule: the owner by kind
  assert.throws(() => settingsSet(orch, { key: 'maxDevs', value: 2 }, { kind: 'agent', role: 'qaqc' }), { message: 'Only the owner changes orch-wide settings.' });
});

test('the secure name: none when unset, the name while its certificate is valid, none once it expired', () => {
  const { key, crt } = cert(path.join(tmp, 'cert'), 'mac.example.ts.net', 2);
  const base = { httpsPort: 4791, port: 4790, tlsCert: crt, tlsKey: key };
  assert.equal(secureName({ ...base, tailscaleCert: null }), null);
  const s = secureName({ ...base, tailscaleCert: 'mac.example.ts.net' });
  assert.equal(s.url, 'https://mac.example.ts.net:4791');
  const end = Date.parse(s.until);
  assert.ok(end > Date.now() + 86_400_000 && end <= Date.now() + 2 * 86_400_000 + 60_000, s.until);
  assert.equal(secureName({ ...base, tailscaleCert: 'mac.example.ts.net' }, end + 1), null, 'expired: the next payload has none');
  assert.equal(secureName({ ...base, tailscaleCert: 'other.example.ts.net' }), null, 'a certificate for another name');
  assert.equal(secureName({ ...base, tailscaleCert: 'mac.example.ts.net', tlsCert: path.join(tmp, 'nope.pem') }), null);
  assert.equal(secureName({ ...base, tailscaleCert: 'mac.example.ts.net', httpsPort: 0 }), null, 'https off');
  const pay = orchPayload({ ...loadConfig(), ...base, tailscaleCert: 'mac.example.ts.net' });
  assert.deepEqual(Object.keys(pay).sort(), ['found', 'httpPort', 'httpsPort', 'secure', 'settings']);
  assert.deepEqual(Object.keys(pay.settings).sort(), ['bell', 'bellEveryMin', 'buildCache', 'buildCacheGB', 'commitAuthor', 'defaultAnswerMin', 'ffmpegBin', 'maxAgents', 'maxDevs', 'model', 'ownerTests', 'permissionMode', 'provider', 'remarkBatchMin', 'rndClones', 'rndModel', 'runTimeoutMin', 'tsvgPlayer', 'tts', 'whisperBin', 'whisperModel']);
  assert.equal(pay.httpPort, 4790);
});

test('a form answer from the outbox: applied once per client id; refused with the reason once the form defaulted', async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'of6-'));
  const store = openStore(dir);
  const s = store.state;
  const form = [{ id: 'a', q: 'Which?', options: ['One', 'Two'], recommended: 0 }];
  const at = new Date(Date.now() - 30_000).toISOString();
  s.questions.push({ id: 'Q1', from: 'product-owner', text: 'Pick', form, status: 'open', at }, { id: 'Q2', from: 'product-owner', text: 'Pick again', form, status: 'open', at }, { id: 'Q3', from: 'product-owner', text: 'Gone', form, status: 'open', at }, { id: 'Q4', from: 'product-owner', text: 'Later', form, status: 'open', at });
  const server = createServer({ cfg: loadConfig({ stateDir: dir }), store });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const post = (body) => fetch(`http://127.0.0.1:${server.address().port}/api/cmd`, { method: 'POST', body: JSON.stringify(body) });
  try {
    const send = { name: 'question.answer', args: { question: 'Q1', answers: { a: 'Two' } }, cid: 'c-of6-1' };
    const r1 = await post(send);
    assert.equal(r1.status, 200);
    const r2 = await (await post(send)).json();
    assert.equal(r2.duplicate, true, 'the same client id again: answered as before');
    assert.equal(s.chat.filter((m) => m.kind === 'answer' && m.question === 'Q1').length, 1, 'applied once');
    assert.equal(s.questions[0].answers.a, 'Two');
    // Q2 waits in the outbox while the engine goes on with the recommended answers (defaultAnswerMin 1)
    defaultAnswers(s, 1, Date.now() + 61_000);
    assert.equal(s.questions[1].defaulted, true);
    const late = await post({ name: 'question.answer', args: { question: 'Q2', answers: { a: 'Two' } }, cid: 'c-of6-2' });
    assert.equal(late.status, 400);
    const d = new Date(s.questions[1].answered_at);
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    assert.equal((await late.json()).error, `this question was already settled with the recommended answers at ${hm}.`);
    assert.equal(s.questions[1].changed, undefined, 'nothing changed');
    // the page's own "change the recommended answers" form (change: true) and `jo answer` (no client id) still work
    assert.equal((await post({ name: 'question.answer', args: { question: 'Q2', answers: { a: 'Two' }, change: true }, cid: 'c-of6-3' })).status, 200);
    assert.equal(s.questions[1].changed.diff[0], 'a');
    // P12b: answered and then changed: another outbox answer (even a change) is refused with I3's text and the time
    // of the owner's earlier answer, 24-hour
    const ch = new Date(s.questions[1].changed.at);
    const chm = `${String(ch.getHours()).padStart(2, '0')}:${String(ch.getMinutes()).padStart(2, '0')}`;
    for (const extra of [{}, { change: true }]) {
      const again = await post({ name: 'question.answer', args: { question: 'Q2', answers: { a: 'One' }, ...extra }, cid: `c-of6-ch${Object.keys(extra).length}` });
      assert.equal(again.status, 400);
      assert.equal((await again.json()).error, `this question was already answered at ${chm}.`);
    }
    assert.equal(s.questions[1].changed.answers.a, 'Two', 'the change stays');
    // P12b: answered by the owner, then the same answer from another device's outbox (another client id)
    const a1 = new Date(s.questions[0].answered_at);
    const a1m = `${String(a1.getHours()).padStart(2, '0')}:${String(a1.getMinutes()).padStart(2, '0')}`;
    assert.match(a1m, /^\d\d:\d\d$/);
    const dup = await post({ name: 'question.answer', args: { question: 'Q1', answers: { a: 'One' } }, cid: 'c-of6-other' });
    assert.equal(dup.status, 400);
    assert.equal((await dup.json()).error, `this question was already answered at ${a1m}.`);
    assert.equal(s.questions[0].answers.a, 'Two');
    // docs/api.html lists the same text
    assert.ok(fs.readFileSync(path.join(HERE, '../docs/api.html'), 'utf8').includes('<code>this question was already answered at HH:MM.</code>'));
    // the outbox's client id says when the answer was made: before the default = refused, after it = a change
    defaultAnswers(s, 1, Date.now() + 61_000);
    const cidAt = (t) => `c-${t.toString(36)}-abcdefgh`;
    const settledAt = Date.parse(s.questions[3].answered_at);
    assert.equal((await post({ name: 'question.answer', args: { question: 'Q4', answers: { a: 'Two' } }, cid: cidAt(settledAt - 5_000) })).status, 400, 'made while the form was open');
    assert.equal((await post({ name: 'question.answer', args: { question: 'Q4', answers: { a: 'Two' } }, cid: cidAt(settledAt + 5_000) })).status, 200, 'made on the Change answers form');
    assert.equal(s.questions[3].changed.diff[0], 'a');
    // withdrawn meanwhile, and a question that is gone
    apply(s, 'question.withdraw', { ids: 'Q3', why: 'not needed' }, { kind: 'main' });
    assert.match((await (await post({ name: 'question.answer', args: { question: 'Q3', answers: { a: 'One' } }, cid: 'c-of6-4' })).json()).error, /^this question was withdrawn at \d\d:\d\d: not needed\.$/);
    assert.equal((await (await post({ name: 'question.answer', args: { question: 'Q9', answers: { a: 'One' } }, cid: 'c-of6-5' })).json()).error, 'this question is gone (its thread was deleted)');
  } finally { server.close(); }
});

test('scratch engine: settings orch-wide, old values dropped, next job uses a change, jo settings/url/open', { timeout: 300_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(tmp, 'engine-'));
  const home = path.join(dir, 'home');
  const { key, crt } = cert(path.join(dir, 'real'), 'localhost', 2);
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ owner: 'Sam', keepme: 'yes', model: 'stand-in-1', tailscaleCert: 'localhost', tlsCert: crt, tlsKey: key, demo: false }));
  // An ORCH_HOME in the shape of an old one: per-project model, bell, maxDevs; a voice on home and on a project.
  const ids = ['pa', 'pb', 'pc', 'pd'];
  for (const id of ids) {
    const repo = path.join(dir, `repo-${id}`);
    fs.mkdirSync(repo);
    createProject(home, { id, name: id.toUpperCase(), repo, enabled: id !== 'pd' });
    const f = path.join(home, 'projects', id, 'project.json');
    const p = JSON.parse(fs.readFileSync(f, 'utf8'));
    if (id !== 'pd') p.settings = { major: 2, model: `own-${id}`, bell: true, maxDevs: 1 };
    fs.writeFileSync(f, JSON.stringify(p));
  }
  const hstore = openStore(path.join(home, 'home'));
  hstore.state.tts = { provider: 'voca', voice: null, rate: 1.25 };
  hstore.save();
  const pst = openStore(path.join(home, 'projects', 'pa', 'state'));
  pst.state.tts = { provider: 'kokoro', voice: 'bf_emma', rate: 1 };
  pst.save();
  const dstore = openStore(path.join(home, 'projects', 'pd', 'state')); // pd has a release: its major is fixed
  dstore.state.releases.push({ id: '1.0.0', stage: 'achieved', title: 'Old', tasks: [], qaqc: [], qaqcPlan: [], thread: [], stages: {} });
  dstore.save();
  const plan = path.join(dir, 'plan.json');
  fs.writeFileSync(plan, JSON.stringify({ i: 0, steps: Array(20).fill('hang'), calls: [] }));
  const envFor = (p, hp) => cleanEnv({ ORCH_HOME: home, JO_PORT: String(p), JO_HTTPS_PORT: String(hp), JO_CLAUDE_BIN: path.join(HERE, 'fake-claude.mjs'), JO_TICK_MS: '300', JO_BELL_CMD: '', FAKE_PLAN: plan, JO_ORIGIN_MS: '60000' });
  const { eng, port, httpsPort } = await engineOn((p, hp) => spawn(process.execPath, [path.join(HERE, '../lib/engine.mjs')], { env: envFor(p, hp), stdio: 'ignore' }));
  const env = envFor(port, httpsPort);
  const HOME = `http://127.0.0.1:${port}`;
  const jo = (args, extra = {}) => execFileSync(process.execPath, [path.join(HERE, '../bin/jo.mjs'), ...args], { env: cleanEnv({ ...env, ...extra }), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const joFails = (args, extra = {}) => { try { jo(args, extra); } catch (e) { return String(e.stderr); } throw new Error(`jo ${args.join(' ')} did not fail`); };
  const get = async (p) => (await fetch(HOME + p)).json();
  const calls = () => JSON.parse(fs.readFileSync(plan, 'utf8')).calls;
  const modelOf = (c) => c.args[c.args.indexOf('--model') + 1];
  const until = async (what, fn, ms = 30_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch {} await sleep(150); } throw new Error(`timed out: ${what}`); };
  const pids = new Set();
  // 1.10.0 S1: every key follows the owner rule. At normal priority this process (a parent of the engine) is the owner:
  // it sets keys with jo or the API, retried while the lookup misreads it under load (the owner text, never another).
  // In an agent session (mark off) the engine cannot tell the owner, so the owner's value goes into config.json by hand,
  // which the engine reads again at its next tick: the subject here is where a value reaches, not who may set it.
  const SHARED_ONLY = 'Only the owner can change orch-wide settings, on the page or from their own terminal.';
  const SHARED_OFF = 'Restart orch at normal priority to change orch-wide settings.';
  const asOwner = async (fn) => { const end = Date.now() + 60_000; for (;;) { let v; try { v = await fn(); } catch (e) { v = String(e.stderr ?? e.message); } if (!String(v).includes(SHARED_ONLY) || Date.now() > end) return v; await sleep(500); } };
  const ownerSet = async (key, value, viaOwner, seen) => {
    if (!markOff()) { const out = await asOwner(viaOwner); assert.doesNotMatch(String(out), /Only the owner|Restart orch|Not saved/, `${key}: ${out}`); }
    else { const f = path.join(home, 'config.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), [key]: value })); }
    await until(`${key} is read`, seen);
  };
  try {
    const st = await until('engine', () => get('/api/state'));
    // SE5: the moved keys left each project.json, one log line each, the home value counts
    const log = fs.readFileSync(path.join(home, 'engine.log'), 'utf8');
    for (const id of ['pa', 'pb', 'pc']) {
      assert.match(log, new RegExp(`${id}: dropped model, bell, maxDevs \\(now orch-wide\\)\\n`));
      assert.deepEqual(JSON.parse(fs.readFileSync(path.join(home, 'projects', id, 'project.json'), 'utf8')).settings, { major: 2 });
    }
    assert.doesNotMatch(log, /pd: dropped/);
    assert.doesNotMatch(log, /tick failed|TypeError|ReferenceError/);
    assert.equal(st.orch.settings.model, 'stand-in-1');
    assert.equal(st.orch.settings.maxDevs, 4);
    const pa = await get('/p/pa/api/state');
    assert.equal(pa.orch.settings.model, 'stand-in-1');
    assert.equal(pa.config.maxDevs, 4, 'the project uses the orch-wide value, not its old 1');
    // IN1: the secure name (tailscaleCert set, its certificate valid)
    assert.equal(st.orch.secure.url, `https://localhost:${httpsPort}`);
    assert.equal(pa.orch.secure.url, `https://localhost:${httpsPort}`);
    assert.equal(st.orch.httpPort, port);
    assert.equal(st.orch.httpsPort, httpsPort);
    // SE7: the voice was home's; it is the one voice of every scope, and a change on home reaches them all
    assert.equal(st.orch.settings.tts.provider, 'voca');
    assert.equal((await get('/p/pa/api/tts')).settings.provider, 'voca');
    await ownerSet('tts', { provider: 'browser', voice: null, rate: 1.5 }, () => jo(['settings', 'set', 'tts', '{"provider":"browser","rate":1.5}']), async () => (await get('/api/tts')).settings.rate === 1.5);
    for (const p of ['/p/pa', '/p/pb', '']) assert.deepEqual((await get(`${p}/api/tts`)).settings, { provider: 'browser', voice: null, rate: 1.5 }, p);
    await ownerSet('tts', { provider: 'voca', voice: null, rate: 1.5 }, async () => (await (await fetch(`${HOME}/p/pb/api/cmd`, { method: 'POST', body: JSON.stringify({ name: 'tts.set', args: { provider: 'voca' } }) })).json()).error ?? 'ok', async () => (await get('/p/pa/api/tts')).settings.provider === 'voca');
    assert.equal((await get('/p/pa/api/tts')).settings.provider, 'voca', 'set in one project: every scope has it');
    assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).tts.provider, 'voca');
    // SE6 / SE2 through jo
    const list = jo(['settings']);
    for (const k of ['provider', 'model', 'rndModel', 'permissionMode', 'maxAgents', 'maxDevs', 'runTimeoutMin', 'defaultAnswerMin', 'remarkBatchMin', 'buildCache', 'buildCacheGB', 'rndClones', 'tts', 'tsvgPlayer', 'whisperBin', 'whisperModel', 'ffmpegBin', 'bell', 'bellEveryMin', 'commitAuthor', 'ownerTests']) assert.match(list, new RegExp(`^${k} +\\S`, 'm'), k);
    // B7: 21 keys (with provider), buildCacheGB right after buildCache, 10 by default
    const keys = list.trim().split('\n').map((l) => l.split(/ +/)[0]);
    assert.equal(keys.length, 21, list);
    assert.equal(keys[keys.indexOf('buildCache') + 1], 'buildCacheGB');
    assert.match(list, /^buildCacheGB +10$/m);
    // B2: the owner sets it; every other value is refused with the one text and nothing stored. Since 1.9.1 S1 it
    // follows the owner rule: with the agent mark off (an agent session) the engine cannot tell the owner, so every
    // tokenless set gets the restart text first; at normal priority this process (a parent of the engine) is the owner.
    const before = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    const RULE = markOff() ? 'Restart orch at normal priority to set the build cache limit.' : 'buildCacheGB must be a whole number of GB from 1 to 500';
    // Under load the tokenless lookup can misread this process (inside an owner-test run its ps can answer empty): each
    // owner call is retried with pauses for up to 60 s while it gets the owner-only text, never on another one.
    const ONLY = 'Only the owner can set the build cache limit, on the page or from their own terminal.';
    const retry = async (fn) => { const end = Date.now() + 60_000; for (;;) { const v = await fn(); if (!String(v).includes(ONLY) || Date.now() > end) return v; await sleep(500); } };
    const joSet = (v) => { try { return jo(['settings', 'set', 'buildCacheGB', v]); } catch (e) { return String(e.stderr); } };
    for (const bad of ['0', '501', '2.5', 'ten', '', '-3', '1e2']) assert.equal(await retry(() => joSet(bad)), `${RULE}\n`, bad);
    for (const bad of [0, 501, 2.5, 'ten', '', null]) {
      const r = await retry(async () => { const x = await fetch(`${HOME}/api/cmd`, { method: 'POST', body: JSON.stringify({ name: 'settings.set', args: { key: 'buildCacheGB', value: bad } }) }); return JSON.stringify([x.status, (await x.json()).error]); });
      assert.deepEqual(JSON.parse(r), [400, RULE], String(bad));
    }
    assert.equal(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), before, 'refused: nothing stored');
    if (!markOff()) {
      assert.match(await retry(() => joSet('20')), /Saved: buildCacheGB = 20/);
      assert.equal(JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8')).buildCacheGB, 20);
      assert.match(jo(['settings']), /^buildCacheGB +20$/m, 'read back');
      assert.equal((await get('/api/state')).orch.settings.buildCacheGB, 20);
    } else console.log('# skipped: the owner\'s buildCacheGB save needs the agent mark on (run at normal priority)');
    await ownerSet('maxDevs', 3, () => jo(['settings', 'set', 'maxDevs', '3']), async () => (await get('/api/state')).orch.settings.maxDevs === 3);
    let cfgFile = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    assert.equal(cfgFile.maxDevs, 3);
    assert.equal(cfgFile.keepme, 'yes');
    const raw = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    const DEVS_RULE = markOff() ? /^Restart orch at normal priority to change orch-wide settings\.\n$/ : /Between 1 and Agents at once \(8\)\. Not saved\./;
    assert.match(await asOwner(() => joFails(['settings', 'set', 'maxDevs', '0'])), DEVS_RULE);
    assert.match(await asOwner(() => joFails(['settings', 'set', 'maxDevs', '99'])), DEVS_RULE);
    assert.match(await asOwner(() => joFails(['settings', 'set', 'model', ''])), /jo settings set model <value>|Not empty|Restart orch at normal priority to change orch-wide settings\./);
    const empty = await asOwner(async () => (await (await fetch(`${HOME}/api/cmd`, { method: 'POST', body: JSON.stringify({ name: 'settings.set', args: { key: 'model', value: '' } }) })).json()).error);
    assert.equal(empty, markOff() ? SHARED_OFF : 'Not empty, at most 80 characters. Not saved.');
    assert.equal(fs.readFileSync(path.join(home, 'config.json'), 'utf8'), raw, 'refused: config.json unchanged');
    assert.equal((await get('/p/pc/api/state')).config.maxDevs, 3, 'every project has it at once');
    // moved flags on jo project create|update are refused; the project's own still work; major is fixed after a release
    assert.match(joFails(['project', 'update', 'pa', '--model', 'sonnet']), /^model is an orch-wide setting: set it in orch Settings \(jo settings set model sonnet\)\n$/);
    assert.match(joFails(['project', 'create', '--name', 'X', '--repo', dir, '--max-devs', '2']), /^maxDevs is an orch-wide setting: set it in orch Settings \(jo settings set maxDevs 2\)\n$/);
    const viaApi = await fetch(`${HOME}/api/cmd`, { method: 'POST', body: JSON.stringify({ name: 'project.update', args: { id: 'pa', settings: { bell: false } } }) });
    assert.equal((await viaApi.json()).error, 'bell is an orch-wide setting: set it in orch Settings (jo settings set bell false)');
    const upd = JSON.parse(jo(['project', 'update', 'pb', '--major', '4', '--ship', 'false', '--commit', 'false', '--knowledge', 'docs/knowledge']));
    assert.deepEqual(upd.settings, { major: 4, ship: false, commit: false, knowledge: 'docs/knowledge' });
    // P11: an empty value removes the setting (its default again); a key not sent keeps its value
    assert.deepEqual(JSON.parse(jo(['project', 'update', 'pb', '--ship', ''])).settings, { major: 4, commit: false, knowledge: 'docs/knowledge' });
    assert.ok(!('ship' in JSON.parse(fs.readFileSync(path.join(home, 'projects', 'pb', 'project.json'), 'utf8')).settings), 'project.json has no ship');
    // a project with a release: a major only from the owner, never lower (1.4.0 M1, M2; an agent session's run has the
    // agent mark off, so the owner rule's text comes first there)
    assert.match(joFails(['project', 'update', 'pd', '--major', '0']), /^(Only the owner can set a new major, on the page or from their own terminal\.|Major 0 is not higher than this project's major 1: a new major must be higher\.)\n$/);
    // IN5: jo url and jo project open lead with the secure name
    const url = jo(['url']).split('\n');
    assert.match(url[0], new RegExp(`^https://localhost:${httpsPort}/ +secure name`));
    assert.match(url[1], new RegExp(`^${HOME}/ +demo:`));
    assert.equal(jo(['project', 'open', 'pa']).trim(), `https://localhost:${httpsPort}/p/pa/`);
    // SE3: a job starts with the model of now; a change reaches the next job of every project, no restart
    for (const id of ['pa']) { jo(['start'], { JO_PROJECT: id }); jo(['setup', 'done', '--summary', 'set up'], { JO_PROJECT: id }); jo(['chat', 'Build the first thing'], { JO_PROJECT: id }); }
    await until('pa runs its first job', () => calls().length === 1);
    assert.equal(modelOf(calls()[0]), 'stand-in-1');
    await ownerSet('model', 'stand-in-2', () => jo(['settings', 'set', 'model', 'stand-in-2']), async () => (await get('/api/state')).orch.settings.model === 'stand-in-2');
    for (const id of ['pb', 'pc']) { jo(['start'], { JO_PROJECT: id }); jo(['setup', 'done', '--summary', 'set up'], { JO_PROJECT: id }); jo(['chat', 'Build the next thing'], { JO_PROJECT: id }); }
    await until('pb and pc run a job', () => calls().length === 3);
    await fetch(`${HOME}/p/pa/api/cmd`, { method: 'POST', body: JSON.stringify({ name: 'rnd.send', args: { text: 'look into it' } }) }); // pa's next job
    await until('pa runs its next job', () => calls().length === 4);
    const c = calls();
    assert.deepEqual(c.slice(1).map(modelOf), ['stand-in-2', 'stand-in-2', 'stand-in-2'], JSON.stringify(c.map((x) => [x.agent, modelOf(x)])));
    const sa = await get('/p/pa/api/state');
    const first = sa.state.agents.find((a) => a.id === c[0].agent);
    for (const p of ['pa', 'pb', 'pc']) for (const a of (await get(`/p/${p}/api/state`)).state.agents) if (a.pid) pids.add(a.pid);
    for (const x of sa.state.rnd.sessions) if (x.pid) pids.add(x.pid);
    assert.equal(first.status, 'running', 'the job already running keeps going');
    assert.equal(first.runs, 1, 'never restarted for the change');
    // an agent may not change orch-wide settings (its key routes it to its project)
    const tok = JSON.parse(fs.readFileSync(path.join(home, 'projects', 'pa', 'state', 'state.json'), 'utf8')).agents.find((a) => a.id === c[0].agent).token;
    assert.match(joFails(['settings', 'set', 'maxDevs', '2'], { JO_TOKEN: tok, JO_URL: `${HOME}/p/pa`, JO_AGENT: c[0].agent }), /Only the owner changes orch-wide settings\./);
    assert.match(joFails(['settings', 'set', 'buildCacheGB', '30'], { JO_TOKEN: tok, JO_URL: `${HOME}/p/pa`, JO_AGENT: c[0].agent }), /Only the owner changes orch-wide settings\./);
    const asAgent = await fetch(`${HOME}/p/pa/api/cmd`, { method: 'POST', headers: { authorization: `Bearer ${tok}` }, body: JSON.stringify({ name: 'settings.set', args: { key: 'buildCacheGB', value: 30 } }) });
    assert.equal((await asAgent.json()).error, 'Only the owner changes orch-wide settings.');
    const asMain = await fetch(`${HOME}/api/cmd`, { method: 'POST', headers: { 'x-jo-actor': 'main' }, body: JSON.stringify({ name: 'settings.set', args: { key: 'maxDevs', value: 2 } }) });
    assert.equal((await asMain.json()).error, 'Only the owner changes orch-wide settings.');
    cfgFile = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'));
    assert.equal(cfgFile.maxDevs, 3);
    // the owner edits config.json by hand: the engine reads it again on its next tick
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...cfgFile, maxDevs: 5 }));
    await until('a hand edit is read again', async () => (await get('/p/pb/api/state')).config.maxDevs === 5);
    // a config.json that does not parse keeps the last good values (never the defaults)
    const good = fs.readFileSync(path.join(home, 'config.json'), 'utf8');
    fs.writeFileSync(path.join(home, 'config.json'), '{ "maxDevs": 6, }');
    await until('the broken file is noticed', () => /config\.json does not parse/.test(fs.readFileSync(path.join(home, 'engine.log'), 'utf8')));
    assert.equal((await get('/p/pb/api/state')).config.maxDevs, 5);
    assert.equal((await get('/api/state')).orch.settings.model, 'stand-in-2');
    fs.writeFileSync(path.join(home, 'config.json'), good);
    // the voice is the owner's too: the main orch is refused like an agent
    const mainVoice = await fetch(`${HOME}/p/pa/api/cmd`, { method: 'POST', headers: { 'x-jo-actor': 'main' }, body: JSON.stringify({ name: 'tts.set', args: { provider: 'kokoro' } }) });
    assert.equal((await mainVoice.json()).error, 'Only the owner changes orch-wide settings.');
    // IN1 / IN5 without the secure name: tailscaleCert unset
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ ...cfgFile, tailscaleCert: null }));
    await until('secure name gone', async () => (await get('/api/state')).orch.secure === null);
    assert.equal((await get('/p/pa/api/state')).orch.secure, null);
    const plain = jo(['url']).split('\n');
    assert.match(plain[0], new RegExp(`^${HOME}/ +demo:`), 'no secure name: as before');
    assert.equal(jo(['project', 'open', 'pa']).trim(), `${HOME}/p/pa/`);
  } finally {
    eng.kill('SIGTERM');
    for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    if (eng.exitCode == null && eng.signalCode == null) await new Promise((r) => eng.once('exit', r)); // gone before its folder is
  }
});

// 1.9.0 B2, B7: buildCacheGB, a whole number of GB from 1 to 500, default 10; its own refusal text, nothing stored.
test('buildCacheGB (1.9.0 B2): 1 to 500, default 10, the one refusal text, nothing stored', () => {
  const home = fs.mkdtempSync(path.join(tmp, 'bc-'));
  const cur = () => orchSettings(loadConfig({ home }));
  assert.equal(cur().buildCacheGB, 10);
  const RULE = 'buildCacheGB must be a whole number of GB from 1 to 500';
  for (const bad of ['0', '501', '2.5', 'ten', '', ' ', null, 0, 501, 2.5, -1, '010', '1e2', 'Infinity', true]) {
    assert.throws(() => saveSetting(home, 'buildCacheGB', bad, cur()), (e) => e.message === RULE && e.exact === true, String(bad));
  }
  assert.equal(fs.existsSync(path.join(home, 'config.json')), false, 'nothing stored');
  for (const [v, want] of [['1', 1], ['500', 500], [' 20 ', 20], [37, 37]]) assert.equal(saveSetting(home, 'buildCacheGB', v, cur()).value, want, String(v));
  assert.equal(cur().buildCacheGB, 37);
  assert.equal(FIELDS.buildCacheGB('20'), 20);
});

test('B6: jo settings set buildCacheGB against an engine without the key: exit 1, "Restart orch to set buildCacheGB.", nothing sent', async () => {
  const got = [];
  const old = Object.fromEntries(['model', 'rndModel', 'permissionMode', 'maxAgents', 'maxDevs', 'runTimeoutMin', 'defaultAnswerMin', 'remarkBatchMin', 'buildCache', 'rndClones', 'tts', 'tsvgPlayer', 'whisperBin', 'whisperModel', 'ffmpegBin', 'bell', 'bellEveryMin', 'commitAuthor', 'ownerTests'].map((k) => [k, null]));
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => { const body = JSON.parse(b || '{}'); got.push(body.name); res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ result: body.name === 'settings.show' ? old : { key: body.args?.key, value: body.args?.value } })); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    const run = () => new Promise((ok) => { const c = spawn(process.execPath, [path.join(HERE, '../bin/jo.mjs'), 'settings', 'set', 'buildCacheGB', '5'], { env: cleanEnv({ JO_HOME_URL: `http://127.0.0.1:${srv.address().port}` }) }); let err = ''; c.stderr.on('data', (d) => { err += d; }); c.on('exit', (code) => ok({ code, err })); });
    const r = await run();
    assert.deepEqual([r.code, r.err], [1, 'Restart orch to set buildCacheGB.\n']);
    assert.deepEqual(got, ['settings.show'], 'settings.set never sent');
  } finally { srv.close(); }
});
