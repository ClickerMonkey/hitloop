// Worktrees: the hub finds a project's git worktrees wherever they are on disk, serves each as a project grouped under
// its main checkout, lists them with what's changed in each, and compares a branch with the main one.
// Runs against the built dist/ (npm test builds first).
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const test = (name, fn) => nodeTest(name, { timeout: 60_000 }, fn);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hitl-w-')));
process.env.HITL_HOME = path.join(tmp, 'home');
delete process.env.HITL_CONFIG;

const { findGit, parseWorktrees, worktreeSignature } = await import('../dist/fs/worktrees.js');
const { Git } = await import('../dist/fs/git.js');
const { DEFAULT_SETTINGS } = await import('../dist/workspace.js');
const { start } = await import('../dist/server.js');

const root = path.join(tmp, 'app');
// one worktree far away (another folder entirely), one inside the project (as Claude Code puts them)
const far = path.join(tmp, 'elsewhere', 'app-feature');
const near = path.join(root, '.claude', 'worktrees', 'agent-1');
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString();
const write = (base, p, t) => {
  fs.mkdirSync(path.dirname(path.join(base, p)), { recursive: true });
  fs.writeFileSync(path.join(base, p), t);
};

before(() => {
  fs.mkdirSync(root, { recursive: true });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Tester');
  git(root, 'config', 'user.email', 't@example.com');
  git(root, 'config', 'core.autocrlf', 'false');
  write(root, 'src/a.ts', 'export const a = 1;\n');
  write(root, 'README.md', '# App\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'first');
  fs.mkdirSync(path.dirname(far), { recursive: true });
  git(root, 'worktree', 'add', '-q', '-b', 'feature', far);
  git(root, 'worktree', 'add', '-q', '-b', 'agent-1', near);
  // the feature branch: one commit, then uncommitted work and a new file
  write(far, 'src/b.ts', 'export const b = 2;\n');
  git(far, 'add', '-A');
  git(far, 'commit', '-qm', 'add b');
  write(far, 'src/a.ts', 'export const a = 100;\n');
  write(far, 'notes.txt', 'new and untracked\n');
  // main moves on too
  write(root, 'README.md', '# App\n\nMore.\n');
  git(root, 'commit', '-qam', 'readme');
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const serve = () =>
  start({ mode: 'hub', projects: () => [{ key: 'app', root }], port: 0, host: '127.0.0.1', settings: () => ({ ...DEFAULT_SETTINGS, watch: false }) });
const get = async (port, p) => {
  const r = await fetch(`http://127.0.0.1:${port}/${p}`);
  const t = r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text();
  return { status: r.status, body: t };
};

test('findGit reads a linked worktree back to its repository without git', () => {
  const main = findGit(path.join(root, 'src'));
  assert.equal(main.top, root);
  const linked = findGit(far);
  assert.equal(linked.top, far);
  assert.equal(path.resolve(linked.commonDir), path.join(root, '.git'));
  assert.notEqual(worktreeSignature(main.commonDir), '');
  assert.equal(findGit(path.parse(tmp).root), undefined);
});

test('parseWorktrees: main first, branches, detached, prunable', () => {
  const list = parseWorktrees(
    ['worktree /x/main', 'HEAD aaa', 'branch refs/heads/main', '', 'worktree /x/gone', 'HEAD bbb', 'detached', 'prunable gitdir file points to non-existent location', ''].join('\n'),
  );
  assert.equal(list.length, 2);
  assert.equal(list[0].main, true);
  assert.equal(list[0].branch, 'main');
  assert.equal(list[1].detached, true);
  assert.equal(list[1].prunable, true);
});

test('the hub serves every worktree, grouped under the main checkout', async () => {
  const hub = await serve();
  try {
    const { body } = await get(hub.port, 'api/info');
    const byPath = new Map(body.projects.map((p) => [p.worktree?.path, p]));
    assert.equal(body.projects.length, 3);
    const home = body.projects.find((p) => p.key === 'app');
    assert.equal(home.worktree.main, true);
    assert.equal(home.worktree.branch, 'main');
    const feature = body.projects.find((p) => p.worktree?.branch === 'feature');
    assert.equal(feature.worktree.parent, 'app');
    assert.equal(feature.worktree.found, true);
    assert.equal(feature.key, 'app~app-feature');
    assert.equal(feature.name, 'app › feature');
    assert.ok(byPath.size === 3);
    // its files are served, though they're outside every project folder
    const text = await get(hub.port, `p/${encodeURIComponent(feature.key)}/api/text?path=src/b.ts`);
    assert.match(text.body.text, /const b = 2/);
    // the nested worktree is a checkout of its own, not a change in the main one
    const st = await get(hub.port, 'p/app/api/git/status');
    assert.ok(!st.body.changes.some((c) => c.path.startsWith('.claude/')), JSON.stringify(st.body.changes));
  } finally {
    await hub.close();
  }
});

test('the Worktrees list: branch, what changed, ahead and behind main', async () => {
  const hub = await serve();
  try {
    const { body } = await get(hub.port, 'p/app/api/worktrees');
    assert.equal(body.base, 'main');
    assert.equal(body.worktrees.length, 3);
    const main = body.worktrees.find((w) => w.main);
    assert.equal(main.current, true);
    assert.equal(main.key, 'app');
    const f = body.worktrees.find((w) => w.branch === 'feature');
    assert.equal(f.key, 'app~app-feature');
    assert.equal(f.state.unstaged, 1);
    assert.equal(f.state.untracked, 1);
    assert.equal(f.state.baseAhead, 1);
    assert.equal(f.state.baseBehind, 1);
    assert.match(f.state.subject, /add b/);
  } finally {
    await hub.close();
  }
});

test('a branch against main: its commits and every file it changed, committed or not', async () => {
  const g = await Git.open(far);
  assert.equal(await g.baseBranch(), 'main');
  const c = await g.compare();
  assert.equal(c.same, false);
  assert.equal(c.branch, 'feature');
  assert.equal(c.ahead, 1);
  assert.equal(c.behind, 1);
  assert.deepEqual(c.commits.map((x) => x.subject), ['add b']);
  const files = Object.fromEntries(c.files.map((f) => [f.path, f.state]));
  assert.deepEqual(files, { 'src/a.ts': 'modified', 'src/b.ts': 'added', 'notes.txt': 'new' });
  // README changed on main only: not this branch's change
  assert.ok(!('README.md' in files));
  assert.match(await g.compareDiff(c.mergeBase, 'src/a.ts'), /\+export const a = 100;/);
  assert.match(await g.compareDiff(c.mergeBase, 'src/b.ts'), /\+export const b = 2;/);
  assert.match(await g.compareDiff(c.mergeBase, 'notes.txt'), /\+new and untracked/);
  // main against itself: nothing to compare
  const m = await (await Git.open(root)).compare();
  assert.equal(m.same, true);
});

test('a removed worktree leaves the hub', async () => {
  const hub = await serve();
  try {
    const extra = path.join(tmp, 'elsewhere', 'short-lived');
    git(root, 'worktree', 'add', '-q', '-b', 'short', extra);
    let keys = [];
    for (let i = 0; i < 40 && !keys.includes('app~short-lived'); i++) {
      await new Promise((r) => setTimeout(r, 250));
      keys = (await get(hub.port, 'api/info')).body.projects.map((p) => p.key);
    }
    assert.ok(keys.includes('app~short-lived'), 'found a new worktree');
    git(root, 'worktree', 'remove', '--force', extra);
    for (let i = 0; i < 40 && keys.includes('app~short-lived'); i++) {
      await new Promise((r) => setTimeout(r, 250));
      keys = (await get(hub.port, 'api/info')).body.projects.map((p) => p.key);
    }
    assert.ok(!keys.includes('app~short-lived'), 'gone with its worktree');
  } finally {
    await hub.close();
  }
});
