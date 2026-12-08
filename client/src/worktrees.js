// Git worktrees: a project's other checkouts (wherever they are on disk), each served as a project of its own. The
// inbox groups them under their project; a project's home lists them all with what's changed in each.
import { api, ago, esc } from './util.js';
import { state } from './state.js';
import { icon } from './icons.js';

const href = (key) => `#/p/${encodeURIComponent(key)}`;

/** a project's other worktrees among the projects the hub serves */
export const worktreesOf = (projects, key) => projects.filter((p) => p.key !== key && p.worktree?.parent === key);

/** a project that sits in the inbox's grid itself (not one of another project's worktrees) */
export const isTop = (p, projects) => !p.worktree || p.worktree.parent === p.key || !projects.some((x) => x.key === p.worktree.parent);

const CHIPS = 6;

/** the branch chips under a project's card in the inbox: the ones waiting on you first, then a few more */
export function worktreeChips(children, waitingIn, parentKey) {
  if (!children.length) return '';
  const sorted = [...children].sort((a, b) => waitingIn(b) - waitingIn(a) || (a.worktree.branch || a.worktree.folder).localeCompare(b.worktree.branch || b.worktree.folder));
  const shown = sorted.filter((c, i) => i < CHIPS || waitingIn(c) > 0);
  const more = sorted.length - shown.length;
  return `<div class="wt-chips">${shown
    .map((c) => {
      const w = c.worktree;
      const n = waitingIn(c);
      return `<a class="wt-chip" href="${href(c.key)}" title="${esc(w.path)}">${icon('git-branch', 13)}<span>${esc(w.branch || w.folder)}</span>${n ? `<span class="count">${n}</span>` : ''}</a>`;
    })
    .join('')}${more ? `<a class="wt-chip more" href="${href(parentKey)}">+${more} more</a>` : ''}</div>`;
}

/** under a project's title: its branch, and whose worktree it is */
export function worktreeLine(p) {
  const w = p.worktree;
  if (!w) return '';
  const branch = `<span class="branch">${icon('git-branch', 14)}${esc(w.branch || 'detached')}</span>`;
  if (w.main || w.parent === p.key) return `<p class="wt-line">${branch}<span class="faint">the main checkout</span></p>`;
  return `<p class="wt-line">${branch}<span class="faint">a worktree of <a href="${href(w.parent)}">${esc(w.parentName)}</a> · <span class="wt-path">${esc(w.path)}</span></span></p>`;
}

/** rows already drawn, per project, so a redraw shows them at once */
const drawn = new Map();

/** the Worktrees section of a project's home (filled in once git has answered) */
export function worktreesSection(p) {
  if (!p.worktree) return '';
  return `<section class="inbox-sec"><h2 class="sec-h">${icon('git-branch', 16)} Worktrees</h2><div class="wt-list" id="wt-list" data-key="${esc(p.key)}">${drawn.get(p.key) || '<div class="skeleton" style="height:72px"></div>'}</div></section>`;
}

export async function fillWorktrees(el) {
  const box = el.querySelector('#wt-list');
  if (!box) return;
  const key = box.dataset.key;
  let r;
  try {
    r = await api('api/worktrees');
  } catch (e) {
    if (box.isConnected) box.innerHTML = `<p class="note">${esc(e.message)}</p>`;
    return;
  }
  if (!box.isConnected || state.project !== key) return;
  const html = r.worktrees.length ? r.worktrees.map((w) => row(w, r.base)).join('') : '<p class="empty">No other worktrees.</p>';
  drawn.set(key, html);
  box.innerHTML = html;
}

function row(w, base) {
  const s = w.state;
  const changed = s ? s.staged + s.unstaged + s.conflicts : 0;
  const chips = [
    w.current ? '<span class="badge accent">This one</span>' : '',
    w.main ? '<span class="badge">Main checkout</span>' : '',
    w.detached ? '<span class="badge warn">Detached</span>' : '',
    w.locked ? `<span class="badge">${icon('lock', 11)} Locked</span>` : '',
    w.prunable ? '<span class="badge danger">Folder is gone</span>' : '',
    s && s.conflicts ? `<span class="badge danger">${s.conflicts} in conflict</span>` : '',
    s && changed - s.conflicts ? `<span class="badge warn">${changed - s.conflicts} changed${s.staged ? ` (${s.staged} staged)` : ''}</span>` : '',
    s && s.untracked ? `<span class="badge">${s.untracked} new</span>` : '',
    s && !changed && !s.untracked && !w.prunable ? `<span class="badge ok">${icon('check', 11)} Clean</span>` : '',
    s && (s.baseAhead || s.baseBehind) && base ? `<span class="badge" title="Commits on this branch and not on ${esc(base)} / on ${esc(base)} and not here">${s.baseAhead} ahead · ${s.baseBehind} behind ${esc(base)}</span>` : '',
    s && s.upstream ? `<span class="badge" title="Against ${esc(s.upstream)}">${s.ahead || s.behind ? `${s.ahead ? `↑${s.ahead}` : ''}${s.behind ? ` ↓${s.behind}` : ''} ` : ''}${s.ahead || s.behind ? '' : 'in step with '}${esc(s.upstream)}</span>` : '',
  ].join('');
  const last = s && s.head ? `<span class="wt-last"><code>${esc(s.head)}</code> ${esc(s.subject)} <span class="faint">· ${esc(ago(s.time))}</span></span>` : '';
  const inner = `<span class="row-icon">${icon('git-branch', 20)}</span><div class="set-info"><b class="set-name">${esc(w.branch || (w.detached ? 'detached HEAD' : '(no branch)'))}</b><span class="set-sub wt-path">${esc(w.path)}</span>${last}<span class="set-chips">${chips}</span></div>`;
  if (!w.key) return `<div class="set-row wt-row gone">${inner}</div>`;
  const k = encodeURIComponent(w.key);
  const links = `<span class="wt-go"><a class="btn small" href="#/p/${k}/files/?m=changes">${icon('diff', 14)} Changes</a>${!w.main && base && s && s.baseAhead + changed + s.untracked ? `<a class="btn small" href="#/p/${k}/files/?m=branch">vs ${esc(base)}</a>` : ''}<a class="btn small" href="#/p/${k}/files/">${icon('folder', 14)} Files</a></span>`;
  return `<div class="set-row wt-row${w.current ? ' current' : ''}"><a class="wt-main" href="#/p/${k}">${inner}</a>${links}</div>`;
}
