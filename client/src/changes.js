// The Changes pages: what's uncommitted (every changed file and, if asked, all their diffs), the commit history
// (pushed, only here, or not pulled yet), and one commit with all of its diffs.
import { ago, api, esc, extOf, pathHtml, purl, rawUrl } from './util.js';
import { IMG } from './file.js';

const isPic = (p) => IMG.has(extOf(p)) || extOf(p) === 'svg';
import { LABEL, commentsOn, fileHref, go, href, nav, state, where } from './state.js';
import { badge } from './folder.js';
import { placeDiffThreads, renderDiff } from './code.js';
import { composerHtml, fileThreadsHtml } from './review.js';
import { icon } from './icons.js';

const ORDER = ['conflict', 'modified', 'renamed', 'added', 'new', 'deleted'];

export function branchHtml() {
  const g = state.git;
  if (!g) return '';
  const sync = [g.ahead ? `↑${g.ahead}` : '', g.behind ? `↓${g.behind}` : ''].filter(Boolean).join(' ');
  return `<span class="branch" title="${esc(g.upstream ? `Tracking ${g.upstream}` : 'No upstream')}">${icon('git-branch', 14)}${esc(g.branch || 'detached')}${g.head ? ` <span class="faint">${esc(g.head)}</span>` : ''}${sync ? ` <span class="sync">${sync}</span>` : ''}</span>`;
}

/** the page's tabs: what's uncommitted, everything the branch changed against the base (when it isn't the base), and the history */
function tabsHtml(on) {
  const n = state.git?.changes.length || 0;
  const c = cmp?.project === state.project ? cmp.data : null;
  const branch = c && !c.same && c.base ? `<button class="btn${on === 'branch' ? ' on' : ''}" data-gt="branch">${icon('git-branch', 14)} vs ${esc(c.base)}${c.files.length ? ` <span class="count-pill">${c.files.length}</span>` : ''}</button>` : '';
  return `<div class="tabs gtabs"><button class="btn${on === 'changes' ? ' on' : ''}" data-gt="changes">Uncommitted${n ? ` <span class="count-pill">${n}</span>` : ''}</button>${branch}<button class="btn${on === 'history' ? ' on' : ''}" data-gt="history">${icon('clock', 14)} History</button></div>`;
}
function wireTabs(el) {
  el.querySelectorAll('[data-gt]').forEach((b) => (b.onclick = () => go({ folder: where().folder, m: b.dataset.gt })));
  // the branch tab shows once git says what this branch is measured against
  const tabs = el.querySelector('.gtabs');
  void compare().then(() => {
    if (!tabs?.isConnected) return;
    const on = tabs.querySelector('.on')?.dataset.gt || '';
    const fresh = document.createElement('div');
    fresh.innerHTML = tabsHtml(on);
    if (fresh.firstElementChild && fresh.firstElementChild.outerHTML !== tabs.outerHTML) {
      tabs.replaceWith(fresh.firstElementChild);
      el.querySelectorAll('[data-gt]').forEach((b) => (b.onclick = () => go({ folder: where().folder, m: b.dataset.gt })));
    }
  });
}

// ── against the base branch ──
/** the open project's branch against its base (main), kept until git's state changes */
let cmp = null;
function compare(force = false) {
  const sig = state.project + '|' + (state.git?.head || '') + '|' + (state.git?.changes.map((c) => c.path + c.state + (c.add ?? '') + (c.del ?? '')).join(',') || '');
  if (!state.git) return Promise.resolve(null);
  if (!force && cmp && cmp.sig === sig) return cmp.p;
  const project = state.project;
  const p = api('api/git/compare').then(
    (data) => {
      if (cmp?.sig === sig) cmp.data = data;
      return data;
    },
    () => null,
  );
  cmp = { sig, project, p, data: cmp?.project === project ? cmp.data : null };
  return p;
}

export async function renderBranch(el) {
  if (!state.git) return noRepo(el);
  const head = `<header class="head"><h2 class="page-title">${icon('diff')} Changes</h2>${branchHtml()}</header>`;
  if (!cmp?.data || cmp.project !== state.project) el.innerHTML = `${head}${tabsHtml('branch')}<div class="skeleton" style="width:60%"></div>`;
  const c = await compare();
  if (where().m !== 'branch' || !el.isConnected) return;
  if (!c) return void (el.innerHTML = `${head}${tabsHtml('branch')}<p class="note">Couldn't compare this branch.</p>`);
  if (c.same || !c.base) {
    el.innerHTML = `${head}${tabsHtml('branch')}<p class="empty">${c.base ? `This is <code>${esc(c.base)}</code> itself: nothing to compare it with. The Uncommitted tab shows what's changed here.` : 'There is no main branch to compare this one with.'}</p>`;
    wireTabs(el);
    return;
  }
  const w = where();
  const all = w.show ? w.show === 'all' : c.files.length <= MAX_DIFFS;
  const add = c.files.reduce((n, f) => n + (f.add || 0), 0),
    del = c.files.reduce((n, f) => n + (f.del || 0), 0);
  const summary = `<p class="meta hist-sum"><b>${esc(c.branch || 'This worktree')}</b> has ${c.ahead} commit${c.ahead === 1 ? '' : 's'} not on <code>${esc(c.base)}</code>${c.behind ? `, and ${c.behind} commit${c.behind === 1 ? '' : 's'} on <code>${esc(c.base)}</code> ${c.behind === 1 ? "isn't" : "aren't"} here yet` : ''}. Every file below differs from where it branched off (<code>${esc(c.mergeBase.slice(0, 7))}</code>), committed or not.</p>`;
  const commitsHtml = c.commits.length
    ? `<details class="inbox-done"${c.commits.length <= 8 ? ' open' : ''}><summary>${icon('clock', 15)} ${c.commits.length}${c.commits.length === 100 ? '+' : ''} commit${c.commits.length === 1 ? '' : 's'} on this branch</summary><div class="commits">${c.commits.map((x) => `<a class="commit" href="${esc(hrefFor(x.full))}"><code>${esc(x.hash)}</code><span class="subj">${esc(x.subject)}</span><span class="faint">${esc(x.author)} · ${ago(x.time)}</span></a>`).join('')}</div></details>`
    : '';
  el.innerHTML = `${head}${tabsHtml('branch')}${summary}${commitsHtml}
  ${
    c.files.length
      ? `<div class="head"><span class="meta"><span class="plus">+${add}</span> <span class="minus">−${del}</span> in ${c.files.length} files</span><span class="grow"></span><button class="btn${all ? '' : ' on'}" data-cv="files">Files</button><button class="btn${all ? ' on' : ''}" data-cv="all">All diffs</button></div>
  ${all ? '' : `<div class="rows">${c.files.slice(0, MAX_ROWS).map((f) => fileRow(f, '#', false)).join('')}</div>`}
  ${all ? '<div id="all-diffs"></div>' : ''}`
      : '<p class="empty">No file differs from where this branch started.</p>'
  }`;
  wireTabs(el);
  el.querySelectorAll('[data-cv]').forEach((b) => (b.onclick = () => nav({ show: b.dataset.cv })));
  el.querySelectorAll('.rows .row').forEach((r, i) => {
    r.onclick = (e) => {
      e.preventDefault();
      pageTo('now', i);
      const path = c.files[i].path;
      nav({ show: 'all' });
      requestAnimationFrame(() => el.querySelector(`#all-diffs .diff-file[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'start' }));
    };
  });
  if (!all || !c.files.length) return;
  pagedDiffs(el.querySelector('#all-diffs'), c.files, {
    url: (f) => `api/git/compare-diff?base=${encodeURIComponent(c.mergeBase)}&p=${encodeURIComponent(f.path)}${f.from ? '&from=' + encodeURIComponent(f.from) : ''}`,
    link: (f) => fileHref(f.path, { tab: 'diff' }),
    comments: !state.info.readOnly,
    key: 'now',
    picture: (f) =>
      isPic(f.path) && {
        before: f.state === 'added' || f.state === 'new' ? '' : purl(`api/git/raw?p=${encodeURIComponent(f.from || f.path)}&rev=${c.mergeBase}`),
        after: f.state === 'deleted' ? '' : rawUrl(f.path),
      },
  });
}

const noRepo = (el) => (el.innerHTML = '<p class="empty">This folder isn’t in a git repository, so there are no changes to show.</p>');

// ── uncommitted ──
export async function renderChanges(el) {
  const g = state.git;
  if (!g) return noRepo(el);
  const w = where();
  const all = w.q === 'all';
  const counts = {};
  for (const c of g.changes) counts[c.state] = (counts[c.state] || 0) + 1;
  const list = [...g.changes].sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state) || a.path.localeCompare(b.path));
  const add = g.changes.reduce((n, c) => n + (c.add || 0), 0),
    del = g.changes.reduce((n, c) => n + (c.del || 0), 0);
  const legend = ORDER.filter((s) => counts[s])
    .map((s) => `<span class="legend">${badge(s)} ${counts[s]} ${LABEL[s].toLowerCase()}</span>`)
    .join('');
  el.innerHTML = `<header class="head"><h2 class="page-title">${icon('diff')} Changes</h2>${branchHtml()}</header>
  ${tabsHtml('changes')}
  ${
    list.length
      ? `<div class="head"><span class="meta"><span class="plus">+${add}</span> <span class="minus">−${del}</span> in ${list.length} files</span>${legend}<span class="grow"></span>
    <button class="btn${all ? '' : ' on'}" data-cv="">Files</button><button class="btn${all ? ' on' : ''}" data-cv="all">All diffs</button></div>
  <div class="rows">${list.map((c) => fileRow(c, fileHref(c.path, { tab: 'diff' }), c.staged)).join('')}</div>
  ${all ? '<div id="all-diffs"></div>' : ''}`
      : '<p class="empty">Nothing has changed since the last commit. ✨</p>'
  }`;
  wireTabs(el);
  el.querySelectorAll('[data-cv]').forEach((b) => (b.onclick = () => nav({ q: b.dataset.cv })));
  if (!list.length) return;
  if (!all) {
    // fetch the diffs now, so All diffs opens drawn (no "Loading…" flash)
    for (const c of list.slice(0, PAGE)) {
      const u = 'api/git/diff?p=' + encodeURIComponent(c.path);
      if (!isPic(c.path))
        api(u)
          .then((d) => diffCache.set(u, d))
          .catch(() => {});
    }
    return;
  }
  pagedDiffs(el.querySelector('#all-diffs'), list, {
    url: (c) => 'api/git/diff?p=' + encodeURIComponent(c.path),
    link: (c) => fileHref(c.path, { tab: 'diff' }),
    comments: !state.info.readOnly,
    key: 'now',
    picture: (c) =>
      isPic(c.path) && {
        before: c.state === 'new' || c.state === 'added' ? '' : purl(`api/git/raw?p=${encodeURIComponent(c.from || c.path)}`),
        after: c.state === 'deleted' ? '' : rawUrl(c.path),
      },
  });
}

function fileRow(c, href, staged) {
  return `<a class="row s-${c.state}" href="${href}"><span class="ico">${icon(c.state === 'deleted' ? 'trash' : 'file', 18)}</span><span class="nm">${pathHtml(c.path)}${c.from ? ` <span class="faint">← ${pathHtml(c.from)}</span>` : ''}</span><span class="marks">${staged ? '<span class="pill" title="Staged">staged</span>' : ''}${badge(c.state)}</span><span class="sz">${c.add !== undefined ? `<span class="plus">+${c.add}</span> <span class="minus">−${c.del || 0}</span>` : ''}</span><span class="tm">${LABEL[c.state]}</span></a>`;
}

/** files' diffs shown a page at a time: drawing hundreds at once bogs the page down */
const PAGE = 50;
/** each list's page (by its key: 'now' or a commit), and whether it shows them all */
const pages = new Map();

function pagedDiffs(host, files, opts) {
  const n = files.length;
  const st = pages.get(opts.key) || { page: 0, all: false };
  pages.set(opts.key, st);
  st.page = Math.min(st.page, Math.max(0, Math.ceil(n / PAGE) - 1));
  const draw = (scroll) => {
    const from = st.all ? 0 : st.page * PAGE,
      to = st.all ? n : Math.min(n, from + PAGE);
    const bar =
      n <= PAGE
        ? ''
        : `<div class="pager">${
            st.all
              ? `<span class="meta">All ${n.toLocaleString()} files</span>`
              : `<button class="btn small" data-pg="-1"${st.page ? '' : ' disabled'}>${icon('chevron-left', 14)}<span class="hide-sm"> Previous</span></button><span class="meta">Files ${from + 1}–${to} of ${n.toLocaleString()}</span><button class="btn small" data-pg="1"${to < n ? '' : ' disabled'}><span class="hide-sm">Next </span>${icon('chevron-right', 14)}</button>`
          }<span class="grow"></span><button class="btn small${st.all ? ' on' : ''}" data-pg="all" aria-pressed="${st.all}" title="${st.all ? 'Show 50 files at a time' : 'Show every file’s diff on one page (slow with hundreds)'}">View all</button></div>`;
    host.innerHTML = `${bar}<div class="pdiffs"></div>${bar}`;
    diffList(host.querySelector('.pdiffs'), files.slice(from, to), opts);
    host.querySelectorAll('[data-pg]').forEach(
      (b) =>
        (b.onclick = () => {
          if (b.dataset.pg === 'all') st.all = !st.all;
          else st.page += Number(b.dataset.pg);
          draw(true);
        }),
    );
    if (scroll) host.scrollIntoView({ block: 'start' });
  };
  draw(false);
}

/** show one file of a paged list: turn to its page */
function pageTo(key, i) {
  const st = pages.get(key) || { page: 0, all: false };
  if (!st.all) st.page = Math.floor(i / PAGE);
  pages.set(key, st);
}

/**
 * A run of files' diffs, each collapsible, with Collapse all. Diffs already fetched draw at once from memory (no
 * "Loading…" flash when the page redraws); a fresh copy replaces one only when it differs.
 */
function diffList(host, files, { url, link, comments, key, picture }) {
  const foldKey = (c) => key + ':' + c.path;
  host.innerHTML = `<div class="diffs-bar"><span class="faint">${comments ? 'Tap a line number to comment on that line.' : ''}</span><span class="grow"></span><button class="btn small" data-fold="all"></button></div>`;
  for (const c of files) {
    const sec = document.createElement('section');
    const shut = folded.has(foldKey(c));
    sec.className = 'diff-file' + (shut ? ' folded' : '');
    sec.dataset.path = c.path;
    sec.dataset.fk = foldKey(c);
    sec.innerHTML = `<h3 class="group-title"><button class="mini fold" data-fold="one" aria-expanded="${!shut}" title="Collapse or expand" aria-label="Collapse or expand ${esc(c.path)}">${icon('chevron-down', 16)}</button><a href="${link(c)}">${pathHtml(c.path)}</a>${badge(c.state)}${
      c.add !== undefined ? `<span class="sz faint"><span class="plus">+${c.add}</span> <span class="minus">−${c.del || 0}</span></span>` : ''
    }<span class="ncom"></span><span class="grow"></span>${
      comments ? `<button class="mini" data-fcom title="Comment on the whole file" aria-label="Comment on ${esc(c.path)}">${icon('chat', 14)}<span class="hide-sm"> Comment</span></button>` : ''
    }</h3><div class="fold-body"><div class="fthreads"></div><div class="dbody"></div></div>`;
    host.append(sec);
    if (comments) paintFileThreads(sec);
    const body = sec.querySelector('.dbody');
    const pic = picture?.(c);
    if (pic) {
      // a picture: before and after, side by side
      body.innerHTML = `<div class="compare">${pic.before ? `<figure><figcaption>Before</figcaption><div class="stage"><img src="${pic.before}" alt="Before" loading="lazy"></div></figure>` : ''}${pic.after ? `<figure><figcaption>${pic.before ? 'After' : 'Added'}</figcaption><div class="stage"><img src="${pic.after}" alt="After" loading="lazy"></div></figure>` : '<figure><figcaption>Deleted</figcaption></figure>'}</div>`;
      continue;
    }
    const u = url(c);
    const had = diffCache.get(u);
    const draw = (d) => renderDiff(body, d, c.path, { comments, caption: c.path });
    if (had !== undefined) draw(had);
    else body.innerHTML = '<p class="note">Loading…</p>';
    // a commit's diffs never change: no need to ask again
    if (had !== undefined && key !== 'now') continue;
    api(u)
      .then((d) => {
        diffCache.set(u, d);
        if (d !== had && body.isConnected) draw(d);
      })
      .catch((err) => {
        if (had === undefined) body.innerHTML = `<p class="note">${esc(err.message)}</p>`;
      });
  }
  const allBtn = host.querySelector('[data-fold="all"]');
  const paintAll = () => {
    const any = files.some((c) => !folded.has(foldKey(c)));
    allBtn.innerHTML = `${icon(any ? 'chevron-right' : 'chevron-down', 14)} ${any ? 'Collapse all' : 'Expand all'}`;
    allBtn.dataset.to = any ? 'collapse' : 'expand';
  };
  paintAll();
  host.onclick = (e) => {
    const b = e.target.closest('[data-fold], [data-fcom]');
    if (!b) return;
    if (b.dataset.fold === 'all') {
      const shut = b.dataset.to === 'collapse';
      for (const sec of host.querySelectorAll('.diff-file')) setFold(sec, shut);
    } else if (b.dataset.fold === 'one') {
      const sec = b.closest('.diff-file');
      setFold(sec, !sec.classList.contains('folded'));
    } else {
      const sec = b.closest('.diff-file');
      setFold(sec, false);
      const box = sec.querySelector('.fthreads');
      if (!box.querySelector('.composer')) box.insertAdjacentHTML('beforeend', composerHtml(sec.dataset.path, 0, 0));
      box.querySelector('.composer textarea').focus();
    }
    paintAll();
  };
}

/** diff text by URL, so a redraw shows the diffs at once */
const diffCache = new Map();

/** which files' diffs are collapsed (kept for the tab's life) */
const folded = new Set(JSON.parse(sessionGet('folded') || '[]'));
function sessionGet(k) {
  try {
    return sessionStorage.getItem('hitl:' + k);
  } catch {
    return null;
  }
}
function setFold(sec, shut) {
  sec.classList.toggle('folded', shut);
  sec.querySelector('[data-fold="one"]').setAttribute('aria-expanded', String(!shut));
  if (shut) folded.add(sec.dataset.fk);
  else folded.delete(sec.dataset.fk);
  try {
    sessionStorage.setItem('hitl:folded', JSON.stringify([...folded]));
  } catch {}
}

export function paintFileThreads(sec) {
  const path = sec.dataset.path;
  const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
  const box = sec.querySelector('.fthreads');
  const draft = box.querySelector('.composer');
  box.innerHTML = fileThreadsHtml(path, folder);
  if (draft) box.append(draft);
  const n = commentsOn(path).filter((c) => c.status === 'open').length;
  sec.querySelector('.ncom').innerHTML = n ? `<span class="pill warn" title="Open comments">${icon('chat', 12)} ${n}</span>` : '';
}

/** comments changed: redraw every file's threads on the All diffs page in place */
export function refreshChangesThreads(el) {
  for (const sec of el.querySelectorAll('#all-diffs .diff-file')) {
    if (!sec.querySelector('.fthreads')) continue;
    paintFileThreads(sec);
    placeDiffThreads(sec.querySelector('.diff'));
  }
}

// ── history ──
const STATE = {
  local: ['arrow-up', 'Not pushed', 'Only in this copy: not pushed yet'],
  pushed: ['check', 'Pushed', 'On a remote'],
  incoming: ['arrow-down', 'Not pulled', 'On the upstream, not pulled here yet'],
  unknown: ['', '', ''],
};

function commitRow(c) {
  const [ic, label, title] = STATE[c.state];
  return `<a class="commit s-${c.state}" href="${esc(hrefFor(c.hash))}"><code>${esc(c.hash)}</code><span class="subj">${esc(c.subject)}</span><span class="faint">${esc(c.author)} · ${ago(c.time)}</span>${
    label ? `<span class="push ${c.state}" title="${title}">${icon(ic, 12)}<span class="hide-sm"> ${label}</span></span>` : ''
  }</a>`;
}
const hrefFor = (hash) => href({ folder: where().folder, m: 'history', q: hash });

/** the history drawn so far (kept so going back from a commit lands where you were), and its search */
let hist = null;
const pageScroll = () => (matchMedia('(max-width: 759px)').matches ? document.scrollingElement : document.getElementById('main'));

export async function renderHistory(el) {
  if (!state.git) return noRepo(el);
  const q = where().q;
  if (q) return renderCommit(el, q);
  const find = hist?.find || '';
  el.innerHTML = `<header class="head"><h2 class="page-title">${icon('diff')} Changes</h2>${branchHtml()}</header>${tabsHtml('history')}
  <div class="hist-find"><input class="filter" id="hist-q" type="search" placeholder="Find a commit: words from its message, or a hash" value="${esc(find)}" aria-label="Find a commit"></div>
  <div id="hist"><div class="skeleton" style="width:60%"></div></div>`;
  wireTabs(el);
  const input = el.querySelector('#hist-q');
  let timer = 0;
  input.oninput = () => {
    clearTimeout(timer);
    timer = setTimeout(() => load(el, input.value.trim()), 300);
  };
  if (hist && hist.head === state.git.head && hist.find === find) {
    drawHistory(el);
    const y = hist.scroll || 0;
    requestAnimationFrame(() => (pageScroll().scrollTop = y));
  } else await load(el, find);
}

async function load(el, find) {
  const box = el.querySelector('#hist');
  try {
    const got = await api('api/git/history' + (find ? '?q=' + encodeURIComponent(find) : ''));
    if (!box.isConnected) return;
    hist = { head: state.git.head, find, ...got };
  } catch (err) {
    box.innerHTML = `<p class="note">${esc(err.message)}</p>`;
    return;
  }
  drawHistory(el);
}

function drawHistory(el) {
  const h = hist;
  const box = el.querySelector('#hist');
  if (!box) return;
  const summary = h.find
    ? `${h.commits.length}${h.more ? '+' : ''} ${h.commits.length === 1 && !h.more ? 'commit matches' : 'commits match'}.`
    : !h.remotes
      ? 'No remote: nothing here has been pushed anywhere.'
      : [
          h.upstream ? `Tracking <code>${esc(h.upstream)}</code>.` : 'No upstream branch.',
          h.localTotal && h.localTotal !== '0' ? `${h.localTotal} not pushed.` : 'Everything is pushed.',
          h.incomingTotal ? `${h.incomingTotal} not pulled yet${h.incomingTotal > h.incoming.length ? ` (the newest ${h.incoming.length} below)` : ''}.` : '',
        ]
          .filter(Boolean)
          .join(' ');
  box.innerHTML = `<p class="meta hist-sum">${summary}</p>
  ${!h.find && h.incoming.length ? `<h3 class="group-title">${icon('arrow-down', 14)} Not pulled yet</h3><div class="commits">${h.incoming.map(commitRow).join('')}</div><h3 class="group-title">This branch</h3>` : ''}
  ${h.commits.length ? `<div class="commits" id="hist-list">${h.commits.map(commitRow).join('')}</div>` : `<p class="empty">${h.find ? 'No commit matches that.' : 'No commits yet.'}</p>`}
  <div id="hist-more-box">${h.more ? '<button class="btn" id="hist-more">Show more</button>' : ''}</div>`;
  // remember where the list was scrolled, for coming back from a commit
  box.onclick = (e) => {
    if (e.target.closest('a.commit')) hist.scroll = pageScroll().scrollTop;
  };
  const more = box.querySelector('#hist-more');
  if (!more) return;
  // the next page loads by itself as the end of the list comes into view (the button works too)
  const next = async () => {
    if (more.disabled || hist !== h) return;
    more.disabled = true;
    more.textContent = 'Loading…';
    const got = await api(`api/git/history?skip=${h.commits.length}${h.find ? '&q=' + encodeURIComponent(h.find) : ''}`).catch(() => null);
    if (hist !== h || !more.isConnected) return;
    more.disabled = false;
    more.textContent = 'Show more';
    if (!got) return;
    // a hash search's own hit can come again in the next page: skip what's already shown
    const seen = new Set(h.commits.map((c) => c.full));
    const fresh = got.commits.filter((c) => !seen.has(c.full));
    h.commits.push(...fresh);
    h.more = got.more;
    box.querySelector('#hist-list')?.insertAdjacentHTML('beforeend', fresh.map(commitRow).join(''));
    if (!h.more) {
      io.disconnect();
      more.remove();
    } else if (more.getBoundingClientRect().top < innerHeight + 600) next(); // still in view: keep going
  };
  more.onclick = next;
  const io = new IntersectionObserver((es) => es.some((x) => x.isIntersecting) && next(), { rootMargin: '600px' });
  io.observe(more);
}

// ── one commit ──
const MAX_DIFFS = 120;
const MAX_ROWS = 1000;
const commits = new Map();

async function renderCommit(el, hash) {
  el.innerHTML = `<header class="head"><h2 class="page-title">${icon('diff')} Changes</h2>${branchHtml()}</header>${tabsHtml('history')}<div id="commit"><div class="skeleton" style="width:60%"></div></div>`;
  wireTabs(el);
  let info = commits.get(hash);
  if (!info) {
    try {
      info = await api('api/git/commit-info?h=' + encodeURIComponent(hash));
      commits.set(hash, info);
    } catch (err) {
      el.querySelector('#commit').innerHTML = `<p class="note">${esc(err.message)}</p>`;
      return;
    }
  }
  if (where().q !== hash) return;
  const c = info.commit;
  const known = hist && [...hist.commits, ...hist.incoming].find((x) => x.full === c.full);
  const [ic, label, title] = known ? STATE[known.state] : STATE.unknown;
  // a huge commit opens on its file list (its diffs are a page at a time either way)
  const all = where().show ? where().show === 'all' : info.files.length <= MAX_DIFFS;
  const add = info.files.reduce((n, f) => n + (f.add || 0), 0),
    del = info.files.reduce((n, f) => n + (f.del || 0), 0);
  el.querySelector('#commit').innerHTML = `<div class="commit-card">
    <div class="commit-top"><a class="btn small" href="${esc(hrefFor(''))}">${icon('chevron-left', 14)} History</a><code class="hash" title="${esc(c.full)}">${esc(c.hash)}</code>${label ? `<span class="push ${known.state}" title="${title}">${icon(ic, 12)} ${label}</span>` : ''}</div>
    <h3 class="commit-subj">${esc(c.subject)}</h3>
    ${c.body ? `<pre class="commit-body">${esc(c.body)}</pre>` : ''}
    <p class="meta">${esc(c.author)} · ${new Date(c.time).toLocaleString()} (${ago(c.time)})${c.parents.length > 1 ? ` · merge of ${c.parents.map((p) => `<code>${esc(p.slice(0, 7))}</code>`).join(' + ')}, shown against the first` : ''}</p>
  </div>
  ${
    info.files.length
      ? `<div class="head"><span class="meta"><span class="plus">+${add}</span> <span class="minus">−${del}</span> in ${info.files.length} files</span><span class="grow"></span><button class="btn${all ? '' : ' on'}" data-cv="files">Files</button><button class="btn${all ? ' on' : ''}" data-cv="all">All diffs</button></div>
  ${all ? '' : `<div class="rows">${info.files.slice(0, MAX_ROWS).map((f) => fileRow(f, esc(hrefFor(hash)), false)).join('')}</div>${info.files.length > MAX_ROWS ? `<p class="note">Showing the first ${MAX_ROWS.toLocaleString()} of ${info.files.length.toLocaleString()} files.</p>` : ''}`}
  ${all ? '<div id="all-diffs"></div>' : ''}`
      : '<p class="empty">This commit changed nothing in this folder.</p>'
  }`;
  el.querySelectorAll('[data-cv]').forEach((b) => (b.onclick = () => nav({ show: b.dataset.cv })));
  // a file row opens All diffs at that file
  el.querySelectorAll('.rows .row').forEach((r, i) => {
    r.onclick = (e) => {
      e.preventDefault();
      pageTo(c.full, i);
      const path = info.files[i].path;
      nav({ show: 'all' });
      requestAnimationFrame(() => el.querySelector(`#all-diffs .diff-file[data-path="${CSS.escape(path)}"]`)?.scrollIntoView({ block: 'start' }));
    };
  });
  if (!all || !info.files.length) return;
  pagedDiffs(el.querySelector('#all-diffs'), info.files, {
    url: (f) => `api/git/commit-diff?h=${encodeURIComponent(c.full)}&p=${encodeURIComponent(f.path)}${f.from ? '&from=' + encodeURIComponent(f.from) : ''}`,
    link: (f) => fileHref(f.path, { tab: 'history' }),
    comments: false,
    key: c.full,
    picture: (f) =>
      isPic(f.path) && {
        before: f.state === 'added' || !c.parents[0] ? '' : purl(`api/git/raw?p=${encodeURIComponent(f.from || f.path)}&rev=${c.parents[0]}`),
        after: f.state === 'deleted' ? '' : purl(`api/git/raw?p=${encodeURIComponent(f.path)}&rev=${c.full}`),
      },
  });
}
