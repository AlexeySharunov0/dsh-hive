# Hive for DeepSeek Harness

Hive turns several independent agents into a team that shares one workspace. Every
member keeps its own model, session, context, permissions, Skills and MCP servers,
so a planner can run on a strong model while implementation runs on a cheaper one.

Unlike a subagent tree, members are **not** children of the Leader. They are root
agents with their own identity and context; the team provides the coordination
layer: a task board, a durable mailbox and a shared working directory.

## Why a team instead of one agent

| Concern | Single agent | Hive |
| --- | --- | --- |
| Model | One model pays for every step | Each role can use a different model |
| Context | Planning, code and review pile up together | Each member has its own context window |
| Tools | One broad catalog for everything | Per-role Skills and MCP servers |
| Permissions | One policy for the whole session | Reviewers can stay read-only |
| Cost | Every step uses the most expensive model | Routine work goes to a small model |

## What is inside

- **Independent members.** Each member is a real Harness session with its own provider,
  model, reasoning mode, permission preset, Skills and MCP servers.
- **Shared task board.** Tasks have owners, dependencies, file scopes and an optional
  approval gate. Tasks waiting for a dependency are released automatically.
- **Team memory.** `.dsh-hive/memory.md` is added to every member prompt, so decisions
  and conventions survive a reset.
- **Workbench.** Member conversations side by side, plus an inspector with tasks,
  timeline, token usage, the shared memory and health checks.
- **Workspace panel.** Browse and search files, preview text files and review Git
  diffs without leaving the workbench.
- **Model fallback.** An assistant can name a second provider/model; when the primary
  one cannot be resolved in the current profile, members start on the fallback.
- **Live alerts.** A counter in the sidebar entry, a warning dot on tabs, the window title
  and optional desktop notifications when a member needs an answer.
- **Templates.** Development, review, docs and research teams are two clicks away.
- **Portable teams.** Export a team to JSON and import it on another machine.
- **English, Chinese and Russian UI** with a per-browser switch.

## Requirements

- Node.js `22.19.0+` or `24+`
- DeepSeek Harness `0.2.x` (installed automatically through `npx`)
- `pnpm` on `PATH`; `npm start` installs it when missing

## Run with one command

```bash
git clone -b main https://github.com/AlexeySharunov0/dsh-hive.git
cd dsh-hive
npm start
```

`npm start` checks Node, installs `pnpm` if needed, installs dependencies, builds
and packs the plugin, registers it in the Harness `web` profile, and starts Harness.
Open the printed address (normally <http://127.0.0.1:3080/>).

Useful flags:

```bash
npm start -- --no-serve            # only install and register the plugin
npm start -- --profile desktop     # register in the Desktop profile instead
```

### Where to click

After `npm start` prints the URL:

1. Open it. The `?token=…` part is required, otherwise Harness answers 401.
2. Click **Hive** in the sidebar footer, directly above **Settings**. The entry
   shows a counter when a member waits for you. If the sidebar is collapsed it is
   the round icon next to the settings gear.
3. In the workbench press `+` in the team list, choose a template, pick a provider,
   a model and a workspace, then press **Create and start**.
4. The team opens as columns. Type the goal into the Leader column and press Enter.
   Tasks, timeline, usage, memory and health are in the bottom inspector; files and
   Git diffs are in the right panel.

### Desktop

```bash
npm start -- --profile desktop
```

The `desktop` profile is owned by the Electron application: the plain `dsh` CLI
refuses to manage it, so the launcher calls the CLI that ships inside the app.
Quit DeepSeek Harness Desktop completely (`Cmd+Q`) and reopen it to load Hive;
restarting also ends the current chat session. The same sidebar entry and
**Settings → Hive** appear there.

### Manual install

If you prefer to run the steps yourself:

```bash
npm install
npm pack
npx @deepseek-ai/dsh plugin --profile web add ./dsh-hive-0.2.2.tgz
npx @deepseek-ai/dsh web
```

The package is not published to npm yet, so use the packed tarball rather than
`dsh plugin add dsh-hive`.

### Uninstall

```bash
npx @deepseek-ai/dsh plugin --profile web remove dsh-hive
```

Removing the plugin never touches your workspaces.

## Quick start

1. Open **Settings → Hive** and check the health panel: provider, models and Agent
   Presets must be reachable.
2. Click **Hive** in the sidebar footer, press `+`, and pick a template.
3. Choose a provider, a model and a workspace. Hive creates the assistants, the team
   and the first sessions.
4. Describe the goal to the Leader. It splits the work and assigns members.
5. Watch progress in the workbench and the task board. Approve gated tasks when asked.

## Workbench tour

- **Team list** collapses with the chevron next to the title; the choice is remembered.
- **Member tabs** toggle columns; the layout is remembered per team.
- **Composer**: only the Leader has a permanent one. Members expose a compact
  **Message** row when direct chat is allowed. `/` inserts a Skill, `@` mentions a
  workspace file, the paperclip uploads a file, and the buttons insert a template or
  open model settings (permission and thinking mode).
- **Permission and thinking mode** apply to the selected member from the next turn.
- **Inspector** (bottom): tasks, timeline, usage, memory and health. Drag its top
  edge to resize; the height is remembered. Tasks under review stay in progress and
  can be cancelled there by the user.
- **Workspace** (right): file tree, search, preview, Git changes and diffs.

## Chatting in the normal Harness chat

Press **Open leader chat** in the workbench header (or the ↗ button on any member
column) to leave the overlay and continue the conversation in the ordinary Harness
chat. Member Sessions are attached to the team workspace, so they also appear in the
sidebar under that workspace. While the Hive overlay is closed, approvals and
questions are answered by the native chat instead of the workbench cards.

## Tasks, gates and dependencies

Members use the `team_*` tools; you can also create tasks from the inspector.
A task can depend on other tasks (it waits until they complete), and can be created
behind a gate: it stays blocked until you press **Approve**. Rejecting cancels it.
Once approved, a gated task joins the normal dependency flow. If a dependency fails
or is cancelled, its waiting dependants are cancelled explicitly with a warning
instead of hanging in `blocked`; a task cannot be started or completed while its
dependencies are unfinished.

### Adversarial review

Every team turns a reported result into a bounded dispute when it has an
independent critic and judge; a team with no second member completes normally.
The rules are the same for template and custom teams, and existing teams pick
them up without migration:

1. the leader moves the task to `review` and wakes the critics (in the template,
   the Reviewer);
2. critics call `team_challenge` with quoted evidence and a severity, independently
   of each other; an empty "looks fine" needs an explicit no-findings review;
3. the author answers every block/change finding with `team_rebut` - accept, amend
   or rebut with a new fact;
4. the independent judge (the leader, or a reviewer when the leader authored the
   task) decides every block with `team_verdict`: accept, accept-with-changes or
   reject.

Two rounds maximum. An unresolved block after the last round, a missing judge or a
cancelled task escalates or withdraws the dispute; the task cannot be completed
while the dispute is open.

The role rules are enforced, not just suggested:

- after a `reject` or `accept-with-changes` verdict, the author's next submission
  opens a fresh review instead of completing;
- while a dispute is open, only the leader or the user may cancel or fail the
  task; the author cannot;
- the appointed critic is downgraded to the read-only permission preset for the
  duration of the dispute, even when its assistant has workspace-write, and the
  original preset returns when the dispute ends. A leader is expected to delegate: prompts for every team forbid taking an
implementation task itself while another member is available. If a team has no
eligible critic or judge, tasks keep the ordinary completion flow.

### Recovering a stuck team

**Detach sessions** disposes stale handles, gives the members fresh session ids and
immediately starts them again with their open tasks resumed. If activation fails the
team stays in `error`, where **Start team** retries without detaching again.

## Shared memory

`.dsh-hive/memory.md` is loaded when a team starts and injected into every member
prompt (up to 16 KB). Edit it in the inspector; keep it to stable decisions,
conventions and known traps, not one-off tasks.

## Health checks

**Settings → Hive → Run checks** reports models, Agent Presets, workspaces, watchers,
Node version, and storage counts. **Copy report** puts the JSON on the clipboard for
bug reports.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build
npm run check   # guard + typecheck + tests + build
```

The plugin bundles the server entry with `tsdown` and wraps the client bundle in the
module factory the Harness Web shell expects. Design tokens are the `--dsw-*`
variables; do not add a separate color system.

## Architecture

```text
client (React)  ──POST /dsh-hive/api──▶  transport (zod-validated switch)
      ▲                                          │
      │ SSE /dsh-hive/events                     ▼
      └──────────────  HiveService ────▶ workspace (files, git, watcher)
                            │
                            ▼
                        TeamRuntime ──▶ Harness agents (one per member)
```

- `src/domain` — Zod schemas, types, error codes, team templates.
- `src/storage` — two storage domains: teams/assistants/messages/activities.
- `src/service` — team operations, workspace access, health, export/import.
- `src/runtime` — agent lifecycle, team tools, mailbox, approvals, projection.
- `src/transport` — HTTP API, SSE stream, uploads.
- `src/client` — injected React UI, i18n catalog, CSS modules.

## Configuration

Options live in the profile patch, for example `~/.dsh/profiles/web/cordis.patch.yml`:

```yaml
- id: dsh-hive
  name: dsh-hive
  config:
    workspaceWatch: false
```

| Option | Default | Meaning |
| --- | --- | --- |
| `workspaceWatch` | `false` | Recursively watch the workspace and refresh the Files tab automatically. Off because watching a large repository can exhaust file descriptors. |
| `directMemberChatDefault` | `true` | Default for "let me talk to regular members directly" on new teams |
| `runtimeConcurrency` | `4` | Members started in parallel when a team boots |

## Known limitations

- The Harness API has no way to delete a single session log; reset and dissolved
  sessions stay in Harness storage but are never reused.
- Conversation pushes carry only changed nodes. A reset or a truncated history
  sends a full snapshot again; very long sessions are bounded by the 240-node window.
- One workspace per team. Reviewers can be read-only, but file-level locking is not
  enforced; the inspector only warns when two members edit the same file.
- Recursive workspace watching is off by default (`workspaceWatch`). On a large
  repository chokidar can exhaust file descriptors, which is worse than a manual
  refresh; the Files tab still refreshes when a conversation updates.
- Model prices are not estimated; the usage panel reports tokens and cache hits.

## Links

- [Repository](https://github.com/AlexeySharunov0/dsh-hive)
- [Issues](https://github.com/AlexeySharunov0/dsh-hive/issues)
- [Architecture notes](./docs/architecture.md)
- [Troubleshooting](./docs/troubleshooting.md)

## License

MIT
