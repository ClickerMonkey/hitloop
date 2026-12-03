// Secrets: a question of type "secret" names a gitignored env file in the project and a variable; the hub writes
// NAME=value into that file and keeps only a receipt (length, a short fingerprint). The value is never stored by hitl,
// never logged, never sent anywhere else. Questions are written by agents, so the target is checked hard: inside the
// project (no .., no absolute path, no symlink out of it), a secrets file by name, and ignored by git (not tracked).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { StoreError } from '../hub/atomic.js';
import { secretTargetProblem, type SecretReceipt, type SecretTarget } from './model.js';

const inside = (root: string, p: string) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

function git(cwd: string, args: string[]): { status: number | null; out: string } | undefined {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 10_000 });
  if (r.error) return undefined; // no git
  return { status: r.status, out: (r.stdout ?? '').trim() };
}

/**
 * Check a secret's target and return the file's absolute path, or throw a StoreError saying why it's refused.
 * Run when the question is made (add_questions, ask, update_question) and again when the value is sent.
 */
export function checkSecretTarget(root: string, target: SecretTarget | undefined): string {
  const shape = secretTargetProblem(target);
  if (shape || !target) throw new StoreError(shape || 'a secret question needs secret: { file, name }');
  const rootAbs = path.resolve(root);
  let realRoot: string;
  try {
    realRoot = fs.realpathSync.native(rootAbs);
  } catch {
    throw new StoreError(`The project folder ${rootAbs} isn't there`);
  }
  const rel = target.file.replace(/\\/g, '/').replace(/^\.\//, '');
  const abs = path.resolve(realRoot, rel);
  if (!inside(realRoot, abs) || abs === realRoot) throw new StoreError(`secret.file "${target.file}" must be inside the project folder`);
  // the file itself: a plain file, or not there yet
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(abs);
  } catch {
    st = undefined;
  }
  if (st?.isSymbolicLink()) throw new StoreError(`secret.file "${target.file}" is a symbolic link; refused`);
  if (st && !st.isFile()) throw new StoreError(`secret.file "${target.file}" isn't a file`);
  // every folder on the way that exists must really be inside the project (no symlink or junction out of it)
  for (let dir = path.dirname(abs); inside(realRoot, dir); dir = path.dirname(dir)) {
    if (!fs.existsSync(dir)) continue;
    let real: string;
    try {
      real = fs.realpathSync.native(dir);
    } catch {
      throw new StoreError(`secret.file "${target.file}": can't resolve ${path.relative(realRoot, dir) || '.'}`);
    }
    if (!inside(realRoot, real)) throw new StoreError(`secret.file "${target.file}" goes through a link out of the project folder; refused`);
    if (dir === realRoot) break;
  }
  // git: when the folder is in a repository, the file must be ignored and not tracked
  const top = git(realRoot, ['rev-parse', '--show-toplevel']);
  if (top && top.status === 0 && top.out) {
    const tracked = git(realRoot, ['ls-files', '--error-unmatch', '--', rel]);
    if (tracked && tracked.status === 0) throw new StoreError(`secret.file "${target.file}" is tracked by git; a secret can only go in an ignored file`);
    const ignored = git(realRoot, ['check-ignore', '-q', '--', rel]);
    if (!ignored || ignored.status !== 0)
      throw new StoreError(`secret.file "${target.file}" isn't ignored by git; add it to .gitignore first (a secret can only go in an ignored file)`);
  }
  return abs;
}

/** NAME=value as a line: bare when the value is plain, else quoted so a dotenv parser or a shell reads it back. */
export function envLine(name: string, value: string, exported = false): string {
  let v = value;
  if (!/^[A-Za-z0-9_\-.:/+=@,~%^]*$/.test(value)) v = value.includes("'") ? `"${value.replace(/[\\"$`]/g, (c) => '\\' + c)}"` : `'${value}'`;
  return `${exported ? 'export ' : ''}${name}=${v}`;
}

/**
 * Write NAME=value into the env file: every NAME line is replaced (keeping an `export ` in front), else it's added
 * at the end; other lines stay as they are. A new file is made readable by its owner only (0600, where the system has
 * modes); an existing file keeps its mode. Written to a temporary file next to it, then renamed over it.
 */
export function writeSecretFile(abs: string, name: string, value: string): void {
  let text = '';
  let mode = 0o600;
  try {
    text = fs.readFileSync(abs, 'utf8');
    mode = fs.statSync(abs).mode & 0o777;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text ? text.split(/\r?\n/) : [];
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const re = new RegExp(`^\\s*(export\\s+)?${name}\\s*=`);
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    const m = re.exec(lines[i] ?? '');
    if (!m) continue;
    lines[i] = envLine(name, value, !!m[1]);
    found = true;
  }
  if (!found) lines.push(envLine(name, value));
  const out = lines.join(eol) + eol;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = path.join(path.dirname(abs), `.${path.basename(abs)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  const fd = fs.openSync(tmp, 'wx', mode);
  try {
    fs.writeSync(fd, out);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    fs.chmodSync(tmp, mode);
  } catch {
    // no modes here
  }
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, abs);
      return;
    } catch (e) {
      // Windows: a reader holding the file open makes rename fail for a moment
      if (i >= 20) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

/** What hitl keeps about a value: never the value. The fingerprint is only for "is it the same value as before?". */
export function receipt(target: SecretTarget, value: string): SecretReceipt {
  return { file: target.file, name: target.name, length: [...value].length, fingerprint: crypto.createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 8) };
}
