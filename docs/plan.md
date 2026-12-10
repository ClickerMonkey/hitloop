# hitl — Human In The Loop: the plan

One tool where an AI agent and its human meet: the agent **asks** (questions), **shows** (things to look at),
and **asks for review** (approve or change); the human **answers, reviews, marks up and explores** the project's files,
on any device, and sends **notes** back. Everything the human says lands in one feed the agent reads a little at a time.

It covers browsing a project (search, git, notes on files), question sets answered on a phone (MCP + CLI), showings
and reviews.

## Decisions (Phil, 2026-11-14)

- Name: `hitl` on npm. The repo and README say plainly: **Human In The Loop**.
- Full file browsing (search, git, notes) and full question sets, with text inputs that grow and wrap (no long
  single-line boxes).
- Explicit "review this": the agent shows things and asks for a verdict.
- Works well on phones, tablets and desktops. A more cohesive UX than the two tools side by side.
- File viewing performance is handled (big files, big folders).
- Requests are each their own file (one per question set, showing or review), so one agent's request never clears
  another's.
- In: (1) one inbox, (2) one feedback stream, (3) notes from the human to the agent (with photos), (4) approval gates,
  (5) snapshots, (6) swipe review, (7) before/after, (8) performance, (9) a decision log, (11) who's asking,
  push notifications to the phone.
- (12) Claude Code hooks are an option the user turns on (`hitl init --hook`, `--stop-hook`), not the default.

## Decisions: the machine dashboard (Phil, 2026-11-19)

Phil's request: "Update hitloop project to have a master dashboard for the machine. Showing anything node can get its
hands on, stored in local round robin databases. Like system memory, CPU, etc. also a view of all the Claude agents
running on the machine or something if they exist. Some cool stats from those transcript files around tokens etc. a
master dashboard with tons of cool graphs on everything available to us. Also different tool call occurrences and
durations or something. Whatever we can get for free that's the ultimate view into what's going on. Because Claude
hides workflows and subagent info sometimes it's painful. All of this should be something that is optin and they can
turn it off temporarily if they want."

His answers (question set `machine-dashboard`):

- Where: a Machine page in the hitl hub.
- On and off: off until you turn it on in Settings; a Pause button for 1 h / until restart / until I resume.
- System graphs: top processes, and total CPU/RAM of all claude and node processes; GPU %, VRAM, temperature
  (nvidia-smi); network up/down per adapter; disk free per drive + read/write speed; memory used / free; CPU total and
  per core.
- Claude views: live sessions (name, folder, busy/idle, how long, CPU/RAM of its process); tokens over time (input,
  output, thinking, cache read/write, by model and by project); tool calls (count, median and slowest durations,
  errors, per tool); agent tree (a session's subagents and workflows, nested, with tokens, tool calls, time and status);
  workflow runs (phases, agent count, duration, tokens, script, final result); estimated cost (API list prices ×
  tokens), clearly marked as an estimate; cache hit rate and context size per turn; activity heatmap (hours × days).
- History: the last 30 days, then keep going.
- Storage: round-robin ring files for time series + a small JSON index per session for the agent tree.
- Sampling: every 5 seconds, every 1 s while the page is open.
- Hooks for live tool timing: no, transcripts are enough. OpenTelemetry: not now; maybe later.
- Phone too: cards stack, graphs scroll sideways.

Built in `src/machine/` (rrd.ts, system.ts, claude.ts, prices.ts, index.ts) and `client/src/machine/`.

Added 2026-11-19 (Phil): workflows fold and stay folded (localStorage `hitl:machine-fold`; finished ones fold by default), the
newest first; click any agent or the main conversation to read it (messages, thinking, tool calls with results and
durations, every picture it read) at `#/machine/s/<session>/c` and `/a/<agent>`, backed by `api/machine/transcript` and
`api/machine/transcript-image`.

## Decisions: notifications and https (Phil, 2026-11-20)

Phil's requests:

- "For the hitloop project how can we get it to work with https so we can get push notifications?" then "Assume no
  tailscale, just localhost or localip", and on the options: "Let's do option A so localip and localhost can server
  https so whether I'm using it on my machine only or for a phone I can get push notifications. Let's add push
  notifications for all the things AI can do with options to toggle it. Also for machine mode, maybe when certain
  thresholds are met absolutely or within a timeframe for any of the metrics we track we could get notifications."
- "Lets remove all traces of ntfy - I don't want that anymore"
- "Also remove references to questionme and folderview from the project" (the import command and .folderviewignore went too)
- "lets also add slack integration support - so user could supply slackwebhook for notifications"

Built:

- **https** (`src/hub/tls.ts`): hitl's own certificate authority (P-256, ten years, name-constrained to private
  addresses, localhost and this computer's name) issues the hub a certificate for every local address, made again when
  an address changes. One port answers both http and https (the first byte of a connection says which); `https` in
  config.json (`hitl https on|off`, or the page) turns it on with no restart. The CA is downloadable at `hitl-ca.crt`;
  the page walks Android, iPhone and other computers through installing it and checks whether a device trusts it.
- **Web Push** (`src/hub/webpush.ts`): VAPID (RFC 8292) and aes128gcm (RFC 8291) by hand, no dependencies; keys and
  devices in `~/.config/hitl/push.json`; `client/sw.js` shows them and opens the page at the right place.
- **Events** (`EVENTS` in `src/hub/notify.ts`), each on or off: questions, approvals, reviews, showings, replies (on);
  acks, resolved notes, edits (off); a Claude Code session finished, a workflow finished (off; need the dashboard);
  machine alerts (on). ntfy removed; a webhook stays.
- **Slack**: an incoming webhook (`notify.slack`, only hooks.slack.com accepted), set on the page or with
  `hitl notify slack <url>`; each notification is a Block Kit message (bold title, details, an "Open in hitl" button).
- **Machine alerts** (`src/machine/alerts.ts`): rules on any level (held N minutes, 0 = at once) or any total over a
  window, with a cooldown; in config.json `machine.alerts`, edited on the Notifications page (`#/notify`).

## Shape

```
<project>/.hitl/
  questions/<set>.json     question sets                                agent writes
  shows/<id>.json          showings and review requests                 agent writes
  approvals/<id>.json      approval gates (one question, yes/no)        agent writes
  answers/<id>.json        everything the human said about one request  hitl writes
  answers/<id>.md          the same, readable                           hitl writes
  notes.json               notes from the human: on files, lines,       hitl writes
                           picture areas, or free-standing, with photos
  media/                   pictures the agent passed as data, photos the human attached, marked-up copies
  NEWS.md                  what's new for the agent, readable
```

- **One hub** (`npx hitloop`) serves every project on one port (4199), with a token, on the LAN and Tailscale.
- **The page**: an Inbox across projects ("waiting on you"); each project has Files, Questions,
  Reviews (showings), Notes, Changes, Decisions. One look (one set of design tokens), one top bar, one settings
  panel.
- **The agent**: one MCP server (`hitl mcp`) and a CLI with the same verbs: `ask`, `show`, `review`, `approve`,
  `news`, `wait`, `reply`, `ack`/`resolve`, `decisions`, `link`. `hitl news` is one stream across every request.
- **Who's asking**: every request records `from` (the agent's session name, the git branch, or what it passes).
- **Notifications**: Web Push straight from the hub (https built in for phones) or a webhook, batched, for new questions, reviews, approvals and replies (see Decisions: notifications).

## Phases

1. Skeleton: repo, package, build, the hub serving each project's files under `p/<key>/`.
2. Questions: the store, API, pages and MCP tools.
3. Shows and reviews: the format, the page (items, verdicts, line comments, picture marks, swipe), the tools.
4. Notes, approvals, the news stream, wait, decisions, who's asking.
5. One page: the inbox, project home, shared top bar and settings; inputs that grow; phone, tablet and desktop passes.
6. Performance: windowed code view, highlighting off the main thread, cached listings.
7. Hooks (optional), notifications, README, screenshots, tests, release workflow.

## Decisions: comment on a selection (Phil, 2026-11-24)

Phil's request: "Update hitloop so when doing reviews or anything that has any sort of review notes or anything when I
select text on the screen I can comment on the selected text and it's applied to the notes of that object or global
item. The selected text is shown maybe the line from what file and the comment I had."

Built (`client/src/selcomment.js`, one resolver per page): selecting text shows a **Comment** button by the selection
(below it on phones, under the system's copy menu); it opens a composer showing the selection and where it is.

- Review: a comment on the item the text is in, with the file and lines when it's in code or a diff (`selected: true`,
  `quote` = the selection); outside every item, on the whole review; inside a comment's thread, a reply quoting it.
- Question set: a message on the question's thread with `quote`; outside every question, on the new thread on the whole
  set (`threads[""]`; agents reply with `reply` set alone, or `hitl reply <set> - <message>`).
- Files: a note on the open file with its lines when in code (`quote` = the selection, `selected: true`).
- Notes (in a file or on the Notes page): a reply quoting the selection.
- The agent sees `selected text: "…"` (reviews, notes) and `owner selected: "…"` (questions) in news.

## Decisions: fold attached files (Phil, 2026-12-01)

Phil's request: "Update hit loop so that if a question is posted and a file is attached, that I can collapse the file
because it's attaching massive files that I have to scroll past, and then publish the changes."

Built (`client/src/q/blocks.js` `fileBlock`): a file block's header is a fold toggle (chevron, icon, name); a separate
button on the right opens it full size. `collapsed: true` starts it folded; the owner's choice is remembered per file
(and lines) in the browser and wins over `collapsed`. A folded file isn't fetched until it's unfolded.

## Decisions: secrets from the phone (Phil, 2026-12-02)

Phil's need: give an agent API keys from his phone, securely, while away from the computer. The design he approved:

- A question `type: "secret"` with `secret: { file, name }` (file relative to the project, e.g.
  `fnloom-site/deploy/.secrets.env`, name e.g. `RESEND_API_KEY`), optional `minLength` / `pattern` hints (`^re_`).
- The page: a masked one-line box (show/hide, paste-friendly, autocomplete off) and a note that the value goes straight
  into that file and is never stored in hitl or shown to the agent.
- The hub writes `NAME=value` (replaces a NAME line, else appends; other lines kept; a new file 0600; temp + rename).
  The value is never in `.hitl/answers`, logs, news, the decision log, notifications, MCP/CLI output or git; the answer
  keeps only a receipt (length, time, the first 8 hex characters of its SHA-256, for "same value?" checks only). Agents
  see `RESEND_API_KEY received (36 characters)`.
- Safety: the target is inside the project (no `..`, no absolute path, no symlink out), named like a secrets file
  (`.env`, `.env.*`, `*.env`, `.secrets*`) and, in a git repository, ignored and not tracked; checked when the question
  is made and again when the value is sent. The hub token is required; at most 8 KB; no line breaks.
- Replace works ("Received <date> · replace"); clearing isn't needed.

Built: `src/q/secret.ts` (target checks, the writer, the receipt), `Questions.answerSecret` and `secretProblems`,
`POST p/<key>/api/q/<set>/secret`, the card in `client/src/q/question.js` (`secretInput`), `test/secrets.test.mjs`.

## Decisions: worktrees (Phil, 2026-12-08)

Phil's request: "Update hitloop to better support worktrees. They could be anywhere but if there was some way to fully
support them anywhere in the viewable filesystem that would be great so people can see what files have changed, what the
branch is - etc"

Built:

- **Finding them** (`src/fs/worktrees.ts`, `src/hub/worktrees.ts`): for every served project, the repository is found by
  reading `.git` files upward (no git process); `git worktree list --porcelain` runs only when the repository's
  `worktrees/` folder or a worktree's HEAD changes (checked every 4 s). Every worktree not already a project is served as
  one, keyed `<project>~<folder>`, named `<project> › <branch>`, not written to projects.json (it comes and goes with
  the worktree). The group's home is the main checkout when it's served, else the repository's first project.
- **Per project** (`worktree` in `api/info` and each project's overview): parent, branch, path, main, found, locked.
  `p/<key>/api/worktrees` lists the repository's worktrees with each one's state (staged / unstaged / new / conflicts,
  last commit, upstream ahead/behind, ahead/behind the base branch), cached 4 s.
- **vs main** (`Git.compare`, `p/<key>/api/git/compare` and `compare-diff`): the base is origin/HEAD's branch, else the
  main worktree's branch, else main/master (local names first); merge-base → commits (up to 100) and every file that
  differs from the merge-base in the working tree, plus untracked files. Changes view tab `?m=branch`.
- **The page** (`client/src/worktrees.js`): branch chips under a project's card in the inbox, worktrees indented in the
  project picker, a branch line under the project's title, a Worktrees list on its home, a Branch tile for worktrees.
- A worktree nested in a project's folder is kept out of that project's git changes.
- Notifications cover requests in found worktrees too (the CLI's notifier looks them up).
- Not changed: requests made inside a worktree still live in its own `.hitl` (their file paths are the worktree's).

## Decisions: rework questions (Phil, 2026-12-09)

Phil's request: "Let's also add quick options to questions like:
expand (more detail) or condense (less detail) or split or more options with an optional note. This should result in the question being updated or new ones etc - so the same set of questions should be reused until it's at the level of detail the user likes"

Built:

- **An answer status `rework`** with `rework: expand | condense | split | options` and the note in `note`
  (`REWORKS`, `REWORK_TEXT`, `reworkHow` in `src/q/model.ts`). More options only for single, multi and rank.
- **Who it waits on**: a rework's `rev` is the question's `look` (a fingerprint of everything shown: why, content,
  labels, …, not only what `rev` covers), so any change the agent makes ends it. While the look is the same it counts as
  done for the owner (`reworkPending`, summary `reworking`); once the question changes it's open again (`reworked`,
  not `isStale`), and answering replaces it. `isDone(a, q)` takes the question for this.
- **The agent**: news and `get_answers` show `(change the question first: more detail) — note: "…"` and a `do:` line
  (update_question, or add_questions before + remove_questions to split); filter `rework` (CLI `--rework`); the summary
  line counts them; the MCP instructions say to keep reworking in the same set. Waits (`all`, `ids`, `blocking`) wake
  on a rework.
- **The whole set**: a message on the set's thread with `rework` (the body is an optional note); the agent reads
  `owner asks for the whole set: less detail — do: …`.
- **The page**: a Rework button on each card opens the four choices and a note; a pending one shows "Waiting for the
  agent" with Cancel; a changed one "Changed as you asked" with the request and the agent's ack note. A "Rework asked"
  filter; "Rework the whole set" under the set; counts say "N being reworked" (set header, inbox).

## Decisions: Watch (Phil, 2026-12-10)

Phil's request: "Let's add new "Watch" functionality where when you select a project you can select a Watch page which does a file system watching bit of logic and presents a stream of the files being changed and the diff if it's an existing file. The page when you come to it should show changes uncommitted but ordered by the last modified tms of the file so it feels like it kept track of the stream. The diff of course I imagine can only be relative to what was committed last. Also have ability to comment on it or highlight lines etc like you have in normal changes view. Deletes should show up red, added green (and collapsed by default) etc. This is to watch the agent work!"

Built:

- **`p/<key>/api/git/watch`**: the uncommitted changes (git status, as Changes) each with `mtime` (a deleted file: its
  nearest folder's), newest first; it keeps the project's file watcher on, which already marks git's state stale on
  every save.
- **The page** is a files-view mode, `#/p/<key>/files/?m=watch` (a Watch tab with the eye, and a tile on the project's
  home), so line comments, ranges, file comments and threads are the Changes view's own (`client/src/watch.js`).
  Each live change event updates the stream in place: new files arrive, a file saved again moves to the top and
  flashes, files that are committed or reverted leave, and a commit made while watching is a marker with its hash,
  message and file count. Times keep up ("just now", "2 min ago").
- Modified files are amber and open; new files green, deleted red, both folded at first (your open/closed choice per
  file is remembered for the tab's life). Pictures show before and now. The newest 60 files, then "Show all".
- A diff isn't redrawn under a note being written; it catches up after.
- On a narrower desktop the files view's tabs you're not on show only their icon, so the project's name keeps room.
