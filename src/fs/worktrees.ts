// Git worktrees: the other checkouts of a repository, wherever they are on disk (git worktree add puts them anywhere).
// Finding the repository is done by reading files (no git process), so the hub can check every project often; git
// itself is asked only when the repository's worktrees change.
import fs from 'node:fs';
import path from 'node:path';
import { run } from './git.js';

export interface WorktreeEntry {
  /** its folder */
  path: string;
  /** its commit */
  head: string;
  /** its branch ('' when detached) */
  branch: string;
  detached: boolean;
  bare: boolean;
  locked: boolean;
  /** git says it can be pruned (its folder is gone) */
  prunable: boolean;
  /** the main worktree (the first one, where the repository's .git folder is) */
  main: boolean;
}

export interface GitLocation {
  /** the checkout's top folder */
  top: string;
  /** its own git folder (.git, or .git/worktrees/<name> for a linked worktree) */
  gitDir: string;
  /** the repository's shared git folder (the main checkout's .git) */
  commonDir: string;
}

/** Where a folder's repository is, by reading .git files and folders upward. */
export function findGit(folder: string): GitLocation | undefined {
  let dir = path.resolve(folder);
  for (;;) {
    const dotGit = path.join(dir, '.git');
    let st: fs.Stats | undefined;
    try {
      st = fs.statSync(dotGit);
    } catch {
      st = undefined;
    }
    if (st?.isDirectory()) return { top: dir, gitDir: dotGit, commonDir: dotGit };
    if (st?.isFile()) {
      try {
        const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
        if (!m?.[1]) return undefined;
        const gitDir = path.resolve(dir, m[1]);
        let commonDir = gitDir;
        try {
          commonDir = path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim());
        } catch {
          // a submodule's .git file: its git folder is its own
        }
        return { top: dir, gitDir, commonDir };
      } catch {
        return undefined;
      }
    }
    const up = path.dirname(dir);
    if (up === dir) return undefined;
    dir = up;
  }
}

const mtime = (f: string) => {
  try {
    return fs.statSync(f).mtimeMs;
  } catch {
    return 0;
  }
};

/**
 * What changes when a worktree is added, removed, moved or switches branch: the worktrees folder and each worktree's
 * HEAD. '' when the repository has no linked worktrees.
 */
export function worktreeSignature(commonDir: string): string {
  const dir = path.join(commonDir, 'worktrees');
  let names: string[];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return '';
  }
  if (!names.length) return '';
  const parts = [String(mtime(dir)), String(mtime(path.join(commonDir, 'HEAD')))];
  for (const n of names) parts.push(n, String(mtime(path.join(dir, n, 'HEAD'))), String(mtime(path.join(dir, n, 'gitdir'))));
  return parts.join('|');
}

export function parseWorktrees(out: string): WorktreeEntry[] {
  const list: WorktreeEntry[] = [];
  for (const block of out.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/).filter(Boolean);
    const wt = lines.find((l) => l.startsWith('worktree '));
    if (!wt) continue;
    const field = (k: string) => lines.find((l) => l === k || l.startsWith(k + ' '));
    const branch = field('branch')?.slice(7).trim().replace(/^refs\/heads\//, '') ?? '';
    list.push({
      path: path.resolve(wt.slice(9).trim()),
      head: field('HEAD')?.slice(5).trim() ?? '',
      branch,
      detached: !!field('detached'),
      bare: !!field('bare'),
      locked: !!field('locked'),
      prunable: !!field('prunable'),
      main: list.length === 0,
    });
  }
  for (const w of list) if (!w.prunable && !w.bare && !fs.existsSync(w.path)) w.prunable = true; // older git doesn't say
  return list;
}

export async function listWorktrees(cwd: string): Promise<WorktreeEntry[]> {
  return parseWorktrees(await run(cwd, ['worktree', 'list', '--porcelain']));
}

export interface WorktreeState {
  branch: string;
  upstream: string;
  /** against its upstream */
  ahead: number;
  behind: number;
  /** files with changes: staged, not staged, new (untracked), in conflict */
  staged: number;
  unstaged: number;
  untracked: number;
  conflicts: number;
  /** the last commit */
  head: string;
  subject: string;
  time: number;
  /** against the base branch (when it isn't the base) */
  baseAhead: number;
  baseBehind: number;
}

/** A worktree at a glance: what's changed in it, its last commit, and how far it is from its upstream and the base. */
export async function worktreeState(folder: string, base: string | undefined): Promise<WorktreeState> {
  const [status, last] = await Promise.all([
    run(folder, ['-c', 'core.quotepath=off', 'status', '--porcelain=v1', '-b', '-z', '--untracked-files=normal']).catch(() => ''),
    run(folder, ['log', '-1', '--format=%h%x1f%at%x1f%s']).catch(() => ''),
  ]);
  const s: WorktreeState = { branch: '', upstream: '', ahead: 0, behind: 0, staged: 0, unstaged: 0, untracked: 0, conflicts: 0, head: '', subject: '', time: 0, baseAhead: 0, baseBehind: 0 };
  const recs = status.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    if (!r) continue;
    if (r.startsWith('## ')) {
      const body = r.slice(3).replace(/^No commits yet on /, '');
      const at = body.indexOf(' [');
      const [branch = '', upstream = ''] = (at < 0 ? body : body.slice(0, at)).split('...');
      s.branch = branch === 'HEAD (no branch)' ? '' : branch;
      s.upstream = upstream;
      const track = at < 0 ? '' : body.slice(at);
      s.ahead = Number(/ahead (\d+)/.exec(track)?.[1] ?? 0);
      s.behind = Number(/behind (\d+)/.exec(track)?.[1] ?? 0);
      continue;
    }
    const x = r[0] ?? ' ',
      y = r[1] ?? ' ';
    if (x === 'R' || x === 'C') i++;
    if (x === '?') s.untracked++;
    else if (x === 'U' || y === 'U' || (x === 'A' && y === 'A') || (x === 'D' && y === 'D')) s.conflicts++;
    else {
      if (x !== ' ') s.staged++;
      if (y !== ' ') s.unstaged++;
    }
  }
  const [head = '', time = '0', ...subject] = last.trim().split('\x1f');
  s.head = head;
  s.time = Number(time) * 1000;
  s.subject = subject.join('\x1f');
  if (base && s.head && s.branch !== base && 'origin/' + s.branch !== base) {
    const counts = await run(folder, ['rev-list', '--left-right', '--count', base + '...HEAD']).catch(() => '');
    const [behind = 0, ahead = 0] = counts.trim().split(/\s+/).map(Number);
    s.baseAhead = ahead || 0;
    s.baseBehind = behind || 0;
  }
  return s;
}
