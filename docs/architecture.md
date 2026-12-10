# Architecture

Hive is a DeepSeek Harness Web plugin. It uses only documented plugin seams:
services injected through Cordis, `ctx.webServer.register` for HTTP routes,
storage domains for persistence, and the client slot system for UI.

## Layers

| Layer | Responsibility |
| --- | --- |
| `src/domain` | Zod schemas for everything that is persisted or sent over the wire, domain types, error codes, team templates |
| `src/storage` | `dsh_hive` domain (assistants, teams, messages, activities) and the assistant-builder preferences domain |
| `src/service` | `HiveService`: team lifecycle, workspace access, health checks, export/import, change publication to SSE clients |
| `src/runtime` | `TeamRuntime`: creates one Harness agent per member, registers the `team_*` tools, delivers the mailbox, bridges approvals and questions, projects sessions into conversation views |
| `src/transport` | one POST endpoint with a validated method switch, the SSE stream, and the upload endpoint |
| `src/client` | React UI injected into `settings.section` and `shell.overlay`, with a small i18n catalog and CSS modules |

## Team lifecycle

1. `team.createDraft` stores members with a pre-generated session id and a frozen
   assistant snapshot. No agent exists yet.
2. `team.start` (or `team.createFromTemplate`) activates every member under a
   per-team lock, loads team memory, and flips the team to `active`.
3. Mutations bump the team revision; the client sends `expectedRevision` and gets a
   `TEAM_REVISION_CONFLICT` instead of silent overwrite.
4. On plugin start, `recoverTeams()` re-activates teams in `active`, `starting` or
   `error`, delivers queued mail, and loads memory before members start.

## Coordination

- **Tasks** live on the team aggregate. Assignment creates a durable message in the
  outbox; the dispatcher writes it to the member session and marks it delivered.
- **Dependencies**: a task whose dependencies are not `completed` starts as `blocked`;
  when the last dependency finishes, `releaseDependents` assigns and delivers it.
- **Gates**: `requiresApproval` keeps a task blocked until `team.task.decide` approves
  it. Rejection cancels the task.
- **Mailbox** entries are idempotent: delivery checks the session log for the message
  id before writing, so a crash between write and ack does not duplicate messages.

## UI data flow

`team.workbench.get` returns conversations, tasks, activities, usage, conflicts and
memory. Conversation updates are pushed over SSE and merged into the snapshot; any
team mutation bumps the revision, which triggers a snapshot reload.

## Design constraints

- Never modify DeepSeek Harness sources; integrate through injected services.
- Use `--dsw-*` semantic tokens instead of custom colors.
- Browser-native dialogs are forbidden; use the Harness modal primitives.
- `scripts/check-architecture.mjs` enforces these rules in `npm run check`.
