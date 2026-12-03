// Secrets: a question of type "secret" sends a value (an API key) from the page into a gitignored env file in the
// project. Its target is checked when the question is made and again when the value is sent; the value is written
// only to that file, and never to .hitl, the hub's own folder, news, answers, the decision log, MCP or CLI output.
// Runs against the built dist/ (npm test builds first).
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';

const test = (name, fn) => nodeTest(name, { timeout: 60_000 }, fn);

// never the real ~/.config/hitl
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hitl-secret-')));
const home = path.join(tmp, 'home');
process.env.HITL_HOME = home;
delete process.env.HITL_CONFIG;

const { normalise, secretValueProblem, answerText, checkAnswer } = await import('../dist/q/model.js');
const { checkSecretTarget, writeSecretFile, envLine } = await import('../dist/q/secret.js');
const { Questions } = await import('../dist/q/store.js');
const { readAnswers, describeSet } = await import('../dist/q/agent.js');
const { openProject, news, decisionsText } = await import('../dist/agent.js');
const { start } = await import('../dist/server.js');
const { DEFAULT_SETTINGS } = await import('../dist/workspace.js');

const cli = path.resolve('dist/cli.js');
const env = () => ({ ...process.env, HITL_HOME: home, HITL_PORT: '0', HITL_FROM: 'tests' });
const settings = () => ({ ...DEFAULT_SETTINGS, watch: false });
const VALUE = 're_SECRETVALUE_9f3k2Lq8ZxW7pT4mN6vB1cY5';
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: 'pipe' });

let repo; // a git repository with .gitignore
let plain; // a folder that isn't in git
let outside; // a folder outside both

before(() => {
  repo = path.join(tmp, 'repo');
  plain = path.join(tmp, 'plain');
  outside = path.join(tmp, 'outside');
  for (const d of [repo, plain, outside]) fs.mkdirSync(d, { recursive: true });
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 'tests');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n*.env\n.secrets*\nlinked/\n');
  fs.mkdirSync(path.join(repo, 'deploy'));
  fs.writeFileSync(path.join(repo, 'tracked.env'), 'A=1\n');
  git(repo, 'add', '.gitignore');
  git(repo, 'add', '-f', 'tracked.env');
  git(repo, 'commit', '-q', '-m', 'init');
});
after(() => {
  try {
    execFileSync(process.execPath, [cli, 'stop'], { env: env(), stdio: 'pipe' });
  } catch {
    // not running
  }
  // Windows: the stopped hub can hold its folder for a moment
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** every file under dir, as text */
function allText(dir) {
  let out = '';
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out += allText(p);
    else if (e.isFile()) out += `\n--- ${p}\n` + fs.readFileSync(p, 'latin1');
  }
  return out;
}

const target = (file, name = 'RESEND_API_KEY', extra = {}) => ({ file, name, ...extra });
const refused = (root, t, re) => assert.throws(() => checkSecretTarget(root, t), (e) => re.test(e.message), `${t.file} should be refused`);

test('the format: a secret question needs a target in a secrets file, and has no options or recommendation', () => {
  const ok = normalise('s', { questions: [{ id: 'key', type: 'secret', question: 'Resend key?', secret: { file: 'deploy/.secrets.env', name: 'RESEND_API_KEY', pattern: '^re_' } }] });
  assert.deepEqual(ok.errors, []);
  const q = ok.set.sections[0].questions[0];
  assert.deepEqual(q.secret, { file: 'deploy/.secrets.env', name: 'RESEND_API_KEY', pattern: '^re_' });
  assert.equal(q.allowNote, false);
  const errs = (secret, more = {}) => normalise('s', { questions: [{ id: 'k', type: 'secret', question: '?', secret, ...more }] }).errors.join('\n');
  assert.match(errs(undefined), /needs secret: \{ file, name \}/);
  assert.match(errs(target('/etc/.env')), /no absolute paths/);
  assert.match(errs(target('C:\\x\\.env')), /no absolute paths/);
  assert.match(errs(target('~/.env')), /no absolute paths/);
  assert.match(errs(target('../other/.env')), /no \.\./);
  assert.match(errs(target('a/../../.env')), /no \.\./);
  assert.match(errs(target('src/config.ts')), /isn't a secrets file/);
  assert.match(errs(target('.bashrc')), /isn't a secrets file/);
  assert.match(errs(target('.git/.env')), /\.git or \.hitl/);
  assert.match(errs(target('.env', 'BAD-NAME')), /variable name/);
  assert.match(errs(target('.env', 'X', { pattern: '(' })), /isn't a valid regular expression/);
  assert.match(errs(target('.env'), { recommended: 'sk_123' }), /no recommended value/);
  assert.match(errs(target('.env'), { options: ['a'] }), /no options/);
  assert.match(normalise('s', { questions: [{ id: 'k', question: '?', secret: target('.env') }] }).errors.join(), /only for type "secret"/);
  for (const name of ['.env', '.env.local', 'prod.env', '.secrets', '.secrets.env', 'deploy/.secrets.json']) assert.equal(errs(target(name)), '', name);
});

test('a value: one line, at most 8 KB, and the hints', () => {
  const t = target('.env', 'K', { minLength: 10, pattern: '^re_' });
  assert.equal(secretValueProblem(t, VALUE), '');
  assert.match(secretValueProblem(t, 're_a\nB=evil'), /line breaks/);
  assert.match(secretValueProblem(t, 're_a\rB'), /line breaks/);
  assert.match(secretValueProblem(t, 're_' + 'x'.repeat(8200)), /too long/);
  assert.match(secretValueProblem(t, 're_short'), /shorter than expected/);
  assert.match(secretValueProblem(t, 'sk_live_123456789'), /doesn't look right/);
  assert.match(secretValueProblem(t, ''), /Nothing/);
  assert.match(secretValueProblem(t, ' re_1234567890'), /space/);
  // the problems never repeat the value
  assert.ok(!secretValueProblem(t, 'sk_live_123456789').includes('sk_live'));
});

test('targets: inside the project, no links out, ignored by git and not tracked', () => {
  assert.equal(checkSecretTarget(repo, target('.env')), path.join(fs.realpathSync.native(repo), '.env'));
  assert.ok(checkSecretTarget(repo, target('deploy/.secrets.env')));
  assert.ok(checkSecretTarget(repo, target('new/folder/prod.env')), 'a folder that is not there yet is fine');
  refused(repo, target('../outside/.env'), /no \.\./);
  refused(repo, target(path.join(outside, '.env')), /no absolute paths/);
  refused(repo, target('tracked.env'), /tracked by git/);
  refused(repo, target('deploy/.env.local'), /isn't ignored by git/);
  refused(repo, target('config.json'), /isn't a secrets file/);
  // a link to a folder outside the project
  fs.symlinkSync(outside, path.join(repo, 'linked'), 'junction');
  refused(repo, target('linked/.env'), /link out of the project/);
  // the file itself a link
  fs.writeFileSync(path.join(outside, 'real.env'), 'X=1\n');
  let fileLink = true;
  try {
    fs.symlinkSync(path.join(outside, 'real.env'), path.join(repo, 'link.env'), 'file');
  } catch {
    fileLink = false; // Windows without developer mode: no file symlinks
  }
  if (fileLink) refused(repo, target('link.env'), /symbolic link/);
  // a folder that isn't a repository: the name rules still hold
  assert.ok(checkSecretTarget(plain, target('.env')));
  refused(plain, target('notes.txt'), /isn't a secrets file/);
});

test('writing: replaces NAME lines, adds otherwise, keeps the rest, owner-only, atomic', () => {
  const dir = path.join(tmp, 'write');
  fs.mkdirSync(dir);
  const f = path.join(dir, '.env');
  writeSecretFile(f, 'API_KEY', 'abc123');
  assert.equal(fs.readFileSync(f, 'utf8'), 'API_KEY=abc123\n');
  if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
  fs.writeFileSync(f, '# comment\nOTHER=1\nexport API_KEY=old\n\nAPI_KEY_2=keep\nAPI_KEY = older\nLAST=z');
  writeSecretFile(f, 'API_KEY', 'new1');
  assert.equal(fs.readFileSync(f, 'utf8'), '# comment\nOTHER=1\nexport API_KEY=new1\n\nAPI_KEY_2=keep\nAPI_KEY=new1\nLAST=z\n');
  writeSecretFile(f, 'ADDED', 'x');
  assert.match(fs.readFileSync(f, 'utf8'), /LAST=z\nADDED=x\n$/);
  // Windows line ends stay
  const crlf = path.join(dir, 'win.env');
  fs.writeFileSync(crlf, 'A=1\r\nB=2\r\n');
  writeSecretFile(crlf, 'B', '3');
  assert.equal(fs.readFileSync(crlf, 'utf8'), 'A=1\r\nB=3\r\n');
  // a file's own mode stays
  if (process.platform !== 'win32') {
    fs.chmodSync(crlf, 0o640);
    writeSecretFile(crlf, 'B', '4');
    assert.equal(fs.statSync(crlf).mode & 0o777, 0o640);
  }
  // no temporary files left behind
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.env', 'win.env']);
  // values that need quoting
  assert.equal(envLine('K', 'a b#c'), "K='a b#c'");
  assert.equal(envLine('K', "it's $x"), 'K="it\'s \\$x"');
  assert.equal(envLine('K', 'sk-ant_1.2/3+4=='), 'K=sk-ant_1.2/3+4==');
});

test('the store: a bad target is refused when the question is made; a sent value leaves only a receipt', () => {
  const qs = new Questions(repo);
  assert.throws(() => qs.addQuestions('keys', [{ id: 'k', type: 'secret', question: 'Key?', secret: target('tracked.env') }]), /question "k": .*tracked by git/);
  assert.throws(() => qs.addQuestions('keys', [{ id: 'k', type: 'secret', question: 'Key?', secret: target('../outside/.env') }]), /no \.\./);
  qs.addQuestions('keys', [{ id: 'resend', type: 'secret', question: 'Your Resend API key?', secret: target('deploy/.secrets.env', 'RESEND_API_KEY', { pattern: '^re_' }) }]);
  assert.throws(() => qs.updateQuestion('keys', 'resend', { secret: target('deploy/.env.local') }), /isn't ignored by git/);
  // the value can't come in through the ordinary answer
  assert.throws(() => qs.answer('keys', 'resend', { text: VALUE }), /secret endpoint/);
  assert.throws(() => qs.answer('keys', 'resend', { status: 'delegated' }), /can't be left to the agent/);
  assert.equal(checkAnswer(qs.load('keys').set.sections[0].questions[0], { status: 'later', note: VALUE }).answer.note, undefined, 'no note on a secret');
  assert.throws(() => qs.answerSecret('keys', 'resend', VALUE + '\nEVIL=1'), /line breaks/);
  assert.throws(() => qs.answerSecret('keys', 'resend', 'sk_nope_1234'), /doesn't look right/);
  assert.ok(!fs.existsSync(path.join(repo, 'deploy/.secrets.env')), 'nothing written for a refused value');
  const a = qs.answerSecret('keys', 'resend', VALUE);
  assert.equal(a.secret.length, VALUE.length);
  assert.match(a.secret.fingerprint, /^[0-9a-f]{8}$/);
  assert.equal(fs.readFileSync(path.join(repo, 'deploy/.secrets.env'), 'utf8'), `RESEND_API_KEY=${VALUE}\n`);
  assert.equal(answerText(qs.load('keys').set.sections[0].questions[0], a), `RESEND_API_KEY received (${VALUE.length} characters), written to deploy/.secrets.env`);
  // replace
  const again = qs.answerSecret('keys', 'resend', 're_second_value_123');
  assert.notEqual(again.secret.fingerprint, a.secret.fingerprint);
  assert.equal(fs.readFileSync(path.join(repo, 'deploy/.secrets.env'), 'utf8'), 'RESEND_API_KEY=re_second_value_123\n');
  qs.answerSecret('keys', 'resend', VALUE);
  // a hand-written set with a bad target: shown as a problem, and a value is refused when sent
  fs.writeFileSync(path.join(repo, '.hitl/questions/hand.json'), JSON.stringify({ questions: [{ id: 'bad', type: 'secret', question: 'Key?', secret: target('tracked.env', 'A') }] }));
  assert.match(qs.secretProblems('hand').bad, /tracked by git/);
  assert.throws(() => qs.answerSecret('hand', 'bad', 'x'), /tracked by git/);
  assert.equal(fs.readFileSync(path.join(repo, 'tracked.env'), 'utf8'), 'A=1\n');
  // the agent's views say it arrived, and how long it is
  const r = readAnswers(qs, 'keys', { filter: 'all', peek: true });
  assert.match(r.text, /RESEND_API_KEY received \(\d+ characters\)/);
  assert.match(describeSet(qs, 'keys', { full: true }), /resend \[secret; answered\]/);
  const view = openProject(repo);
  const out = [r.text, JSON.stringify(r.data), news(view, { peek: true }).text, decisionsText(view), allText(path.join(repo, '.hitl')), allText(home)].join('\n');
  assert.ok(!out.includes(VALUE), 'the value is nowhere hitl writes or shows');
  assert.ok(!out.includes('re_second_value_123'));
  // and not in git
  assert.equal(git(repo, 'status', '--porcelain', '--', 'deploy'), '');
});

function request(port, p, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data, json: () => JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('the page API: the token is needed; the reply is a receipt; bad values are refused', async () => {
  const qs = new Questions(repo);
  qs.addQuestions('api', [{ id: 'tok', type: 'secret', question: 'Token?', secret: target('svc/fresh/.env', 'SERVICE_TOKEN', { minLength: 8 }) }]);
  const running = await start({ mode: 'solo', projects: () => [{ key: 'repo', root: repo }], port: 0, host: '127.0.0.1', token: 'sekret', settings });
  const port = running.port;
  const auth = { authorization: 'Bearer sekret' };
  const url = '/p/repo/api/q/api/secret';
  const replies = [];
  try {
    const noToken = await request(port, url, { method: 'POST', body: { id: 'tok', value: VALUE } });
    assert.equal(noToken.status, 401);
    const wrong = await request(port, url, { method: 'POST', headers: { authorization: 'Bearer nope' }, body: { id: 'tok', value: VALUE } });
    assert.equal(wrong.status, 401);
    assert.ok(!fs.existsSync(path.join(repo, 'svc')), 'nothing written without the token');
    const cross = await request(port, url, { method: 'POST', headers: { ...auth, origin: 'http://evil.example' }, body: { id: 'tok', value: VALUE } });
    assert.equal(cross.status, 403);
    const nl = await request(port, url, { method: 'POST', headers: auth, body: { id: 'tok', value: VALUE + '\nX=1' } });
    assert.equal(nl.status, 400);
    const big = await request(port, url, { method: 'POST', headers: auth, body: { id: 'tok', value: 'x'.repeat(9000) } });
    assert.equal(big.status, 400);
    assert.match(big.json().error, /too long/);
    const short = await request(port, url, { method: 'POST', headers: auth, body: { id: 'tok', value: 'abc' } });
    assert.equal(short.status, 400);
    const viaAnswer = await request(port, '/p/repo/api/q/api/answer', { method: 'POST', headers: auth, body: { id: 'tok', text: VALUE } });
    assert.equal(viaAnswer.status, 400);
    const ok = await request(port, url, { method: 'POST', headers: auth, body: { id: 'tok', value: VALUE } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json().answer.secret.name, 'SERVICE_TOKEN');
    const got = await request(port, '/p/repo/api/q/api', { headers: auth });
    assert.deepEqual(got.json().secretProblems, {});
    const hand = await request(port, '/p/repo/api/q/hand', { headers: auth });
    assert.match(hand.json().secretProblems.bad, /tracked by git/);
    // the env file is hidden from the file browser
    assert.equal((await request(port, '/p/repo/api/text?path=.env', { headers: auth })).status, 404);
    replies.push(...[noToken, wrong, cross, nl, big, short, viaAnswer, ok, got, hand].map((r) => r.body));
  } finally {
    await running.close();
  }
  assert.match(fs.readFileSync(path.join(repo, 'svc/fresh/.env'), 'utf8'), new RegExp(`^SERVICE_TOKEN=${VALUE}\\n$`));
  assert.deepEqual(fs.readdirSync(path.join(repo, 'svc/fresh')), ['.env'], 'a folder that was not there is made; no lock or temporary file is left');
  const out = [...replies, allText(path.join(repo, '.hitl')), allText(home)].join('\n');
  assert.ok(!out.includes(VALUE), 'no reply and nothing hitl keeps has the value');
});

function mcp(cwd) {
  const child = spawn(process.execPath, [cli, 'mcp'], { cwd, env: env(), stdio: ['pipe', 'pipe', 'inherit'] });
  const waiting = new Map();
  let buf = '';
  child.stdout.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const msg = JSON.parse(line);
      waiting.get(msg.id)?.(msg);
    }
  });
  let n = 0;
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = ++n;
      waiting.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const tool = async (name, args) => (await call('tools/call', { name, arguments: args })).result;
  const close = async () => {
    child.stdin.end();
    if (child.exitCode === null) await new Promise((r) => child.on('exit', r));
  };
  return { call, tool, close };
}

test('MCP and the CLI: a bad target is refused at once; what they print is the receipt, never the value', async () => {
  const m = mcp(repo);
  const seen = [];
  try {
    const bad = await m.tool('add_questions', { set: 'mcp-keys', questions: [{ id: 'k', type: 'secret', question: 'Key?', secret: target('tracked.env', 'K') }] });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /tracked by git/);
    const sneaky = await m.tool('add_questions', { set: 'mcp-keys', questions: [{ id: 'k', type: 'secret', question: 'Key?', secret: target('../outside/.env', 'K') }] });
    assert.equal(sneaky.isError, true);
    const added = await m.tool('add_questions', { set: 'mcp-keys', questions: [{ id: 'k', type: 'secret', question: 'Key?', secret: target('.secrets', 'OPENAI_API_KEY') }] });
    assert.match(added.content[0].text, /Added 1 question/);
    const schema = (await m.call('tools/list', {})).result.tools.find((t) => t.name === 'add_questions');
    assert.ok(JSON.stringify(schema).includes('"secret"'));
    new Questions(repo).answerSecret('mcp-keys', 'k', VALUE);
    for (const [name, args] of [
      ['news', { peek: true }],
      ['get_answers', { set: 'mcp-keys', filter: 'all' }],
      ['get_answers', { set: 'mcp-keys', filter: 'all', format: 'json' }],
      ['show_set', { set: 'mcp-keys', full: true }],
      ['status', {}],
      ['decisions', {}],
    ]) {
      const r = await m.tool(name, args);
      seen.push(r.content[0].text);
    }
  } finally {
    await m.close();
  }
  assert.match(seen[1], /OPENAI_API_KEY received \(\d+ characters\), written to \.secrets/);
  const ask = path.join(tmp, 'ask.json');
  fs.writeFileSync(ask, JSON.stringify([{ id: 'x', type: 'secret', question: 'Key?', secret: target('src/app.ts', 'X') }]));
  assert.throws(() => execFileSync(process.execPath, [cli, 'ask', 'cli-keys', '--file', ask], { cwd: repo, env: env(), stdio: 'pipe' }), (e) => /isn't a secrets file/.test(String(e.stderr)));
  for (const args of [['news', '--peek'], ['answers', 'mcp-keys', '--all', '--peek'], ['answers', 'mcp-keys', '--all', '--json', '--peek'], ['decisions'], ['validate', 'mcp-keys', 'keys']])
    seen.push(execFileSync(process.execPath, [cli, ...args], { cwd: repo, env: env(), encoding: 'utf8' }));
  const out = [...seen, allText(path.join(repo, '.hitl')), allText(home)].join('\n');
  assert.ok(!out.includes(VALUE));
  assert.equal(fs.readFileSync(path.join(repo, '.secrets'), 'utf8'), `OPENAI_API_KEY=${VALUE}\n`);
});
