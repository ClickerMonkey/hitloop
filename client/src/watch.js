// Watch: the project's uncommitted changes as a live stream, newest first (by when each file last changed on disk), so
// you can watch an agent work. Each file's diff is against the last commit; comment on lines like on Changes. New and
// deleted files come folded (their diff is every line); a file that changes again moves to the top and flashes. A
// commit made while you watch shows as a marker in the stream.
import { ago, api, esc, extOf, pathHtml, purl, rawUrl } from './util.js';
import { IMG } from './file.js';
import { LABEL, fileHref, href, state, where } from './state.js';
import { badge } from './folder.js';
import { renderDiff } from './code.js';
import { composerHtml } from './review.js';
import { branchHtml, paintFileThreads } from './changes.js';
import { icon } from './icons.js';

const isPic = (p) => IMG.has(extOf(p)) || extOf(p) === 'svg';
const SHOWN = 60;

/** the stream on screen: its project, each file's last known state, commit markers, and whether it shows them all */
let w = null;
let clock = 0;

const foldStore = () => {
  try {
    return JSON.parse(sessionStorage.getItem('hitl:watch-fold') || '{}');
  } catch {
    return {};
  }
};
/** your own open / closed choice per file wins over the default (new and deleted files start folded) */
function isShut(c) {
  const mine = foldStore()[state.project + ':' + c.path];
  if (mine !== undefined) return mine;
  return c.state === 'new' || c.state === 'added' || c.state === 'deleted';
}
function remember(path, shut) {
  const all = foldStore();
  all[state.project + ':' + path] = shut;
  try {
    sessionStorage.setItem('hitl:watch-fold', JSON.stringify(all));
  } catch {}
}

export async function renderWatch(el) {
  if (!state.git) {
    el.innerHTML = '<p class="empty">This folder isn’t in a git repository, so there is nothing to compare changes with.</p>';
    return;
  }
  const fresh = !w || w.project !== state.project;
  if (fresh) w = { project: state.project, items: new Map(), head: '', markers: [], all: false, loaded: false };
  el.innerHTML = `<header class="head"><h2 class="page-title">${icon('eye')} Watch</h2>${branchHtml()}<span class="watch-live" title="Changes appear as they're saved"><i></i>Live</span></header>
  <p class="meta watch-lede">Every uncommitted change, the most recent first. Files move to the top as they're saved; each diff is against the last commit. Tap a line number to comment.</p>
  <div class="watch-stream" id="all-diffs"></div><div id="watch-more"></div>`;
  // drawn again from what's known (going back and forth keeps the stream), then brought up to date
  for (const it of w.items.values()) it.sec = null;
  w.root = el;
  clearInterval(clock);
  clock = setInterval(tick, 15_000);
  await update(true);
}

export function leaveWatch() {
  clearInterval(clock);
  clock = 0;
  if (w) w.root = null;
}

/** something changed on disk or in git: bring the stream up to date (the files view calls this while it's open) */
export async function watchChanged() {
  if (w?.root?.isConnected && where().m === 'watch') await update(false);
}

let busy = null;
let again = false;
async function update(first) {
  if (busy) {
    again = true;
    return busy;
  }
  busy = (async () => {
    do {
      again = false;
      await load(first);
      first = false;
    } while (again);
  })();
  try {
    await busy;
  } finally {
    busy = null;
  }
}

async function load(first) {
  const key = state.project;
  let r;
  try {
    r = await api('api/git/watch');
  } catch (e) {
    const s = w.root?.querySelector('.watch-stream');
    if (s) s.innerHTML = `<p class="note">${esc(e.message)}</p>`;
    return;
  }
  if (!w || w.project !== key || !w.root?.isConnected) return;
  // a commit since we last looked: mark it in the stream (its files leave the uncommitted list)
  if (w.loaded && r.head && w.head && r.head !== w.head) {
    const info = await api('api/git/commit-info?h=' + encodeURIComponent(r.head)).catch(() => null);
    if (info) w.markers.unshift({ at: Date.now(), hash: info.commit.hash, full: info.commit.full, subject: info.commit.subject, files: info.files.length });
  }
  w.head = r.head;
  // the branch and commit beside the title follow along
  const br = w.root.querySelector('.head .branch');
  if (br) br.outerHTML = branchHtml();
  const seen = new Set();
  for (const c of r.changes) {
    seen.add(c.path);
    const had = w.items.get(c.path);
    if (!had) w.items.set(c.path, { c, sec: null, changed: w.loaded, dirty: true });
    else {
      const moved = had.c.mtime !== c.mtime || had.c.state !== c.state || had.c.add !== c.add || had.c.del !== c.del;
      had.dirty ||= moved;
      had.changed = moved && w.loaded;
      had.c = c;
    }
  }
  for (const [p, it] of w.items)
    if (!seen.has(p)) {
      it.sec?.remove();
      w.items.delete(p);
    }
  w.loaded = true;
  draw(first);
}

/** the stream, newest first: commit markers between the files by time */
function draw() {
  const host = w.root?.querySelector('.watch-stream');
  if (!host) return;
  // don't move things under a note being written: the next change catches up
  if (host.contains(document.activeElement) && document.activeElement.matches('textarea, input')) return;
  const items = [...w.items.values()].sort((a, b) => b.c.mtime - a.c.mtime);
  const shown = w.all ? items : items.slice(0, SHOWN);
  if (!items.length && !w.markers.length) {
    host.innerHTML = `<div class="empty watch-empty"><div class="empty-art">${icon('eye', 30)}</div><h2>Nothing uncommitted</h2><p>Leave this open: files show up here the moment they're saved.</p></div>`;
    w.root.querySelector('#watch-more').innerHTML = '';
    return;
  }
  host.querySelector('.watch-empty')?.remove();
  const order = [];
  const marks = [...w.markers];
  for (const it of shown) {
    while (marks.length && marks[0].at >= it.c.mtime) order.push(markerEl(marks.shift()));
    order.push(section(it));
  }
  order.push(...marks.map(markerEl));
  // put each in place, moving only what's out of order (a moved section keeps its diff and threads)
  let prev = null;
  for (const node of order) {
    const want = prev ? prev.nextSibling : host.firstChild;
    if (want !== node) host.insertBefore(node, want);
    prev = node;
  }
  while (prev && prev.nextSibling) prev.nextSibling.remove();
  const more = w.root.querySelector('#watch-more');
  more.innerHTML = items.length > SHOWN ? `<button class="btn" data-watch-all>${w.all ? `Show the newest ${SHOWN}` : `Show all ${items.length.toLocaleString()} files`}</button>` : '';
  const b = more.querySelector('[data-watch-all]');
  if (b)
    b.onclick = () => {
      w.all = !w.all;
      draw();
    };
}

function markerEl(m) {
  m.el ??= Object.assign(document.createElement('div'), { className: 'wf-commit' });
  m.el.innerHTML = `${icon('check', 15)}<span>Committed <a href="${esc(href({ folder: where().folder, m: 'history', q: m.full }))}"><code>${esc(m.hash)}</code></a> ${esc(m.subject)} <span class="faint">· ${m.files} file${m.files === 1 ? '' : 's'} · <time data-t="${m.at}">${esc(ago(m.at))}</time></span></span>`;
  return m.el;
}

/** one file: made once, its header kept current, its diff fetched when it's open and has changed */
function section(it) {
  const c = it.c;
  let sec = it.sec;
  if (!sec) {
    sec = document.createElement('section');
    sec.dataset.path = c.path;
    sec.dataset.fk = 'watch:' + c.path;
    sec.innerHTML = `<h3 class="group-title"></h3><div class="fold-body"><div class="fthreads"></div><div class="dbody"></div></div>`;
    it.sec = sec;
    it.dirty = true;
    wire(sec, it);
  }
  const shut = isShut(c);
  sec.className = `diff-file wf s-${c.state}${shut ? ' folded' : ''}`;
  sec.querySelector('.group-title').innerHTML = `<button class="mini fold" data-fold aria-expanded="${!shut}" title="Collapse or expand" aria-label="Collapse or expand ${esc(c.path)}">${icon('chevron-down', 16)}</button><a href="${fileHref(c.path, { tab: 'diff' })}">${pathHtml(c.path)}</a>${c.from ? `<span class="faint">← ${pathHtml(c.from)}</span>` : ''}${badge(c.state)}<span class="wf-state">${esc(LABEL[c.state] || c.state)}</span>${
    c.add !== undefined ? `<span class="sz faint"><span class="plus">+${c.add}</span> <span class="minus">−${c.del || 0}</span></span>` : ''
  }<span class="ncom"></span><span class="grow"></span><time class="wf-time" data-t="${c.mtime}" title="${esc(new Date(c.mtime).toLocaleString())}">${esc(ago(c.mtime))}</time>${
    state.info.readOnly ? '' : `<button class="mini" data-fcom title="Comment on the whole file" aria-label="Comment on ${esc(c.path)}">${icon('chat', 14)}<span class="hide-sm"> Comment</span></button>`
  }`;
  if (!state.info.readOnly) paintFileThreads(sec);
  if (it.changed) {
    it.changed = false;
    sec.classList.remove('fresh');
    void sec.offsetWidth; // start the flash again
    sec.classList.add('fresh');
  }
  // a note started in this diff stays put: the diff catches up once it's saved or cancelled
  const drafting = [...sec.querySelectorAll('.composer textarea')].some((t) => t.value.trim());
  if (!shut && it.dirty && !drafting) fill(sec, it);
  return sec;
}

async function fill(sec, it) {
  it.dirty = false;
  const c = it.c;
  const body = sec.querySelector('.dbody');
  if (isPic(c.path)) {
    const before = c.state === 'new' || c.state === 'added' ? '' : purl(`api/git/raw?p=${encodeURIComponent(c.from || c.path)}`);
    const after = c.state === 'deleted' ? '' : rawUrl(c.path) + (rawUrl(c.path).includes('?') ? '&' : '?') + 't=' + c.mtime;
    body.innerHTML = `<div class="compare">${before ? `<figure><figcaption>Before</figcaption><div class="stage"><img src="${before}" alt="Before" loading="lazy"></div></figure>` : ''}${after ? `<figure><figcaption>${before ? 'Now' : 'Added'}</figcaption><div class="stage"><img src="${after}" alt="Now" loading="lazy"></div></figure>` : '<figure><figcaption>Deleted</figcaption></figure>'}</div>`;
    return;
  }
  if (!body.firstChild) body.innerHTML = '<p class="note">Loading…</p>';
  try {
    const d = await api('api/git/diff?p=' + encodeURIComponent(c.path));
    if (sec.isConnected || it.sec === sec) renderDiff(body, d, c.path, { comments: !state.info.readOnly, caption: c.path });
  } catch (e) {
    body.innerHTML = `<p class="note">${esc(e.message)}</p>`;
  }
}

function wire(sec, it) {
  sec.addEventListener('click', (e) => {
    const b = e.target.closest('[data-fold], [data-fcom]');
    if (!b || !sec.contains(b) || b.closest('.dbody')) return;
    if (b.hasAttribute('data-fold')) {
      const shut = !sec.classList.contains('folded');
      remember(it.c.path, shut);
      sec.classList.toggle('folded', shut);
      b.setAttribute('aria-expanded', String(!shut));
      if (!shut && (it.dirty || !sec.querySelector('.dbody').firstChild)) fill(sec, it);
    } else {
      if (sec.classList.contains('folded')) {
        remember(it.c.path, false);
        sec.classList.remove('folded');
        if (!sec.querySelector('.dbody').firstChild) fill(sec, it);
      }
      const box = sec.querySelector('.fthreads');
      if (!box.querySelector('.composer')) box.insertAdjacentHTML('beforeend', composerHtml(it.c.path, 0, 0));
      box.querySelector('.composer textarea').focus();
    }
  });
}

/** "2 min ago" keeps up */
function tick() {
  if (!w?.root?.isConnected) return;
  for (const t of w.root.querySelectorAll('time[data-t]')) t.textContent = ago(Number(t.dataset.t));
}
