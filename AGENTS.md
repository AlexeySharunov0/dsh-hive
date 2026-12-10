# Repository Guidelines

## Project structure

Hive is a DeepSeek Harness Web plugin written in TypeScript and React.

- `src/client/` — injected React UI, i18n catalog, CSS modules.
- `src/domain/` — Zod schemas, domain types, error codes, team templates.
- `src/service/` — team operations, workspace access, health, import/export.
- `src/runtime/` — agent lifecycle, team tools, mailbox, approvals, projection.
- `src/storage/` — storage domains and the store adapter.
- `src/transport/` — HTTP API, SSE stream, uploads.
- `tests/*.spec.ts` — Vitest unit and integration-style tests.
- `docs/` — architecture and troubleshooting notes. Build output goes to `lib/`.

Never modify DeepSeek Harness itself. Integrate only through injected services,
documented slots, and semantic `--dsw-*` design tokens.

## Commands

- `npm install` — install dependencies.
- `npm run typecheck` — TypeScript without emitting.
- `npm test` / `npm run test:watch` — Vitest.
- `npm run build` — bundle server and client entries with `tsdown`.
- `npm run guard:architecture` — prohibited cross-boundary access.
- `npm run check` — guard, typecheck, tests, build. Run before every commit.

## Style

Two-space indentation, single quotes, no semicolons. Explicit return types on
exported async APIs. `PascalCase` for components and types, `camelCase` for
functions, descriptive CSS module class names. Use Harness `--dsw-*` variables
instead of custom colors, and never use `alert`/`confirm`/`prompt`.

## Testing

Use Vitest, name files `*.spec.ts`, place them in `tests/`. Cover service
mutations, persistence, projection and client request behaviour. A change is not
done until `npm run check` passes.

## Commits

Conventional Commits: `feat:`, `fix:`, `refactor:`, `style:`, `test:`, `docs:`
followed by an imperative summary. Keep commits scoped, explain user-visible
behaviour, and call out schema or Harness API assumptions.
