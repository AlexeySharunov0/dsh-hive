# Troubleshooting

## The plugin does not appear

- Check that Harness is `0.2.x`. Hive declares peer dependencies on the 0.2 line.
- Run **Settings → Hive → Run checks**. If `models` is red, no provider is configured
  in the active profile.
- Restart Harness after installing or replacing the plugin.

## A model or thinking mode is missing

Hive reads the catalog from the active profile. Refresh the assistant catalog and
check `~/.dsh/settings.yaml`. Thinking modes appear only when the provider reports
them; Hive never invents reasoning levels.

## The team is stuck

If a session is held by another process, the team shows **This team is stuck** with
two actions:

- **Detach sessions** disposes what Hive owns and replaces every member session with
  a fresh one. Use it when a previous Harness process died.
- **Delete team** removes the team, its tasks and messages. Assistant templates and
  workspace files stay.

## Members keep asking for approval

Permissions come from the permission preset of each member. A `read-only` member can
never write; approve `workspace-write` for agents that edit files. Gates
(`requiresApproval`) are separate: they ask you once per task.

## Files look stale in the workspace panel

The panel watches the workspace, but large repositories can be noisy. Use the refresh
button, or the search box. If two members touch the same file the inspector shows a
conflict warning in the timeline.

## Uploads appear in Git status

Uploads are copied to `.dsh-hive/uploads/`. Add `.dsh-hive/` to `.gitignore` if you do
not want them in the repository.

## Exported team does not import

An import recreates assistants with their provider, model, preset, permissions,
Skills and MCP servers. Every one of those must exist in the current profile;
otherwise the import stops with the name of the failing assistant.
