// R&D messages to a Lead room on the page (release 1.2.0, R2 to R4): the owner's approval card in the R&D thread a
// message came from, and the head line of a delivered message in the target project's Lead room.
//
//   window.orchLeadMsg = { card(msg, ctx) -> html, delivered(item, ctx) -> html, bind(root, ctx) }   mounted by web/app.js
//
//   card       one state.leadMessages[] item: "RM3 to Beta's Lead room · Feature" ("this project's Lead room" for its
//              own project), the quoted text with its line breaks, the files as chips (ctx.chips), the time. Waiting:
//              Approve, Edit, Reject. Sent: a green chip "Sent to Beta · 18:06 · C51" linking to the room message
//              ("· edited by You" and "Show what R&D wrote" when the owner edited it). Rejected: a grey chip
//              "Rejected · 18:08" with the reason under it.
//   delivered  the head line of a chat item from: 'rnd': "R&D · Alpha / Check 1.1 numbers approved by You · ...".
//   bind       after every render; one listener per root, the newest ctx is used.
//
// ctx = { self, name(id), archived(id), online(), chips, hhmm, cmd(name, args), render? }. cmd resolves the result or
// rejects with { error, at }; args carry the decision's cid (args.cid, also passed as cmd's third argument), so a
// double click or a retry is one decision (the state.cids rule). A decision is never queued: offline the buttons
// are disabled ("Needs orch to be running"), since a decision should not leave late.
//
// What the owner is doing on a card (editing, the reason, a refusal, a decision on its way) lives in `ui` below, keyed
// by message id, never in the DOM: a redraw while typing draws the same field (put() keeps a textarea by its id and
// never rewrites what was typed), so the text, the caret and the focus stay. card() is a pure function of the message,
// ctx and that state: the same input gives the same html (steady render, D6).
(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  // B1: no browser autofill pop-up on any box (the same attributes as web/app.js NOFILL; test/no-autofill.test.mjs)
  const NOFILL = 'autocomplete="off" autocorrect="off" autocapitalize="off" data-1p-ignore data-lpignore="true" data-form-type="other"';
  const TEXT_MAX = 4000; // the same rule as jo lead-message (R1, R6)
  const REASON_MAX = 500;
  const OFF = 'Needs orch to be running';
  const ui = new Map(); // message id -> { mode: view | edit | reject, text, kind, reason, field, err, gone, busy, cid }
  const seen = new Map(); // message id -> the message as last drawn, for the click handlers
  const ctxOf = new WeakMap(); // root -> the ctx of its last bind
  const stateOf = (id) => {
    let s = ui.get(id);
    if (!s) ui.set(id, (s = { mode: 'view', text: '', kind: 'feature', reason: '', field: '', err: '', gone: false, busy: false, cid: null }));
    return s;
  };
  const IDLE = Object.freeze({ mode: 'view', text: '', kind: 'feature', reason: '', field: '', err: '', gone: false, busy: false, cid: null });

  const clockOf = (ctx) => ctx?.hhmm ?? ((t) => { const d = new Date(t); return Number.isNaN(+d) ? '' : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; });
  // E1: the name stored with the message (toName) until the page's own list says otherwise; the id only with neither.
  const nameOf = (ctx, id, stored = null) => { try { return ctx?.name?.(id, stored) || stored || id; } catch { return stored || id; } };
  const kindName = (k) => (k === 'bug' ? 'Bug' : 'Feature');
  const online = (ctx) => { try { return ctx?.online ? !!ctx.online() : true; } catch { return false; } };
  const archived = (ctx, id) => { try { return !!ctx?.archived?.(id); } catch { return false; } };
  /** The refusal of an edited text, as jo lead-message says it (R6); '' when it may go. */
  const textRule = (t) => {
    const n = String(t ?? '').trim().length;
    if (!n) return 'The message is empty.';
    if (n > TEXT_MAX) return `The message is ${n} characters; at most ${TEXT_MAX}.`;
    return '';
  };
  const reasonRule = (t) => {
    const n = String(t ?? '').trim().length;
    return n > REASON_MAX ? `The reason is ${n} characters; at most ${REASON_MAX}.` : '';
  };
  /** A refusal from the engine: its first HH:MM is the time `at` names, shown in the browser's time zone (I6). */
  const refusal = (e, ctx) => {
    const text = String(e?.error ?? e?.message ?? 'Failed');
    if (!e?.at || Number.isNaN(Date.parse(e.at))) return text;
    return text.replace(/\b\d{1,2}:\d{2}\b/, () => clockOf(ctx)(e.at));
  };
  const newCid = () => `lm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  const files = (msg, ctx) => {
    const list = Array.isArray(msg.files) ? msg.files.filter(Boolean) : [];
    if (!list.length) return '';
    if (typeof ctx?.chips === 'function') return `<div class="lm-files">${ctx.chips(list, `lm-${msg.id}`)}</div>`;
    return `<div class="lm-files lm-plain">${list.map((f) => `<span>${esc(typeof f === 'string' ? f : f.name)}</span>`).join('')}</div>`;
  };
  const quote = (text, cls = 'lm-text') => `<blockquote class="${cls}">${esc(text)}</blockquote>`;
  const btn = (act, label, id, { primary = false, off = false, pressed = null, value = null } = {}) =>
    `<button type="button" class="lm-btn${primary ? ' primary' : ''}" id="lm-${act}${value ? `-${value}` : ''}-${esc(id)}" data-lm-act="${act}" data-lm="${esc(id)}"${value ? ` data-v="${value}"` : ''}${pressed == null ? '' : ` aria-pressed="${pressed}"`}${off ? ' disabled' : ''}>${label}</button>`;

  function card(msg, ctx = {}) {
    if (!msg || typeof msg !== 'object' || !msg.id) return '';
    const id = String(msg.id);
    seen.set(id, msg);
    const hhmm = clockOf(ctx);
    const waiting = (msg.status ?? 'waiting') === 'waiting';
    if (!waiting) ui.delete(id); // decided: whatever the owner was doing on it is over
    const s = waiting ? ui.get(id) ?? IDLE : IDLE;
    const to = nameOf(ctx, msg.to, msg.toName);
    const where = msg.to === ctx.self ? "this project's Lead room" : `${esc(to)}'s Lead room`;
    const gone = waiting && (s.gone || archived(ctx, msg.to));
    const mode = gone && s.mode === 'edit' ? 'view' : s.mode;
    const up = online(ctx);
    const off = !up || s.busy;
    let chip;
    if (msg.status === 'sent') {
      const what = `Sent to ${esc(to)} · ${esc(hhmm(msg.decidedAt))}${msg.edited ? ' · edited by You' : msg.deliveredAs ? ` · ${esc(msg.deliveredAs)}` : ''}`;
      chip = msg.deliveredAs
        ? `<a class="lm-chip lm-sent" data-key="lm-st-sent" href="/p/${encodeURIComponent(msg.to)}/#/chat/${encodeURIComponent(msg.deliveredAs)}">${what}</a>`
        : `<span class="lm-chip lm-sent" data-key="lm-st-sent">${what}</span>`;
    } else if (msg.status === 'rejected') chip = `<span class="lm-chip lm-rej" data-key="lm-st-rej">Rejected · ${esc(hhmm(msg.decidedAt))}</span>`;
    else chip = `<span class="lm-chip lm-wait" data-key="lm-st-wait">Waiting for you</span>`;
    const head = `<div class="lm-head"><b class="lm-title">${esc(id)} to ${where} · ${kindName(msg.kind)}</b>${chip}</div>`;

    let body;
    if (waiting && mode === 'edit') {
      body = `<label class="lm-lab" for="lm-t-${esc(id)}">Message</label><textarea id="lm-t-${esc(id)}" class="lm-field" data-lm-in="text" data-lm="${esc(id)}" name="search-lm-text" ${NOFILL} rows="5"${s.field ? ` aria-invalid="true" aria-describedby="lm-fe-${esc(id)}"` : ''}>\n${esc(s.text)}</textarea>
<div class="lm-err" id="lm-fe-${esc(id)}" data-key="lm-fe" role="alert">${esc(s.field)}</div>
<div class="lm-kind" role="group" aria-label="Kind">${btn('kind', 'Feature', id, { pressed: s.kind !== 'bug', value: 'feature', off })}${btn('kind', 'Bug', id, { pressed: s.kind === 'bug', value: 'bug', off })}</div>`;
    } else {
      body = quote(msg.text);
      if (msg.status === 'sent' && msg.edited && msg.original != null) body += `<details class="lm-orig"><summary>Show what R&amp;D wrote</summary>${quote(msg.original, 'lm-text lm-was')}</details>`;
    }
    if (msg.status === 'rejected' && String(msg.reason ?? '').trim()) body += `<div class="lm-reason">${esc(msg.reason)}</div>`;
    const meta = `<div class="lm-meta">${esc(hhmm(msg.at))}</div>`;

    let acts = '';
    if (waiting) {
      let row;
      if (mode === 'edit') row = btn('send-edit', 'Approve edited', id, { primary: true, off }) + btn('cancel', 'Cancel', id, { off: s.busy });
      else if (mode === 'reject') {
        row = btn('send-reject', 'Reject', id, { primary: true, off }) + btn('cancel', 'Cancel', id, { off: s.busy });
        acts += `<label class="lm-lab" for="lm-r-${esc(id)}">Reason (optional)</label><textarea id="lm-r-${esc(id)}" class="lm-field lm-why" data-lm-in="reason" data-lm="${esc(id)}" name="search-lm-reason" ${NOFILL} rows="2" maxlength="${REASON_MAX}"${s.field ? ` aria-invalid="true" aria-describedby="lm-fe-${esc(id)}"` : ''}>\n${esc(s.reason)}</textarea>
<div class="lm-err" id="lm-fe-${esc(id)}" data-key="lm-fe" role="alert">${esc(s.field)}</div>`;
      } else row = (gone ? '' : btn('approve', 'Approve', id, { primary: true, off }) + btn('edit', 'Edit', id, { off })) + btn('reject', 'Reject', id, { off });
      if (gone) acts += `<div class="lm-err lm-gone">${esc(to)} is archived; the message cannot be delivered.</div>`;
      if (s.err) acts += `<div class="lm-err" role="alert">${esc(s.err)}</div>`;
      acts += `<div class="lm-acts">${row}</div>`;
      if (!up) acts += `<div class="lm-off">${OFF}</div>`;
    }
    const cls = msg.status === 'sent' ? 'sent' : msg.status === 'rejected' ? 'rejected' : 'waiting';
    return `<div class="lm-card" data-lm-card="${esc(id)}" data-s="${cls}"${s.busy ? ' aria-busy="true"' : ''}>${head}${body}${files(msg, ctx)}${meta}${acts}</div>`;
  }

  function delivered(item, ctx = {}) {
    if (!item || typeof item !== 'object') return '';
    const via = item.via && typeof item.via === 'object' ? item.via : {};
    const from = via.name || nameOf(ctx, via.project) || 'a project';
    const what = `R&amp;D · ${esc(from)}${via.title ? ` / ${esc(via.title)}` : ''}`;
    const when = clockOf(ctx)(item.at);
    return `<div class="lm-dl"><b>${what}</b> approved by You · ${kindName(item.kind)}${when ? ` · ${esc(when)}` : ''}${via.edited ? ' · edited by You' : ''}</div>`;
  }

  // The card's own redraw changes only what differs, like put() in web/app.js: an element with an id or a data-key
  // keeps its node (the state chip fades in once, when the state changes, never on a redraw), and a textarea keeps
  // what was typed. Replacing the whole card replayed the chip's fade on every click.
  const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-key') || n.id || null : null);
  const same = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName;
  function morph(a, b) {
    if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
    for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value && !(name === 'open' && a.nodeName === 'DETAILS')) a.setAttribute(name, value);
    for (const { name } of [...a.attributes]) if (!b.hasAttribute(name) && !(name === 'open' && a.nodeName === 'DETAILS')) a.removeAttribute(name);
    if (a.nodeName === 'TEXTAREA') return;
    const keyed = new Map();
    for (const n of a.childNodes) { const k = keyOf(n); if (k && !keyed.has(k)) keyed.set(k, n); }
    let at = a.firstChild;
    for (const n of [...b.childNodes]) {
      const k = keyOf(n);
      let m = null;
      if (k) { m = keyed.get(k) ?? null; if (m && !same(m, n)) m = null; if (m) keyed.delete(k); }
      else if (at && !keyOf(at) && same(at, n)) m = at;
      if (!m) { a.insertBefore(n, at); continue; }
      if (m === at) at = at.nextSibling;
      else a.insertBefore(m, at);
      morph(m, n);
    }
    while (at) { const nx = at.nextSibling; at.remove(); at = nx; }
  }

  // ── what the owner does on a card ────────────────────────────────────────
  // Every action redraws its own card at once (web/app.js schedule() holds a render while a field has focus) and
  // then asks the page to render (ctx.render) for everything else.
  function redraw(root, ctx, id, focus) {
    const el = root?.querySelector?.(`[data-lm-card="${typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : String(id).replace(/["\\]/g, '')}"]`);
    const msg = seen.get(id);
    if (el && msg && typeof document !== 'undefined') {
      const t = document.createElement('template');
      t.innerHTML = card(msg, ctx);
      const n = t.content.firstElementChild;
      if (n) morph(el, n);
    }
    try { ctx?.render?.(); } catch {}
    if (focus) {
      const f = root?.querySelector?.(`#${focus}`) ?? (typeof document !== 'undefined' ? document.getElementById(focus) : null);
      if (f) {
        f.focus?.({ preventScroll: true });
        if (f.tagName === 'TEXTAREA') { const n = f.value.length; f.setSelectionRange?.(n, n); }
      }
    }
  }
  /** Sends one decision. One cid per decision: a second click while it runs does nothing, a retry after a lost answer
   * sends the same cid, and the engine delivers once. */
  async function decide(root, ctx, id, name, args) {
    const s = stateOf(id);
    if (!online(ctx) || s.busy) return;
    s.cid ??= newCid();
    s.busy = true;
    s.err = '';
    redraw(root, ctx, id);
    let r;
    try { r = await ctx.cmd(name, { ...args, cid: s.cid }, { cid: s.cid }); }
    catch (e) {
      s.busy = false;
      if (e && (e.error || e.message)) {
        s.err = refusal(e, ctx);
        s.cid = null; // refused: the engine stored nothing under it
        if (/ is archived; /.test(s.err)) { s.gone = true; s.err = ''; s.mode = 'view'; }
      }
      redraw(root, ctx, id);
      return;
    }
    if (r == null) { s.busy = false; redraw(root, ctx, id); return; } // no answer: a retry is the same decision (same cid)
    // Done: the card keeps "busy" until the state says sent or rejected, so it changes once, waiting to decided.
    try { ctx?.render?.(); } catch {}
  }
  function act(root, ctx, id, what, value) {
    const msg = seen.get(id);
    if (!msg || (msg.status ?? 'waiting') !== 'waiting') return;
    const s = stateOf(id);
    if (what === 'approve') return decide(root, ctx, id, 'lead.approve', { id });
    if (what === 'edit') {
      if (!online(ctx)) return;
      Object.assign(s, { mode: 'edit', text: String(msg.text ?? ''), kind: msg.kind === 'bug' ? 'bug' : 'feature', field: '', err: '', cid: null });
      return redraw(root, ctx, id, `lm-t-${id}`);
    }
    if (what === 'reject') {
      if (!online(ctx)) return;
      Object.assign(s, { mode: 'reject', reason: '', field: '', err: '', cid: null });
      return redraw(root, ctx, id, `lm-r-${id}`);
    }
    if (what === 'cancel') {
      const back = s.mode === 'reject' ? `lm-reject-${id}` : `lm-edit-${id}`;
      Object.assign(s, { mode: 'view', field: '', err: '', cid: null });
      return redraw(root, ctx, id, back);
    }
    if (what === 'kind') {
      if (value !== 'feature' && value !== 'bug') return;
      if (s.kind !== value) s.cid = null; // another decision
      s.kind = value;
      return redraw(root, ctx, id, `lm-kind-${value}-${id}`);
    }
    if (what === 'send-edit') {
      s.field = textRule(s.text);
      if (s.field) return redraw(root, ctx, id, `lm-t-${id}`);
      return decide(root, ctx, id, 'lead.approve', { id, text: s.text.trim(), kind: s.kind });
    }
    if (what === 'send-reject') {
      s.field = reasonRule(s.reason);
      if (s.field) return redraw(root, ctx, id, `lm-r-${id}`);
      const reason = s.reason.trim();
      return decide(root, ctx, id, 'lead.reject', reason ? { id, reason } : { id });
    }
  }
  /** Typing: kept in ui (not in the DOM), so a redraw draws the same text. An old refusal under the field goes at once. */
  function typed(root, id, field, value) {
    const s = stateOf(id);
    if (field === 'text') { if (s.text !== value) s.cid = null; s.text = value; }
    else if (field === 'reason') { if (s.reason !== value) s.cid = null; s.reason = value; }
    else return;
    if (s.field) {
      s.field = '';
      const e = root?.querySelector?.(`#lm-fe-${id}`) ?? (typeof document !== 'undefined' ? document.getElementById(`lm-fe-${id}`) : null);
      if (e && e.textContent !== '') e.textContent = '';
    }
  }

  function bind(root, ctx) {
    if (!root) return;
    const had = ctxOf.has(root);
    ctxOf.set(root, ctx);
    if (had) return;
    root.addEventListener('click', (e) => {
      const b = e.target?.closest?.('[data-lm-act]');
      if (!b || b.disabled) return;
      e.preventDefault?.();
      act(root, ctxOf.get(root), b.getAttribute('data-lm'), b.getAttribute('data-lm-act'), b.getAttribute('data-v'));
    });
    root.addEventListener('input', (e) => {
      const f = e.target?.closest?.('[data-lm-in]');
      if (f) typed(root, f.getAttribute('data-lm'), f.getAttribute('data-lm-in'), f.value);
    });
  }

  window.orchLeadMsg = { card, delivered, bind, _: { act, typed, textRule, reasonRule, refusal, ui } };
})();
