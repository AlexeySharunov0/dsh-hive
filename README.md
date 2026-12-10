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
- **Live alerts.** A counter on the launcher, a warning dot on tabs, the window title
  and optional desktop notifications when a member needs an answer.
- **Templates.** Development, review, docs and research teams are two clicks away.
- **Portable teams.** Export a team to JSON and import it on another machine.
- **English, Chinese and Russian UI** with a per-browser switch.

## Requirements

- Node.js `22.19.0+` or `24.0.0+`
- DeepSeek Harness `0.2.x` (`0.2.0-rc.2` or newer in the 0.2 line)
- `pnpm` on `PATH` (Harness uses it to install plugins)

```bash
npm install -g pnpm
```

## Install

Web profile:

```bash
npx @deepseek-ai/dsh plugin --profile web add dsh-hive
npx @deepseek-ai/dsh web
```

Desktop: install the exact build into the profile the app manages, then restart the app.

```bash
dsh plugin add --save-exact dsh-hive@0.2.0
```

Remove it again with `npx @deepseek-ai/dsh plugin --profile web remove dsh-hive`;
removing the plugin never touches your workspaces.

## Quick start

1. Open **Settings → Hive** and check the health panel: provider, models and Agent
   Presets must be reachable.
2. Open the floating **Hive** button, press `+`, and pick a template.
3. Choose a provider, a model and a workspace. Hive creates the assistants, the team
   and the first sessions.
4. Describe the goal to the Leader. It splits the work and assigns members.
5. Watch progress in the workbench and the task board. Approve gated tasks when asked.

## Workbench tour

- **Member tabs** toggle columns; the layout is remembered per team.
- **Composer**: `/` inserts a Skill, `@` mentions a workspace file, the paperclip
  uploads a file, and the speech-bubble button inserts a message template.
- **Permission and thinking mode** apply to the selected member from the next turn.
- **Inspector** (bottom): tasks, timeline, usage, memory and health.
- **Workspace** (right): file tree, search, preview, Git changes and diffs.

## Tasks, gates and dependencies

Members use the `team_*` tools; you can also create tasks from the inspector.
A task can depend on other tasks (it waits until they complete), and can be created
behind a gate: it stays blocked until you press **Approve**. Rejecting cancels it.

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

## Known limitations

- The Harness API has no way to delete a single session log; reset and dissolved
  sessions stay in Harness storage but are never reused.
- Conversation pushes carry only changed nodes. A reset or a truncated history
  sends a full snapshot again; very long sessions are bounded by the 240-node window.
- One workspace per team. Reviewers can be read-only, but file-level locking is not
  enforced; the inspector only warns when two members edit the same file.
- Model prices are not estimated; the usage panel reports tokens and cache hits.

## Links

- [Repository](https://github.com/AlexeySharunov0/dsh-hive)
- [Issues](https://github.com/AlexeySharunov0/dsh-hive/issues)
- [Architecture notes](./docs/architecture.md)
- [Troubleshooting](./docs/troubleshooting.md)

## License

MIT
