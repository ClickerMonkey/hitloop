// Watch: the uncommitted changes, newest first by when each file last changed on disk (a deleted file: its folder).
// Runs against the built dist/ (npm test builds first).
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const test = (name, fn) => nodeTest(name, { timeout: 60_000 }, fn);
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hitl-watch-')));
process.env.HITL_HOME = path.join(tmp, 'home');
delete process.env.HITL_CONFIG;
const { DEFAULT_SETTINGS } = await import('../dist/workspace.js');
const { start } = await import('../dist/server.js');

const root = path.join(tmp, 'repo');
const git = (...a) => execFileSync('git', a, { cwd: root, stdio: 'pipe' }).toString();
const write = (p, t) => (fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }), fs.writeFileSync(path.join(root, p), t));
const at = (p, secondsAgo) => {
  const t = new Date(Date.now() - secondsAgo * 1000);
  fs.utimesSync(path.join(root, p), t, t);
};

before(() => {
  fs.mkdirSync(root);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.com');
  write('a.ts', 'a\n');
  write('b.ts', 'b\n');
  write('gone/c.ts', 'c\n');
  write('gone/keep.ts', 'k\n');
  git('add', '-A');
  git('commit', '-qm', 'first');
  write('a.ts', 'a2\n');
  at('a.ts', 300);
  write('new.ts', 'n\n');
  at('new.ts', 60);
  write('b.ts', 'b2\n');
  at('b.ts', 600);
  fs.rmSync(path.join(root, 'gone/c.ts'));
  at('gone', 30);
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('every uncommitted change, the most recent first, with its time', async () => {
  const hub = await start({ mode: 'solo', projects: () => [{ key: 't', root }], port: 0, host: '127.0.0.1', settings: () => ({ ...DEFAULT_SETTINGS, watch: false }) });
  try {
    const r = await (await fetch(`http://127.0.0.1:${hub.port}/p/t/api/git/watch`)).json();
    assert.equal(r.branch, 'main');
    assert.ok(r.head);
    assert.deepEqual(r.changes.map((c) => `${c.path} ${c.state}`), ['gone/c.ts deleted', 'new.ts new', 'a.ts modified', 'b.ts modified']);
    for (let i = 1; i < r.changes.length; i++) assert.ok(r.changes[i - 1].mtime >= r.changes[i].mtime);
  } finally {
    await hub.close();
  }
});
