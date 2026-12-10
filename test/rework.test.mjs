// Rework: instead of answering, the owner asks the agent to change a question (more detail, less detail, split it,
// more options) or the whole set; the agent changes it in the same set and it comes back to be answered.
// Runs against the built dist/ (npm test builds first).
import { test as nodeTest, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const test = (name, fn) => nodeTest(name, { timeout: 60_000 }, fn);

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'hitl-rw-')));
process.env.HITL_HOME = path.join(tmp, 'home');
delete process.env.HITL_CONFIG;

const { summarise, isDone, reworkPending, reworked, checkAnswer, normalise } = await import('../dist/q/model.js');
const { Questions } = await import('../dist/q/store.js');
const { readAnswers, waitFor } = await import('../dist/q/agent.js');
const { decisions } = await import('../dist/agent.js');

const root = path.join(tmp, 'p');
let qs;
before(() => {
  fs.mkdirSync(root);
  qs = new Questions(root);
  qs.addQuestions('plan', [
    { id: 'db', question: 'Which database?', options: ['Postgres', 'SQLite'] },
    { id: 'name', question: 'What should it be called?', type: 'text' },
    { id: 'auth', question: 'How do people sign in, and who can see what?', options: ['Passwords', 'Magic links'] },
  ], undefined, { title: 'The plan' });
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const q = (id) => qs.load('plan').set.sections.flatMap((s) => s.questions).find((x) => x.id === id);

test('a rework is checked: a known kind, and more options only where there are options', () => {
  const set = normalise('x', { questions: [{ id: 'a', question: 'A?', options: ['x', 'y'] }, { id: 'b', question: 'B?', type: 'text' }] }).set;
  const [a, b] = set.sections[0].questions;
  assert.equal(checkAnswer(a, { status: 'rework', rework: 'expand' }).ok, true);
  assert.equal(checkAnswer(a, { status: 'rework', rework: 'bigger' }).ok, false);
  assert.equal(checkAnswer(a, { status: 'rework', rework: 'options', note: 'add MySQL' }).ok, true);
  assert.equal(checkAnswer(b, { status: 'rework', rework: 'options' }).ok, false);
  assert.equal(checkAnswer(b, { status: 'rework', rework: 'condense' }).ok, true);
});

test('asking for more detail: the owner is done until the agent changes it, then it reopens', () => {
  qs.answer('plan', 'db', { status: 'rework', rework: 'expand', note: 'what does each cost to run?' });
  let s = qs.summary('plan');
  assert.equal(s.reworking, 1);
  assert.equal(s.toAnswer, 2, 'waiting on the agent, not the owner');
  assert.ok(reworkPending(q('db'), qs.answers('plan').answers.db));

  // the agent reads how to do it
  const news = readAnswers(qs, 'plan', { filter: 'new' }).text;
  assert.match(news, /db \(Which database\?\): \(change the question first: more detail\) — note: "what does each cost to run\?"/);
  assert.match(news, /do: rewrite it with more detail.*update_question "db"/);
  assert.match(readAnswers(qs, 'plan', { filter: 'rework', peek: true }).text, /db/);
  // not a decision
  assert.ok(!decisions({ questions: qs, reviews: { ids: () => [] } }).decisions.some((d) => d.id === 'db'));

  // the agent changes it in the same set
  qs.updateQuestion('plan', 'db', { why: 'Postgres costs about $15/month hosted; SQLite is free and lives in a file.' });
  s = qs.summary('plan');
  assert.equal(s.reworking, 0);
  assert.equal(s.toAnswer, 3, 'back to the owner');
  const a = qs.answers('plan').answers.db;
  assert.ok(reworked(q('db'), a));
  assert.ok(!isDone(a, q('db')));
  assert.equal(readAnswers(qs, 'plan', { filter: 'rework', peek: true }).text.includes('- db'), false);
  assert.match(readAnswers(qs, 'plan', { filter: 'open', peek: true }).text, /- db/);

  // and the owner answers the new version
  qs.answer('plan', 'db', { picked: ['postgres'] });
  assert.equal(qs.summary('plan').toAnswer, 2);
});

test('splitting a question: the agent adds the parts before it and removes it', () => {
  qs.answer('plan', 'auth', { status: 'rework', rework: 'split' });
  assert.match(readAnswers(qs, 'plan', { filter: 'new' }).text, /add_questions with before "auth", then remove_questions \["auth"\]/);
  qs.addQuestions('plan', [{ id: 'signin', question: 'How do people sign in?', options: ['Passwords', 'Magic links'] }, { id: 'roles', question: 'Who can see what?', type: 'text' }], undefined, { before: 'auth' });
  qs.removeQuestions('plan', ['auth']);
  const ids = qs.load('plan').set.sections.flatMap((s) => s.questions).map((x) => x.id);
  assert.deepEqual(ids, ['db', 'name', 'signin', 'roles']);
  const s = qs.summary('plan');
  assert.equal(s.reworking, 0);
  assert.equal(s.toAnswer, 3);
});

test('a waiting agent wakes when the owner asks for a rework', async () => {
  const woke = waitFor(qs, 'plan', { until: 'all', pollMs: 50, timeoutMs: 5000 });
  qs.answer('plan', 'name', { status: 'rework', rework: 'condense' });
  qs.answer('plan', 'signin', { picked: ['passwords'] });
  qs.answer('plan', 'roles', { text: 'Admins see all' });
  assert.equal(await woke, true);
});

test('the whole set: a message asking for less detail everywhere', () => {
  qs.message('plan', '', 'owner', 'too wordy', '', 'condense');
  const text = readAnswers(qs, 'plan', { filter: 'new' }).text;
  assert.match(text, /owner asks for the whole set: less detail — do: rewrite the open questions shorter/);
  assert.match(text, /owner adds: "too wordy"/);
  assert.throws(() => qs.message('plan', '', 'owner', '', '', 'bigger'));
  assert.throws(() => qs.message('plan', 'db', 'owner', '', '', 'condense'));
  // no note is fine
  qs.message('plan', '', 'owner', '', '', 'expand');
  assert.equal(summarise(qs.load('plan').set, qs.answers('plan')).unreadMessages, 1);
});
