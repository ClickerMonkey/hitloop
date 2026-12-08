// The hub finds every git worktree of the projects it serves, wherever on disk they are, and serves each one as a
// project of its own (files, changes, its own requests) grouped under its main checkout. Worktrees aren't added to
// projects.json: they come and go with `git worktree add / remove`, and so do they here.
import fs from 'node:fs';
import path from 'node:path';
import { findGit, listWorktrees, worktreeSignature, worktreeState, type WorktreeEntry, type WorktreeState } from '../fs/worktrees.js';
import { Git } from '../fs/git.js';

export interface Served {
  key: string;
  root: string;
}

/** what a project knows about being one of a repository's worktrees */
export interface WorktreeMeta {
  /** the key of the group's home project (the main checkout, when it's served) */
  parent: string;
  parentName: string;
  /** the worktree's folder (the project may be a folder inside it) */
  path: string;
  branch: string;
  detached: boolean;
  main: boolean;
  locked: boolean;
  /** found by the hub (not one of the projects you added) */
  found: boolean;
  /** the folder's name */
  folder: string;
  /** other worktrees inside this project's folder (root-relative), kept out of its changes */
  nested: string[];
}

interface Repo {
  sig: string;
  list: WorktreeEntry[];
}

const norm = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));
const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'worktree';

export interface WorktreeRow {
  /** the project to open it as ('' when it isn't served: its folder is gone) */
  key: string;
  path: string;
  branch: string;
  detached: boolean;
  main: boolean;
  locked: boolean;
  prunable: boolean;
  found: boolean;
  current: boolean;
  state?: WorktreeState;
}

export class WorktreeFinder {
  /** worktrees served as projects of their own */
  extra: Served[] = [];
  /** project key → its place among its repository's worktrees */
  meta = new Map<string, WorktreeMeta>();
  private repos = new Map<string, Repo>();
  /** project key → its repository's shared git folder (normalised) */
  private repoOf = new Map<string, string>();
  private states = new Map<string, { at: number; p: Promise<WorktreeState> }>();
  private bases = new Map<string, { at: number; p: Promise<string | undefined> }>();
  private scanning: Promise<boolean> | undefined;
  private running = 0;
  private queue: (() => void)[] = [];

  /** a few git processes at a time: a repository can have dozens of worktrees */
  private async limit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= 6) await new Promise<void>((r) => this.queue.push(r));
    this.running++;
    try {
      return await fn();
    } finally {
      this.running--;
      this.queue.shift()?.();
    }
  }

  /** Look again (cheap: file reads, git only when a repository's worktrees changed). True when anything changed. */
  scan(registered: Served[]): Promise<boolean> {
    return (this.scanning ??= this.doScan(registered).finally(() => (this.scanning = undefined)));
  }

  private async doScan(registered: Served[]): Promise<boolean> {
    const groups = new Map<string, { commonDir: string; members: (Served & { prefix: string })[] }>();
    for (const p of registered) {
      const g = findGit(p.root);
      if (!g) continue;
      const k = norm(g.commonDir);
      const prefix = path.relative(g.top, path.resolve(p.root));
      const group = groups.get(k) ?? { commonDir: g.commonDir, members: [] };
      group.members.push({ ...p, prefix });
      groups.set(k, group);
    }
    const extra: Served[] = [];
    const meta = new Map<string, WorktreeMeta>();
    const repoOf = new Map<string, string>();
    const taken = new Set(registered.map((p) => p.key));
    for (const [k, group] of groups) {
      const sig = worktreeSignature(group.commonDir);
      if (!sig) {
        this.repos.delete(k);
        continue;
      }
      let repo = this.repos.get(k);
      if (!repo || repo.sig !== sig) {
        const first = group.members[0];
        const list = first ? await listWorktrees(first.root).catch(() => undefined) : undefined;
        if (!list) continue;
        repo = { sig, list };
        this.repos.set(k, repo);
      }
      const trees = repo.list.filter((w) => !w.bare);
      if (trees.length < 2) continue;
      const mainTree = trees.find((w) => w.main);
      // the group's home: the main checkout when it's served, else the first project of the repository
      const home = group.members.find((m) => mainTree && norm(m.root) === norm(path.join(mainTree.path, m.prefix))) ?? group.members[0];
      if (!home) continue;
      const homeName = path.basename(home.root) || home.root;
      const roots: { key: string; root: string; w: WorktreeEntry; found: boolean }[] = [];
      for (const w of trees) {
        const root = path.join(w.path, home.prefix);
        const mine = group.members.find((m) => norm(m.root) === norm(root));
        if (mine) {
          roots.push({ key: mine.key, root: mine.root, w, found: false });
          continue;
        }
        if (w.prunable || !fs.existsSync(root)) continue;
        const base = `${home.key}~${slug(path.basename(w.path))}`;
        let key = base;
        for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
        taken.add(key);
        extra.push({ key, root });
        roots.push({ key, root, w, found: true });
      }
      for (const r of roots) {
        const inside = norm(r.root) + path.sep;
        const nested = roots
          .filter((o) => o !== r && norm(o.root).startsWith(inside))
          .map((o) => path.relative(r.root, o.root).split(path.sep).join('/'));
        meta.set(r.key, {
          parent: home.key,
          parentName: homeName,
          path: r.w.path,
          branch: r.w.branch,
          detached: r.w.detached,
          main: r.w.main,
          locked: r.w.locked,
          found: r.found,
          folder: path.basename(r.w.path),
          nested,
        });
        repoOf.set(r.key, k);
      }
      for (const m of group.members) repoOf.set(m.key, k);
    }
    const before = JSON.stringify([this.extra, [...this.meta]]);
    this.extra = extra;
    this.meta = meta;
    this.repoOf = repoOf;
    return JSON.stringify([extra, [...meta]]) !== before;
  }

  /** the branch a repository's worktrees are measured against (asked again after a minute) */
  private base(k: string, cwd: string): Promise<string | undefined> {
    const had = this.bases.get(k);
    if (had && Date.now() - had.at < 60_000) return had.p;
    const p = Git.open(cwd).then((g) => g?.baseBranch());
    this.bases.set(k, { at: Date.now(), p });
    return p;
  }

  private state(folder: string, base: string | undefined): Promise<WorktreeState> {
    const k = norm(folder) + '\0' + (base ?? '');
    const had = this.states.get(k);
    if (had && Date.now() - had.at < 10_000) return had.p;
    const p = this.limit(() => worktreeState(folder, base));
    this.states.set(k, { at: Date.now(), p });
    p.catch(() => this.states.delete(k));
    return p;
  }

  /** Every worktree of a project's repository, each with what's changed in it (for the project's Worktrees list). */
  async rows(key: string, root: string): Promise<{ base: string; worktrees: WorktreeRow[] }> {
    const g = findGit(root);
    if (!g) return { base: '', worktrees: [] };
    const k = norm(g.commonDir);
    const repo = this.repos.get(k);
    const list = repo ? repo.list : await listWorktrees(root).catch(() => [] as WorktreeEntry[]);
    const trees = list.filter((w) => !w.bare);
    const base = await this.base(k, root).catch(() => undefined);
    const keyOf = new Map<string, { key: string; found: boolean }>();
    for (const [pk, m] of this.meta) if (this.repoOf.get(pk) === k) keyOf.set(norm(m.path), { key: pk, found: m.found });
    const here = norm(g.top);
    const worktrees = await Promise.all(
      trees.map(async (w): Promise<WorktreeRow> => {
        const served = keyOf.get(norm(w.path)) ?? (norm(w.path) === here ? { key, found: false } : undefined);
        const row: WorktreeRow = {
          key: served?.key ?? '',
          path: w.path,
          branch: w.branch,
          detached: w.detached,
          main: w.main,
          locked: w.locked,
          prunable: w.prunable,
          found: served?.found ?? false,
          current: norm(w.path) === here,
        };
        if (!w.prunable) row.state = await this.state(w.path, base).catch(() => undefined);
        return row;
      }),
    );
    // this one, the main checkout, then the most recently committed
    worktrees.sort((a, b) => Number(b.current) - Number(a.current) || Number(b.main) - Number(a.main) || Number(!!b.state) - Number(!!a.state) || (b.state?.time ?? 0) - (a.state?.time ?? 0));
    return { base: base ?? '', worktrees };
  }
}
