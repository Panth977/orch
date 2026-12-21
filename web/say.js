// Read-aloud: the speaker button on every message.
//
// A message body carries data-say="<key>", its button data-saybtn="<key>". Pressing it wraps every word of
// the body in <span class="w">, cuts the words into parts (a sentence, a list item, at most ~28 words) and
// voices them one part at a time with the voice picked on the TTS page:
//   browser  speechSynthesis on this device; word boundaries come from the browser itself
//   voca     tiny-voca from the TSVG player, run in this tab (~32 MB once)
//   kokoro   Kokoro on the Mac that runs the engine: POST /api/tts per part
// The voiced parts are kept in memory (memo), so a message plays again, and seeks, without voicing it again.
// The word being said lights up; a tap on any word moves the voice there; the button pauses and plays.
// The page redraws often: after every redraw the words are wrapped again and the light put back.

export const VOCA_VOICES = [['M2', 'Male'], ['F2', 'Female']];
const LANGS = { a: 'American English', b: 'British English', e: 'Spanish', f: 'French', h: 'Hindi', i: 'Italian', j: 'Japanese', p: 'Portuguese', z: 'Chinese' };
export const kokoroLabel = (v) => { const [k, n] = String(v).split('_'); return `${(n ?? v).replace(/^./, (c) => c.toUpperCase())} · ${LANGS[k[0]] ?? k[0]} ${k[1] === 'f' ? 'female' : 'male'}`; };
export const kokoroLang = (v) => LANGS[String(v)[0]] ?? 'Other';
const MAX_WORDS = 28;
const KOKORO_GAP = 0.18; // bin/tts-kokoro.py puts this much silence after each part

export function createReader({ base, settings, toast, onState = () => {} }) {
  const memo = new Map(); // provider|voice|speed|text -> Promise<{ url, dur, gap }>
  let cur = null; // the message being read
  let gen = 0; // bumps on every start/seek/stop: late callbacks of an old run do nothing
  let raf = 0;
  const audio = typeof Audio !== 'undefined' ? new Audio() : null;
  if (audio) { audio.preload = 'auto'; audio.preservesPitch = true; }
  let vocaP = null;

  const bodyOf = (key) => document.querySelector(`[data-say="${CSS.escape(key)}"]`);

  // ── words and parts ──────────────────────────────────────────────────────
  function wrap(el) {
    if (el.querySelector('.w')) return [...el.querySelectorAll('.w')];
    const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement?.closest('pre,button,script,style,.nosay') || !n.nodeValue.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (tw.nextNode()) nodes.push(tw.currentNode);
    let i = 0;
    for (const n of nodes) {
      const frag = document.createDocumentFragment();
      for (const tok of n.nodeValue.split(/(\s+)/)) {
        if (!tok) continue;
        if (/^\s+$/.test(tok)) { frag.append(tok); continue; }
        const s = document.createElement('span');
        s.className = 'w';
        s.dataset.wi = i++;
        s.textContent = tok;
        frag.append(s);
      }
      n.replaceWith(frag);
    }
    return [...el.querySelectorAll('.w')];
  }
  const speakable = (w) => w.replace(/->|=>/g, ' to ').replace(/[`*_#|<>[\]{}]/g, '').replace(/&/g, ' and ');
  function partsOf(spans) {
    const parts = [];
    let a = 0, block = null;
    const blockOf = (s) => s.closest('p,li,h1,h2,h3,h4,h5,h6,blockquote,td,th,div');
    spans.forEach((s, i) => {
      const b = blockOf(s);
      if (i > a && b !== block) { parts.push([a, i]); a = i; }
      block = b;
      const t = s.textContent, n = i + 1 - a;
      if (/[.!?;:]["')\]]*$/.test(t) && !/^(e\.g|i\.e|vs|etc)\.$/i.test(t) || n >= MAX_WORDS || (n >= 16 && /,$/.test(t))) { parts.push([a, i + 1]); a = i + 1; }
    });
    if (a < spans.length) parts.push([a, spans.length]);
    return parts.map(([a, b]) => {
      const words = spans.slice(a, b).map((s) => speakable(s.textContent));
      const weights = words.map((w) => w.replace(/[^\p{L}\p{N}]/gu, '').length + 2);
      return { a, b, text: words.join(' ').replace(/\s+/g, ' ').trim(), weights };
    }).filter((p) => p.text.replace(/[^\p{L}\p{N}]/gu, ''));
  }

  // ── voicing one part ─────────────────────────────────────────────────────
  async function voca() {
    if (!vocaP) {
      vocaP = (async () => {
        if (!window.TSVGPlayer) await new Promise((ok, no) => { const s = document.createElement('script'); s.src = `${base}/vendor/tsvg-player.js`; s.onload = ok; s.onerror = () => no(new Error('The TSVG player is not on this Mac')); document.head.append(s); });
        window.TSVG_VOICE_BASE ??= `${base}/vendor/tsvg-voice/`; // the engine serves the 32 MB from this Mac
        const speak = await window.TSVGPlayer.voiceEngines.voca.load((done, total, text) => onState({ loading: text || (total ? `Downloading ${Math.round((done / total) * 100)}%` : 'Loading...') }));
        onState({ voca: 'ready' });
        return speak;
      })();
      vocaP.catch(() => { vocaP = null; });
    }
    return vocaP;
  }
  function voiced(cfg, text) {
    const key = `${cfg.provider}|${cfg.voice ?? ''}|${cfg.provider === 'kokoro' ? cfg.rate : 1}|${text}`;
    if (!memo.has(key)) {
      const p = (async () => {
        if (cfg.provider === 'kokoro') {
          const r = await fetch(`${base}/api/tts`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ parts: [text], voice: cfg.voice || 'af_heart', speed: cfg.rate }) });
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error ?? `Kokoro: HTTP ${r.status}`);
          const blob = await (await fetch(`${base}/${j.url}`)).blob();
          return { url: URL.createObjectURL(blob), dur: j.durs[0], gap: KOKORO_GAP };
        }
        const speak = await voca();
        const { samples, rate } = await speak(text, cfg.voice || 'M2');
        return { url: URL.createObjectURL(window.TSVGPlayer.wavBlob(samples, rate)), dur: samples.length / rate, gap: 0 };
      })();
      memo.set(key, p);
      p.catch(() => memo.delete(key));
    }
    return memo.get(key);
  }

  // ── light ────────────────────────────────────────────────────────────────
  function light() {
    if (!cur) return;
    const el = bodyOf(cur.key);
    if (!el) return;
    el.classList.add('saying');
    const spans = wrap(el);
    for (const s of el.querySelectorAll('.w.on')) if (+s.dataset.wi !== cur.i) s.classList.remove('on');
    const s = spans[cur.i];
    if (s && !s.classList.contains('on')) {
      s.classList.add('on');
      const r = s.getBoundingClientRect();
      const box = s.closest('.chatlog,.main') ?? document.scrollingElement;
      const br = box.getBoundingClientRect();
      if (cur.state === 'playing' && (r.top < br.top + 40 || r.bottom > br.bottom - 40)) s.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
  }
  function at(i) { if (cur && cur.i !== i) { cur.i = i; light(); } }
  function buttons() {
    for (const b of document.querySelectorAll('[data-saybtn]')) {
      const st = cur && b.dataset.saybtn === cur.key ? cur.state : 'idle';
      if (b.dataset.st !== st) {
        b.dataset.st = st;
        b.title = { idle: 'Read aloud', loading: 'Voicing...', playing: 'Pause', paused: 'Play' }[st];
        b.setAttribute('aria-label', b.title);
      }
    }
  }
  function set(state) { if (cur) { cur.state = state; buttons(); onState({ key: cur.key, state }); } }

  // ── play ─────────────────────────────────────────────────────────────────
  function partOf(i) { return Math.max(0, cur.parts.findIndex((p) => i >= p.a && i < p.b)); }
  function wordAt(p, frac) { // which word of part p is said at this fraction of it
    const tot = p.weights.reduce((x, y) => x + y, 0);
    let acc = 0;
    for (let k = 0; k < p.weights.length; k++) { acc += p.weights[k]; if (acc / tot > frac) return p.a + k; }
    return p.b - 1;
  }
  function fracOf(p, i) { const tot = p.weights.reduce((x, y) => x + y, 0); return p.weights.slice(0, i - p.a).reduce((x, y) => x + y, 0) / tot; }

  async function playAudio(k, i, g) {
    const p = cur.parts[k];
    if (!p) return finish(g);
    if (cur.state !== 'paused') set('loading');
    for (let n = 1; n <= 2; n++) if (cur.parts[k + n]) voiced(cur.cfg, cur.parts[k + n].text).catch(() => {}); // voice ahead
    let v;
    try { v = await voiced(cur.cfg, p.text); } catch (e) { if (g === gen) fail(e); return; }
    if (g !== gen) return;
    cur.k = k;
    cur.v = v;
    audio.src = v.url;
    audio.playbackRate = cur.cfg.provider === 'kokoro' ? 1 : cur.cfg.rate;
    await new Promise((ok) => { if (audio.readyState >= 1) ok(); else audio.addEventListener('loadedmetadata', ok, { once: true }); });
    if (g !== gen) return;
    audio.currentTime = fracOf(p, i) * (v.dur - v.gap);
    at(i);
    audio.onended = () => { if (g === gen) playAudio(k + 1, cur.parts[k + 1]?.a ?? 0, g); };
    if (cur.state === 'paused') return;
    try { await audio.play(); } catch (e) { if (g === gen) fail(e); return; }
    set('playing');
    cancelAnimationFrame(raf);
    const tick = () => {
      if (g !== gen || !cur) return;
      const spoken = Math.max(0.01, v.dur - v.gap);
      at(wordAt(p, Math.min(0.999, (audio.currentTime + 0.06) / spoken)));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
  }

  function playBrowser(k, i, g) {
    const p = cur.parts[k];
    if (!p) return finish(g);
    cur.k = k;
    const words = [...document.querySelectorAll(`[data-say="${CSS.escape(cur.key)}"] .w`)].slice(i, p.b).map((s) => speakable(s.textContent));
    const starts = [];
    let text = '';
    for (const w of words) { starts.push(text.length); text += `${w} `; }
    const u = new SpeechSynthesisUtterance(text.trim());
    const voice = speechSynthesis.getVoices().find((x) => x.voiceURI === cur.cfg.voice);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = cur.cfg.rate;
    u.onboundary = (e) => { if (g !== gen) return; let n = 0; while (n + 1 < starts.length && starts[n + 1] <= e.charIndex) n++; at(i + n); };
    u.onstart = () => { if (g === gen && cur.state !== 'paused') set('playing'); };
    u.onend = () => { if (g === gen && cur) playBrowser(k + 1, cur.parts[k + 1]?.a ?? 0, g); };
    u.onerror = (e) => { if (g === gen && !['interrupted', 'canceled'].includes(e.error)) fail(new Error(`The browser voice failed: ${e.error}`)); };
    at(i);
    speechSynthesis.speak(u);
    if (cur.state === 'paused') speechSynthesis.pause();
  }

  function from(i) { // start (or move) the voice at word i
    const g = ++gen;
    cancelAnimationFrame(raf);
    if (audio) { audio.onended = null; audio.pause(); }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    const k = partOf(i);
    if (cur.cfg.provider === 'browser') playBrowser(k, i, g); else playAudio(k, i, g);
  }
  function finish(g) {
    if (g !== gen || !cur) return;
    stop();
  }
  function fail(e) {
    const cfg = cur?.cfg;
    if (cfg && cfg.provider !== 'browser' && cur) { // still read it: the browser voice needs nothing
      toast(`${e.message || e}. Reading with the browser voice.`);
      cur.cfg = { provider: 'browser', voice: null, rate: cfg.rate };
      from(cur.i < 0 ? 0 : cur.i);
      return;
    }
    toast(e.message || String(e));
    stop();
  }

  function stop() {
    gen++;
    cancelAnimationFrame(raf);
    if (audio) { audio.onended = null; audio.pause(); }
    if (typeof speechSynthesis !== 'undefined') speechSynthesis.cancel();
    if (cur) {
      const el = bodyOf(cur.key);
      el?.classList.remove('saying');
      for (const s of el?.querySelectorAll('.w.on') ?? []) s.classList.remove('on');
      const key = cur.key;
      cur = null;
      buttons();
      onState({ key, state: 'idle' });
    }
  }

  function start(key) {
    stop();
    const el = bodyOf(key);
    if (!el) return;
    const spans = wrap(el);
    const parts = partsOf(spans);
    if (!parts.length) return toast('Nothing to read here.');
    cur = { key, parts, i: -1, k: 0, state: 'loading', cfg: { ...settings() } };
    if (cur.cfg.provider === 'browser' && typeof speechSynthesis === 'undefined') { cur.cfg.provider = 'voca'; }
    buttons();
    from(parts[0].a);
  }

  function toggle(key) {
    if (!cur || cur.key !== key) return start(key);
    if (cur.state === 'playing') {
      if (cur.cfg.provider === 'browser') speechSynthesis.pause(); else audio.pause();
      return set('paused');
    }
    if (cur.state === 'paused') {
      if (cur.cfg.provider === 'browser') {
        if (speechSynthesis.paused && speechSynthesis.speaking) { speechSynthesis.resume(); set('playing'); } else { set('loading'); from(Math.max(cur.i, 0)); }
      } else if (cur.v && audio.src) { audio.play().then(() => set('playing'), fail); } else { set('loading'); from(Math.max(cur.i, 0)); }
      return;
    }
    stop(); // loading: a second press cancels
  }

  // A tap on a word of the message being read moves the voice there (and plays).
  document.addEventListener('click', (e) => {
    const w = e.target.closest?.('.w');
    const btn = e.target.closest?.('[data-saybtn]');
    if (btn) { e.preventDefault(); e.stopPropagation(); return toggle(btn.dataset.saybtn); }
    if (e.target.closest?.('[data-saystop]')) { e.preventDefault(); e.stopPropagation(); return stop(); }
    if (!w || !cur) return;
    const el = w.closest('[data-say]');
    if (!el || el.dataset.say !== cur.key) return;
    e.preventDefault();
    e.stopPropagation();
    if (cur.state === 'paused') cur.state = 'loading';
    from(+w.dataset.wi);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && cur) stop(); });

  // The page redraws: wrap again, light again, buttons again.
  const mo = new MutationObserver(() => { if (cur) light(); buttons(); });
  mo.observe(document.body, { childList: true, subtree: true });

  return {
    start, toggle, stop,
    get current() { return cur ? { key: cur.key, state: cur.state, i: cur.i, provider: cur.cfg.provider } : null; },
    memoSize: () => memo.size,
    loadVoca: voca,
  };
}

// The speaker button for a message body with data-say="<key>".
export const sayBtn = (key) => `<button type="button" class="saybtn" data-saybtn="${key}" data-st="idle" title="Read aloud" aria-label="Read aloud"><svg class="i-spk" viewBox="0 0 16 16"><path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/><path d="M10.4 5.6a3.4 3.4 0 0 1 0 4.8M12.2 3.8a6 6 0 0 1 0 8.4" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg><svg class="i-pause" viewBox="0 0 16 16"><path d="M4.5 3h2.4v10H4.5zM9.1 3h2.4v10H9.1z" fill="currentColor"/></svg><svg class="i-play" viewBox="0 0 16 16"><path d="M5 3v10l8-5z" fill="currentColor"/></svg><i class="i-load"></i></button>`;
