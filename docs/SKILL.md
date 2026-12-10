---
name: hitl
description: Human In The Loop. Use hitl to put things in front of the user on their phone or computer instead of asking in chat - more than about 4 questions, anything to look at or review (files, diffs, screenshots, mockups), or a yes/no before something risky (deploy, delete, spend, send) - and to read what they said back (answers, verdicts, comments on lines and pictures, notes on files). Also when the user mentions hitl, approvals, reviewing on their phone, or "ask me there".
---

# hitl: Human In The Loop

hitl (Human In The Loop; npm package `hitloop`, command `hitl`) gives the user one inbox, on their phone or computer, for everything an agent
needs from them. What they say is saved in the project under `.hitl/` and read back a little at a time. Prefer the
hitl MCP tools when they are loaded (`news`, `show`, `approve`, `add_questions`, `wait`, …); otherwise use the CLI,
which does the same. `npx hitloop --help` lists every command and option: check it instead of guessing flags.

## When to use it

- **More than about 4 questions**, or questions that need thought or pictures → a question set.
- **Something to look at or review** (files, a diff, screenshots, a mockup, a plan) → a review.
- **A yes or no before something risky or hard to undo** (deploy, delete data, spend money, send a message) → an
  approval. Never do the risky thing until it says APPROVED.
- **Something to tell them that needs no form** (it's done, you're stuck, a heads-up) → a message (`send_message`,
  or `npx hitloop message`). It reaches their phone; their replies come back in news.
- **Before asking something that may have been decided already** → check the decisions.

## Setup (once per project)

```sh
npx hitloop init            # .hitl/, the MCP server for Claude Code, a note in CLAUDE.md
npx hitloop                 # start the page (the hub); prints links for the user's phone
```

## Asking questions

MCP `add_questions` (set, title, questions), or write `.hitl/questions/<set>.json` (`npx hitloop schema questions`), or:

```sh
npx hitloop ask <set> --file questions.json --title "Login: first plan"
```

Each question: a stable `id`, a short `question`, `options` (each with a `description`), one marked
`recommended: true`, and `why` it matters. Mark what you can't go on without `"blocking": true`. Follow-up questions
start `"hidden": true` and an option `"shows": ["their-id"]`. Show files, code, diffs, diagrams and HTML mockups as
`content` blocks rather than long prose.

### When they ask you to rework a question

Instead of answering, the user can ask for a question to change first: **more detail**, **less detail**, **split it**
into smaller questions, or **more options**, with an optional note; or the same for **the whole set**. `news` (and
`get_answers` with filter `rework`) shows each one with how to do it. Change it in the same set, keeping ids where you
can: `update_question` for more or less detail and more options (a longer `why`, `content` blocks, clearer
option descriptions count); to split, `add_questions` with `before: "<id>"` and then `remove_questions`. The changed
question goes back to the user; `ack` it with what you changed. Keep going until the detail is how they like it, and
write the next sets that way.

### Secrets (API keys, tokens, passwords)

Never ask for a secret in chat, in a `text` question or in a message, and never put one in a question,
`recommended` or `content`. Ask with `"type": "secret"` and say where it goes:

```json
{ "id": "resend-key", "type": "secret", "question": "Your Resend API key?", "why": "The contact form sends mail with it.",
  "secret": { "file": "deploy/.secrets.env", "name": "RESEND_API_KEY", "pattern": "^re_" } }
```

- `file` is relative to the project, named `.env`, `.env.*`, `*.env` or `.secrets*`, and must be ignored by git
  (add it to `.gitignore` first). Anything else is refused when you add the question.
- The user pastes it on their phone; the hub writes `NAME=value` into that file. You never see the value: news and
  `get_answers` say `RESEND_API_KEY received (36 characters), written to deploy/.secrets.env`. That receipt is all
  there is. Its `fingerprint` (8 hex characters) only tells you whether a later answer is the same value.
- To use it, have your code or script read the file (e.g. `dotenv`, `source`, `--env-file`). Don't print it, echo it,
  log it, commit it, or read the file back into the conversation.
- `minLength` and `pattern` are hints checked on the phone and the hub before the value is written.

## Showing things for review

```sh
npx hitloop show src/login.tsx screens/login.png --mode review --title "Login, round 2" --intro "What I changed and why"
git diff | npx hitloop show - --mode review --title "The change"
```

MCP `show` takes `items`, each one of: `file` (with `lines: "10-40"`, or `against: "main"` for its changes since),
`code` (+ `lang`, `name`), `text`, `md`, `json`, `diff`, `image` (path, https URL or data URL), `mermaid`, `html`
(sandboxed mockup), `link`. Add `title`, `note` (what to look at), `ask` (the question for this item) and `before` (an
earlier picture or text, for a before/after view). `mode: "review"` asks a verdict per item; `"show"` is just to
look. Every call makes its own review; it never replaces another's. Add to one with `to: "<review id>"`.

## Asking for approval

```sh
npx hitloop approve "Deploy 2.4.0 to production?" --details "Restarts the API (~20 s of 503s). Undo: deploy rollback 2.3.9" --timeout 30m
# exit 0: approved, 1: refused or changes asked for, 2: no answer yet
```

MCP `approve` (question, details, items) waits up to 15 minutes and returns APPROVED, REFUSED or NOT YET with the
user's note.

## Sending a message

```sh
npx hitloop message "Done: the login flow works, try it on your phone"
npx hitloop message "Stuck: this needs an API key" --path src/api.ts --lines 12-20
```

MCP `send_message` (message, path, line, end_line). It goes on their Notes page and notifies them. Their replies come
back in news; resolve it (`npx hitloop resolve <id>`) once it's settled.

## Giving the link, then waiting

Send the user the link the tool or command prints (`npx hitloop url [id]` prints it again). Keep working on whatever
doesn't depend on the answer. To wait, run in the background (it exits, waking you, when the user has said something):

```sh
npx hitloop wait --any                 # anything new
npx hitloop wait --done <review|set>   # they've finished a review, answered an approval, or answered a whole set
npx hitloop wait --blocking <set>      # the blocking questions are answered
```

## Reading what they said

```sh
npx hitloop news           # everything new since you last read, across every request and note (marks it read)
npx hitloop feedback <review> --all
npx hitloop answers <set> --open
npx hitloop notes --open   # notes the user wrote on files, lines, picture areas, or about anything
npx hitloop decisions auth # what they decided before about "auth"
```

MCP: `news`, `get_feedback`, `get_answers`, `notes`, `decisions`.

Then close the loop, so the user sees it was handled:

```sh
npx hitloop ack <set|review> <id…> --note "Done in src/login.tsx"         # answers and verdicts
npx hitloop resolve [<review>] <comment-or-note id…> --note "Fixed: …"     # comments (c12) and notes
npx hitloop reply <review> c12 "Because the API bills per call."
```

Put the user's words into docs and plans word for word. Say who's asking with `from` (MCP) or `--from` (CLI): your
session's name or the branch.

## Where things live

`.hitl/questions/`, `.hitl/reviews/` (the agent writes these), `.hitl/answers/` and `.hitl/notes/` (hitl writes these,
with readable `.md` copies), `.hitl/media/` (pictures, snapshots, photos). Formats: `npx hitloop schema questions|reviews`.

In a git worktree, `.hitl` lives in the worktree and goes with it when the worktree is removed: inside one, point at the
main checkout instead (`hitl -C <main checkout> …`, or MCP's `folder`), so the request lands where the user keeps theirs.
