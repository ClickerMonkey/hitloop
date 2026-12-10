// One question as a card: its text and content, the input for its type, a note, and the ways out (you decide, later,
// skip), the agent's "applied" note, and a thread to discuss it. Answers save as you go.
import { esc, debounce, ago } from '../util.js';
import { icon } from '../icons.js';
import { md, renderBlocks, block } from './blocks.js';
import { isDone, isStale, recommendationText, reworked, reworkPending, REWORK_TEXT, secretValueProblem, SECRET_MAX } from '../../../src/q/model.ts';


/** the ways to ask for a question to change, as buttons (options only where there are options) */
const REWORK_BUTTONS = [
  ['expand', 'plus', 'More detail', 'Explain more: context, what each choice means'],
  ['condense', 'minus', 'Less detail', 'Shorter and plainer'],
  ['split', 'layers', 'Split it', 'Into a few smaller questions'],
  ['options', 'list', 'More options', 'Choices it is missing'],
];

/**
 * A small form: pick how it should change, add a note if you like, send. kinds: which of REWORK_BUTTONS to offer.
 * onSend(kind, note) → Promise. Returns the element (hidden until opened).
 */
export function reworkForm(kinds, onSend, onCancel, initial = {}) {
  const box = document.createElement('div');
  box.className = 'q-rework';
  box.innerHTML = `<div class="rw-kinds" role="group" aria-label="How should it change?">${REWORK_BUTTONS.filter(([k]) => kinds.includes(k))
    .map(([k, ic, t, title]) => `<button type="button" class="seg-btn" data-rw="${k}" title="${esc(title)}" aria-pressed="false">${icon(ic, 14)}<span>${t}</span></button>`)
    .join('')}</div><textarea rows="2" placeholder="What should change? (optional)"></textarea><div class="rw-acts"><span class="saved"></span><button type="button" class="btn small" data-rw-cancel>Cancel</button><button type="button" class="btn primary small" data-rw-send disabled>Ask the agent</button></div>`;
  let kind = '';
  const send = box.querySelector('[data-rw-send]');
  const ta = box.querySelector('textarea');
  const pick = (k) => {
    kind = k;
    box.querySelectorAll('[data-rw]').forEach((b) => {
      b.classList.toggle('on', b.dataset.rw === kind);
      b.setAttribute('aria-pressed', String(b.dataset.rw === kind));
    });
    send.disabled = !kind;
  };
  if (initial.kind) pick(initial.kind);
  if (initial.note) ta.value = initial.note;
  ta.addEventListener('input', () => autosize(ta));
  box.onclick = (e) => {
    e.stopPropagation();
    const k = e.target.closest('[data-rw]');
    if (k) {
      pick(kind === k.dataset.rw ? '' : k.dataset.rw);
      if (kind) ta.focus();
    } else if (e.target.closest('[data-rw-cancel]')) onCancel?.();
    else if (e.target.closest('[data-rw-send]') && kind) {
      send.disabled = true;
      Promise.resolve(onSend(kind, ta.value.trim())).then(
        () => undefined,
        (err) => {
          send.disabled = false;
          const f = box.querySelector('.saved');
          f.textContent = err.message;
          f.classList.add('bad');
        },
      );
    }
  };
  return box;
}

const reworkKinds = (q) => ['expand', 'condense', 'split', ...(['single', 'multi', 'rank'].includes(q.type) ? ['options'] : [])];

/**
 * ctx: {
 *   answer(qid), thread(qid), save(qid, input) → Promise<answer>, clear(qid), message(qid, body), keep(qid),
 *   picked(qid) after a pick that can move on (cards), why(qid) → why a hidden question is hidden, readOnly,
 *   unseen(qid) → agent messages not seen yet, seen(qid),
 *   saveSecret(qid, value) → Promise<answer> (the hub writes it to the question's file), secretProblem(qid) → why its
 *   file is refused, or ''
 * }
 */
export function renderQuestion(q, ctx, opts = {}) {
  const card = document.createElement('article');
  card.className = 'q-card';
  card.id = 'q-' + q.id;
  card.dataset.q = q.id;
  draw(card, q, ctx, opts);
  return card;
}

function cardClass(q, a, hidden) {
  const st = !a ? '' : a.status === 'rework' ? (reworked(q, a) ? ' st-reworked' : ' st-rework') : ' st-' + a.status;
  return `q-card${st}${hidden ? ' q-hidden' : ''}${isDone(a, q) ? ' done' : ''}${reworkPending(q, a) ? ' reworking' : ''}${q.priority === 'blocking' ? ' blocking' : ''}${isStale(q, a) ? ' stale' : ''}`;
}

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** what you chose instead of (or as) an answer, named in the card's header */
function stateBadge(q, a) {
  if (!a) return '';
  const b = (cls, ic, text, title = '') => `<span class="q-state ${cls}"${title ? ` title="${esc(title)}"` : ''}>${icon(ic, 13)}<span>${text}</span></span>`;
  if (a.status === 'rework') {
    const what = esc(cap(REWORK_TEXT[a.rework] || 'a change'));
    return reworked(q, a) ? b('st-reworked', 'sparkles', `${what} · changed`, 'The agent changed it as you asked') : b('st-rework', 'layers', `${what} · with the agent`, a.note || '');
  }
  if (a.status === 'delegated') {
    const rec = recommendationText(q);
    return b('st-delegated', 'sparkles', `You decide${rec ? `: ${esc(rec.length > 40 ? rec.slice(0, 39) + '…' : rec)}` : ''}`, rec ? `The recommendation: ${rec}` : 'The agent chooses');
  }
  if (a.status === 'later') return b('st-later', 'clock', 'Later');
  if (a.status === 'skipped') return b('st-skipped', 'x', 'Skipped');
  // answered: say what (the picked options, briefly), yes and no in their colours
  const labels = (a.picked || []).map((id) => q.options.find((o) => o.id === id)?.label || id);
  if (a.other) labels.push(a.other);
  let text = labels.join(', ');
  if (!text && a.number !== undefined) text = String(a.number) + (q.unit ? ' ' + q.unit : '');
  if (!text) return b('st-answered', 'check', 'Answered');
  if (text.length > 44) text = text.slice(0, 43) + '…';
  const yn = q.type === 'yesno' && a.picked?.length === 1 ? (a.picked[0] === 'no' ? ' st-no' : a.picked[0] === 'yes' ? ' st-yes' : '') : '';
  return b('st-answered' + yn, yn === ' st-no' ? 'x' : 'check', esc(text), labels.join(', '));
}

function topHtml(q, a, hidden) {
  const badges = [
    q.priority === 'blocking' ? `<span class="badge danger">${icon('warning', 13)}Blocking</span>` : q.priority === 'high' ? '<span class="badge warn">High</span>' : q.priority === 'low' ? '<span class="badge">Low</span>' : '',
    stateBadge(q, a),
    isStale(q, a) ? '<span class="badge warn">Changed</span>' : '',
    hidden ? `<span class="badge">${icon('eye', 13)}Hidden</span>` : '',
  ].join('');
  return `<span class="q-num" title="Question ${q.index + 1}">${q.index + 1}</span>${q.header ? `<span class="q-header">${esc(q.header)}</span>` : ''}${badges}<a class="q-id" href="#" data-link="${esc(q.id)}" title="Copy a link to this question">${icon('link', 12)}${esc(q.id)}</a>`;
}

/** Just the badges and the card's state (while typing, so the input keeps its focus). */
export function refreshTop(card, q, ctx, opts = {}) {
  const a = ctx.answer(q.id);
  card.className = cardClass(q, a, !!opts.hidden);
  const top = card.querySelector('.q-top');
  if (top) top.innerHTML = topHtml(q, a, !!opts.hidden);
}

export function draw(card, q, ctx, opts = {}) {
  const raw = ctx.answer(q.id);
  // a rework the agent has done: the question is new, so it's open to be answered (the request shows as a banner)
  const done = reworked(q, raw);
  const pending = reworkPending(q, raw);
  const a = done ? undefined : raw;
  const thread = ctx.thread(q.id);
  const stale = isStale(q, a);
  const hidden = !!opts.hidden;
  card.className = cardClass(q, raw, hidden);
  card.innerHTML = `<div class="q-top">${topHtml(q, raw, hidden)}</div>`;
  if (done) card.insertAdjacentHTML('beforeend', `<div class="q-rw-note done">${icon('sparkles', 16)}<span>You asked for <b>${esc(REWORK_TEXT[raw.rework] || 'a change')}</b>${raw.note ? `: “${esc(raw.note)}”` : ''}. The agent changed it${raw.ack?.note ? `: ${esc(raw.ack.note)}` : ''}. Answer it, or ask again.</span></div>`);
  if (pending)
    card.insertAdjacentHTML(
      'beforeend',
      `<div class="q-rw-note">${icon('layers', 16)}<span>You asked for <b>${esc(REWORK_TEXT[raw.rework] || 'a change')}</b>${raw.note ? `: “${esc(raw.note)}”` : ''}. The agent changes the question and it comes back here.${raw.ack?.note ? ` <i>Agent: ${esc(raw.ack.note)}</i>` : ''}</span>${ctx.readOnly ? '' : '<button class="btn small" data-act="clear">Cancel</button>'}</div>`,
    );
  card.append(md(q.question, '', 'q-text'));
  if (hidden && ctx.why) card.insertAdjacentHTML('beforeend', `<p class="q-why-hidden">${icon('info', 14)}<span>${esc(ctx.why(q.id))}</span></p>`);
  if (q.why) {
    const why = document.createElement('div');
    why.className = 'q-why';
    why.innerHTML = `<span class="q-why-icon" aria-hidden="true">${icon('info', 15)}</span>`;
    why.append(md(q.why, ''));
    card.append(why);
  }
  if (q.content.length) {
    const c = document.createElement('div');
    c.className = 'q-content';
    renderBlocks(c, q.content);
    card.append(c);
  }
  if (stale) {
    card.insertAdjacentHTML(
      'beforeend',
      q.type === 'secret'
        ? `<div class="q-stale">${icon('warning', 16)}<span>Where this goes changed after you sent it. Send it again.</span></div>`
        : `<div class="q-stale">${icon('warning', 16)}<span>This question changed after you answered it. Check your answer${ctx.readOnly ? '' : ', then keep it or change it'}.</span>${ctx.readOnly ? '' : '<button class="btn small" data-act="keep">Keep my answer</button>'}</div>`,
    );
  }
  const input = document.createElement('div');
  input.className = 'q-input';
  card.append(input);
  const disabled = hidden || ctx.readOnly;
  inputFor(q, a, input, ctx, disabled);

  if (a?.ack && !pending) card.insertAdjacentHTML('beforeend', `<div class="q-ack">${icon('check', 15)}<span><b>Applied</b>${a.ack.note ? ': ' + esc(a.ack.note) : ''}</span></div>`);

  // the note
  const noteWrap = document.createElement('div');
  noteWrap.className = 'q-note';
  const hasNote = !!a?.note && !pending;
  noteWrap.hidden = !hasNote;
  if (q.allowNote) {
    noteWrap.innerHTML = `<textarea rows="2" placeholder="A note (anything the agent should know)" ${disabled ? 'disabled' : ''}>${esc(pending ? '' : a?.note || '')}</textarea>`;
    const ta = noteWrap.querySelector('textarea');
    autosize(ta);
    const saveNote = debounce(() => saveWith(q, ctx, card, { note: ta.value }, true), 700);
    ta.addEventListener('input', () => {
      autosize(ta);
      flag(card, 'Saving…');
      saveNote();
    });
    card.append(noteWrap);
  }

  // what's left: the ways out, the thread
  const unseen = ctx.unseen?.(q.id) || 0;
  const acts = document.createElement('footer');
  acts.className = 'q-acts';
  const off = disabled ? 'disabled' : '';
  const seg = (act, ic, text, title) => `<button class="seg-btn${a?.status === act ? ' on' : ''}" data-act="${act}" title="${esc(title)}" aria-pressed="${a?.status === act}" ${off}>${icon(ic, 14)}<span>${text}</span></button>`;
  const tool = (act, ic, text, title, extra = '') => `<button class="act-btn" data-act="${act}" title="${esc(title)}" ${act === 'thread' ? '' : off}>${icon(ic, 16)}<span>${text}</span>${extra}</button>`;
  const rec = recommendationText(q);
  acts.innerHTML = [
    `<div class="quick" role="group" aria-label="Instead of answering">${q.type === 'secret' ? '' : seg('delegated', 'sparkles', 'You decide', rec ? `Go with the recommendation: ${rec}` : 'Let the agent choose')}${seg('later', 'clock', 'Later', 'Come back to it')}${seg('skipped', 'x', 'Skip', "Doesn't matter, or you don't know")}${seg('rework', 'layers', 'Rework', 'Change the question first: more detail, less detail, split it, more options')}</div>`,
    '<span class="saved" aria-live="polite"></span>',
    `<span class="acts-more">${q.allowNote && !hasNote && !pending ? tool('note', 'pen', 'Note', 'Add a note for the agent') : ''}${tool('thread', 'chat', 'Discuss', 'Ask why, or explain', `${thread.length ? `<span class="n">${thread.length}</span>` : ''}${unseen ? '<span class="dot" title="New reply"></span>' : ''}`)}${a && !pending && !disabled && !(q.type === 'secret' && a.status === 'answered') ? tool('clear', 'undo', 'Clear', 'Clear the answer') : ''}</span>`,
  ].join('');
  card.append(acts);

  const rw = reworkForm(
    reworkKinds(q),
    (kind, note) => ctx.save(q.id, { status: 'rework', rework: kind, note }),
    () => draw(card, q, ctx, opts), // cancelled: the answer as it was
    pending ? { kind: raw.rework, note: raw.note || '' } : {},
  );
  rw.hidden = true;
  if (a && !pending) rw.querySelector('.rw-acts')?.insertAdjacentHTML('afterbegin', `<span class="rw-replaces">${icon('info', 13)}Replaces your ${a.status === 'answered' ? 'answer' : a.status === 'delegated' ? '“You decide”' : a.status === 'later' ? '“Later”' : '“Skip”'}</span>`);
  card.append(rw);

  const th = document.createElement('div');
  th.className = 'q-thread';
  th.hidden = !opts.threadOpen;
  drawThread(th, q, ctx);
  card.append(th);

  card.onclick = (e) => {
    const t = e.target.closest('[data-act]');
    if (!t || t.disabled) return;
    const act = t.dataset.act;
    if (act === 'note') {
      noteWrap.hidden = false;
      t.remove();
      noteWrap.querySelector('textarea')?.focus();
    } else if (act === 'rework') {
      // like the others, one choice instead of an answer: it opens the ways to change it (sent with Ask the agent)
      rw.hidden = !rw.hidden;
      t.classList.toggle('open', !rw.hidden);
      // one choice at a time: while you're asking for a rework, the answer is out of play (Cancel brings it back)
      card.classList.toggle('rw-open', !rw.hidden);
      if (!rw.hidden) unpick(card);
      else draw(card, q, ctx, opts); // closed again without sending: the answer is back
      if (!rw.hidden) rw.scrollIntoView({ block: 'nearest' });
    } else if (act === 'thread') {
      th.hidden = !th.hidden;
      if (!th.hidden) {
        ctx.seen?.(q.id);
        t.querySelector('.dot')?.remove();
        th.querySelector('textarea')?.focus();
      }
    } else if (act === 'clear') ctx.clear(q.id);
    else if (act === 'keep') {
      const cur = ctx.answer(q.id);
      if (cur) ctx.save(q.id, plainAnswer(cur));
    } else if (act === 'delegated' || act === 'later' || act === 'skipped') {
      rw.hidden = true;
      card.classList.remove('rw-open');
      const cur = ctx.answer(q.id);
      if (cur?.status === act) ctx.clear(q.id);
      else ctx.save(q.id, { status: act, note: cur?.note || '' }).then(() => act !== 'later' && ctx.picked?.(q.id));
    }
  };
}

/** Show nothing picked (the answer stays saved until a rework is sent; Cancel draws it again). */
function unpick(card) {
  for (const el of card.querySelectorAll('.q-input .on')) {
    el.classList.remove('on');
    if (el.hasAttribute('aria-checked')) el.setAttribute('aria-checked', 'false');
    const tick = el.querySelector('.tick');
    if (tick) tick.innerHTML = '';
  }
  for (const b of card.querySelectorAll('.quick .seg-btn.on:not([data-act="rework"])')) {
    b.classList.remove('on');
    b.setAttribute('aria-pressed', 'false');
  }
}

/** the answer as the page sends it */
function plainAnswer(a) {
  const { status, rework, picked, other, text, number, order, note } = a;
  return { status, rework, picked, other, text, number, order, note };
}

/** Save the current answer with these fields changed (keeping what's there). typing: don't redraw the card (it has the focus). */
function saveWith(q, ctx, card, patch, typing = false) {
  const had = ctx.answer(q.id);
  const cur = had?.status === 'rework' ? undefined : had;
  const base = cur ? plainAnswer(cur) : { status: 'answered' };
  // a note on its own (no answer yet) is fine for choices and text; elsewhere it waits for an answer
  if (!cur && 'note' in patch && !patch.note.trim()) return Promise.resolve();
  if (!cur && 'note' in patch && (q.type === 'number' || q.type === 'scale' || q.type === 'rank' || q.type === 'yesno')) {
    flag(card, 'Answer first; the note saves with it');
    return Promise.resolve();
  }
  const next = { ...base, ...patch };
  if ('picked' in patch || 'other' in patch || 'text' in patch || 'number' in patch || 'order' in patch) next.status = 'answered';
  return ctx.save(q.id, next, { quiet: typing }).then(
    () => flag(card, 'Saved'),
    (e) => flag(card, e.message, true),
  );
}

export function flag(card, text, bad = false) {
  const s = card?.querySelector('.saved');
  if (!s) return;
  if (text === 'Saved') s.innerHTML = icon('check', 13) + 'Saved';
  else s.textContent = text;
  s.classList.toggle('bad', bad);
  clearTimeout(s.__t);
  if (!bad && text === 'Saved') s.__t = setTimeout(() => (s.textContent = ''), 1600);
}

function autosize(ta) {
  if (!ta.isConnected) return;
  ta.style.height = 'auto';
  ta.style.height = Math.min(ta.scrollHeight + 2, 480) + 'px';
}

// ── inputs, by type ──

function inputFor(q, a, el, ctx, disabled) {
  const card = () => el.closest('.q-card');
  const answered = a?.status === 'answered' ? a : undefined;
  switch (q.type) {
    case 'single':
    case 'multi':
    case 'yesno': {
      const multi = q.type === 'multi';
      const picked = new Set(answered?.picked || []);
      const list = document.createElement('div');
      list.className = `opts${q.type === 'yesno' ? ' yesno' : ''}`;
      list.setAttribute('role', multi ? 'group' : 'radiogroup');
      for (const o of q.options) {
        const wrap = document.createElement('div');
        wrap.className = 'opt-wrap';
        const on = picked.has(o.id);
        const b = document.createElement('button');
        b.type = 'button';
        b.className = `opt${on ? ' on' : ''}${o.recommended ? ' rec' : ''}${multi ? ' multi' : ''}`;
        b.dataset.o = o.id;
        b.disabled = disabled;
        b.setAttribute('role', multi ? 'checkbox' : 'radio');
        b.setAttribute('aria-checked', String(on));
        const reveals = o.shows.length ? `<span class="opt-shows">${icon('plus', 12)}Opens ${o.shows.length === 1 ? 'a follow-up' : o.shows.length + ' follow-ups'}</span>` : '';
        b.innerHTML = `<span class="tick">${on ? icon('check', 14) : ''}</span><span class="opt-main"><span class="opt-label">${esc(o.label)}${o.recommended ? `<span class="rec-tag">${icon('star', 11)}Recommended</span>` : ''}</span>${reveals}</span>`;
        if (o.description) b.querySelector('.opt-main').append(md(o.description, '', 'opt-desc'));
        wrap.append(b);
        if (o.content.length) {
          const c = document.createElement('div');
          c.className = 'opt-content';
          for (const blk of o.content) c.append(block(blk));
          wrap.append(c);
        }
        list.append(wrap);
      }
      el.append(list);
      let other;
      if (q.allowOther) {
        other = document.createElement('label');
        other.className = `opt other${answered?.other ? ' on' : ''}`;
        other.innerHTML = `<span class="tick">${answered?.other ? icon('check', 14) : ''}</span><textarea class="other-in" rows="1" data-grow placeholder="Other…" ${disabled ? 'disabled' : ''} enterkeyhint="done">${esc(answered?.other || '')}</textarea>`;
        el.append(other);
        const inp = other.querySelector('textarea');
        requestAnimationFrame(() => autosize(inp));
        // Enter finishes (a long answer still wraps onto more lines as you type)
        inp.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), inp.blur()));
        const save = debounce(() => {
          const v = inp.value;
          const patch = multi ? { picked: [...(ctx.answer(q.id)?.status === 'answered' ? ctx.answer(q.id).picked || [] : [])], other: v } : { picked: [], other: v };
          if (!v.trim() && !(patch.picked || []).length) ctx.clear(q.id);
          else saveWith(q, ctx, card(), patch, true);
        }, 700);
        inp.addEventListener('input', () => {
          autosize(inp);
        other.classList.toggle('on', !!inp.value.trim());
          if (!multi) for (const x of list.querySelectorAll('.opt.on')) x.classList.remove('on');
          flag(card(), 'Saving…');
          save();
        });
      }
      list.addEventListener('click', (e) => {
        const b = e.target.closest('.opt[data-o]');
        if (!b || b.disabled) return;
        const id = b.dataset.o;
        const cur = ctx.answer(q.id);
        const now = new Set(cur?.status === 'answered' ? cur.picked || [] : []);
        if (multi) {
          if (now.has(id)) now.delete(id);
          else now.add(id);
          const otherText = cur?.status === 'answered' ? cur.other || '' : '';
          if (!now.size && !otherText.trim() && !cur?.note) return ctx.clear(q.id);
          saveWith(q, ctx, card(), { picked: [...now], other: otherText });
        } else {
          if (now.has(id) && now.size === 1) {
            // a second tap takes it back
            if (cur?.note) saveWith(q, ctx, card(), { picked: [], other: '' });
            else ctx.clear(q.id);
            return;
          }
          saveWith(q, ctx, card(), { picked: [id], other: '' }).then(() => ctx.picked?.(q.id));
        }
      });
      return;
    }
    case 'text': {
      // always a box that grows and wraps: a "single line" answer that runs long still shows in full
      const ta = document.createElement('textarea');
      ta.className = 'text-in' + (q.multiline ? '' : ' one-line');
      ta.dataset.grow = '';
      ta.placeholder = q.placeholder || (typeof q.recommended === 'string' && q.recommended ? `Suggested: ${q.recommended}` : 'Your answer');
      ta.value = answered?.text || '';
      ta.disabled = disabled;
      ta.rows = q.multiline ? 3 : 1;
      if (!q.multiline) {
        ta.enterKeyHint = 'done';
        ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), ta.blur()));
      }
      requestAnimationFrame(() => autosize(ta));
      el.append(ta);
      const save = debounce(() => (ta.value.trim() || ctx.answer(q.id)?.note ? saveWith(q, ctx, card(), { text: ta.value }, true) : ctx.clear(q.id)), 800);
      ta.addEventListener('input', () => {
        autosize(ta);
        flag(card(), 'Saving…');
        save();
      });
      if (typeof q.recommended === 'string' && q.recommended && !answered) {
        const use = document.createElement('button');
        use.className = 'btn small';
        use.type = 'button';
        use.disabled = disabled;
        use.textContent = 'Use the suggestion';
        use.onclick = () => saveWith(q, ctx, card(), { text: q.recommended });
        el.append(use);
      }
      return;
    }
    case 'number': {
      const row = document.createElement('div');
      row.className = 'num-row';
      const n = answered?.number;
      const hasRange = q.min !== undefined && q.max !== undefined;
      row.innerHTML = `${hasRange ? `<input type="range" min="${q.min}" max="${q.max}" step="${q.step ?? 'any'}" value="${n ?? q.recommended ?? q.min}" ${disabled ? 'disabled' : ''} />` : ''}<input type="number" inputmode="decimal" ${q.min !== undefined ? `min="${q.min}"` : ''} ${q.max !== undefined ? `max="${q.max}"` : ''} step="${q.step ?? 'any'}" value="${n ?? ''}" placeholder="${q.recommended !== undefined ? 'Suggested: ' + esc(q.recommended) : ''}" ${disabled ? 'disabled' : ''} />${q.unit ? `<span class="unit">${esc(q.unit)}</span>` : ''}`;
      el.append(row);
      const [range, box] = [row.querySelector('input[type=range]'), row.querySelector('input[type=number]')];
      const save = debounce(() => {
        const v = Number(box.value);
        if (box.value === '' || !Number.isFinite(v)) return;
        saveWith(q, ctx, card(), { number: v }, true);
      }, 600);
      range?.addEventListener('input', () => {
        box.value = range.value;
        flag(card(), 'Saving…');
        save();
      });
      box.addEventListener('input', () => {
        if (range && box.value !== '') range.value = box.value;
        flag(card(), 'Saving…');
        save();
      });
      if (q.minLabel || q.maxLabel) el.insertAdjacentHTML('beforeend', `<div class="scale-labels"><span>${esc(q.minLabel)}</span><span>${esc(q.maxLabel)}</span></div>`);
      return;
    }
    case 'scale': {
      const min = q.min ?? 1,
        max = q.max ?? 5,
        step = q.step || 1;
      const row = document.createElement('div');
      row.className = 'scale';
      const val = answered?.number;
      for (let v = min; v <= max + 1e-9; v += step) {
        const x = Math.round(v * 1000) / 1000;
        row.insertAdjacentHTML('beforeend', `<button type="button" class="scale-btn${val === x ? ' on' : ''}${q.recommended === x ? ' rec' : ''}" data-v="${x}" ${disabled ? 'disabled' : ''}>${x}</button>`);
      }
      el.append(row);
      el.insertAdjacentHTML('beforeend', `<div class="scale-labels"><span>${esc(q.minLabel)}</span>${q.recommended !== undefined ? `<span class="rec-note">Recommended: ${esc(q.recommended)}</span>` : ''}<span>${esc(q.maxLabel)}</span></div>`);
      row.addEventListener('click', (e) => {
        const b = e.target.closest('[data-v]');
        if (!b || b.disabled) return;
        const v = Number(b.dataset.v);
        if (answered?.number === v && ctx.answer(q.id)?.number === v) return ctx.clear(q.id);
        saveWith(q, ctx, card(), { number: v }).then(() => ctx.picked?.(q.id));
      });
      return;
    }
    case 'secret':
      return secretInput(q, answered, el, ctx, disabled);
    case 'rank': {
      const order = answered?.order?.length === q.options.length ? answered.order : Array.isArray(q.recommended) && q.recommended.length === q.options.length ? q.recommended : q.options.map((o) => o.id);
      const ol = document.createElement('ol');
      ol.className = `rank${answered ? ' on' : ''}`;
      const byId = new Map(q.options.map((o) => [o.id, o]));
      const paint = (ids) => {
        ol.innerHTML = ids
          .map((id, i) => {
            const o = byId.get(id);
            return `<li data-o="${esc(id)}"><span class="rank-n">${i + 1}</span><span class="rank-label">${esc(o?.label ?? id)}${o?.description ? `<small>${esc(o.description)}</small>` : ''}</span><span class="rank-btns"><button class="icon-btn" data-move="-1" aria-label="Move up" ${i === 0 || disabled ? 'disabled' : ''}>${icon('arrow-up', 16)}</button><button class="icon-btn" data-move="1" aria-label="Move down" ${i === ids.length - 1 || disabled ? 'disabled' : ''}>${icon('arrow-down', 16)}</button></span></li>`;
          })
          .join('');
      };
      let ids = [...order];
      paint(ids);
      el.append(ol);
      const save = debounce(() => saveWith(q, ctx, card(), { order: ids }, true), 500);
      ol.addEventListener('click', (e) => {
        const b = e.target.closest('[data-move]');
        if (!b || b.disabled) return;
        const id = b.closest('li').dataset.o;
        const i = ids.indexOf(id);
        const j = i + Number(b.dataset.move);
        if (j < 0 || j >= ids.length) return;
        [ids[i], ids[j]] = [ids[j], ids[i]];
        paint(ids);
        ol.classList.add('on');
        flag(card(), 'Saving…');
        save();
      });
      if (!answered && !disabled) {
        const ok = document.createElement('button');
        ok.className = 'btn small';
        ok.type = 'button';
        ok.textContent = 'This order is right';
        ok.onclick = () => saveWith(q, ctx, card(), { order: ids });
        el.append(ok);
      }
      return;
    }
  }
}

// ── a secret: a masked one-line box; the value goes to the hub, which writes it into the file, and nowhere else ──

function secretInput(q, answered, el, ctx, disabled) {
  const t = q.secret || { file: '?', name: '?' };
  const problem = ctx.secretProblem?.(q.id) || '';
  const wrap = document.createElement('div');
  wrap.className = 'secret';
  wrap.innerHTML = `<div class="secret-target">${icon('key', 15)}<span><code>${esc(t.name)}</code> in <code class="secret-file">${esc(t.file)}</code></span></div>`;
  el.append(wrap);
  const got = answered?.secret;
  const receipt = document.createElement('div');
  receipt.className = 'secret-receipt';
  if (got) {
    const when = new Date(answered.at);
    const date = when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: when.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
    receipt.innerHTML = `${icon('check', 15)}<span>Received ${esc(date)} · ${got.length} character${got.length === 1 ? '' : 's'}</span>${disabled || problem ? '' : '<button type="button" class="link-btn" data-replace>Replace</button>'}`;
    wrap.append(receipt);
  }
  if (problem) {
    wrap.insertAdjacentHTML('beforeend', `<p class="secret-bad">${icon('warning', 15)}<span>This can't be sent: ${esc(problem)}</span></p>`);
    return;
  }
  // no <form> and no name: browsers don't offer to save it as a password
  const box = document.createElement('div');
  box.className = 'secret-box';
  box.hidden = !!got;
  box.innerHTML = `<div class="secret-field"><input type="password" class="secret-in" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="send" data-1p-ignore data-lpignore="true" data-bwignore aria-label="${esc(t.name)}" placeholder="${got ? 'Paste the new value' : 'Paste it here'}" ${disabled ? 'disabled' : ''} /><button type="button" class="icon-btn secret-eye" aria-label="Show" aria-pressed="false" title="Show" ${disabled ? 'disabled' : ''}>${icon('eye', 18)}</button></div><button type="button" class="btn primary secret-send" ${disabled ? 'disabled' : ''}>${icon('lock', 15)}<span>Send</span></button>`;
  wrap.append(box);
  wrap.insertAdjacentHTML(
    'beforeend',
    `<p class="secret-note">${icon('lock', 14)}<span>It goes straight into that file on the computer running hitl. hitl never stores it or shows it to the agent; the agent only sees that it arrived and how long it is.</span></p>`,
  );
  const inp = box.querySelector('input');
  const eye = box.querySelector('.secret-eye');
  const send = box.querySelector('.secret-send');
  inp.maxLength = SECRET_MAX;
  eye.onclick = () => {
    const show = inp.type === 'password';
    inp.type = show ? 'text' : 'password';
    eye.innerHTML = icon(show ? 'eye-off' : 'eye', 18);
    eye.setAttribute('aria-pressed', String(show));
    eye.title = eye.ariaLabel = show ? 'Hide' : 'Show';
    inp.focus();
  };
  const go = async () => {
    // a pasted key often brings a space or a line break along: take them off the ends
    const value = inp.value.replace(/^\s+|\s+$/g, '');
    const bad = secretValueProblem(t, value);
    if (bad) return flag(el.closest('.q-card'), bad, true);
    send.disabled = inp.disabled = true;
    flag(el.closest('.q-card'), 'Sending…');
    try {
      await ctx.saveSecret(q.id, value);
      inp.value = '';
    } catch (e) {
      send.disabled = inp.disabled = false;
      flag(el.closest('.q-card'), e.message, true);
    }
  };
  send.onclick = go;
  inp.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), go()));
  receipt.querySelector('[data-replace]')?.addEventListener('click', (e) => {
    box.hidden = false;
    e.currentTarget.remove();
    inp.focus();
  });
}

// ── the thread ──

export function drawThread(th, q, ctx) {
  const msgs = ctx.thread(q.id);
  th.innerHTML = `<div class="msgs">${
    msgs.length
      ? msgs.map((m) => `<div class="msg ${m.from}"><div class="msg-who">${m.from === 'owner' ? 'You' : 'Agent'} · ${esc(ago(Date.parse(m.at)))}</div>${m.rework ? `<div class="rw-chip">${icon('layers', 13)} Asked for the whole set: <b>${esc(REWORK_TEXT[m.rework])}</b></div>` : ''}${m.quote ? `<blockquote class="quote-sel">${esc(m.quote)}</blockquote>` : ''}</div>`).join('')
      : '<p class="muted small">Ask why, push back, or explain. The agent reads it and can answer here.</p>'
  }</div>${ctx.readOnly ? '' : `<form class="msg-form"><textarea rows="2" placeholder="Write to the agent…"></textarea><button class="btn primary small" type="submit">Send</button></form>`}`;
  th.querySelectorAll('.msg').forEach((el, i) => el.append(md(msgs[i].body, '', 'msg-body')));
  const form = th.querySelector('form');
  if (!form) return;
  const ta = form.querySelector('textarea');
  ta.addEventListener('input', () => autosize(ta));
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  });
  form.onsubmit = (e) => {
    e.preventDefault();
    const body = ta.value.trim();
    if (!body) return;
    ta.disabled = true;
    ctx.message(q.id, body).then(
      () => {
        ta.value = '';
        ta.disabled = false;
      },
      (err) => {
        ta.disabled = false;
        flag(th.closest('.q-card'), err.message, true);
      },
    );
  };
}
