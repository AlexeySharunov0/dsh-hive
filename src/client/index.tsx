import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { callHive } from './api.js'
import {
  HiveOverlay,
  HiveSettingsSection,
  type WorkspaceChoice,
} from './components.js'
import { HiveSidebarAction } from './sidebar.js'

export const name = 'dsh-hive-client'
export const inject = ['slots', 'workspaces', 'uiWorkspace']

export function apply(ctx: ClientContext): void {
  ctx.slots.inject('settings.section', () => ctx.slots.register(
    { name: 'settings.section', id: 'dsh-hive', order: 40, label: 'Hive' },
    HiveSettingsSection,
  ))
  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
    { name: 'sidebar.footer.action', id: 'dsh-hive', order: 10, label: 'Hive' },
    HiveSidebarAction,
  ))
  ctx.slots.inject('shell.overlay', () => ctx.slots.register(
    {
      name: 'shell.overlay',
      id: 'dsh-hive',
      order: 20,
      label: 'Hive team',
      inject: (): {
        pickWorkspace: () => Promise<WorkspaceChoice | null>
        openSession: (sessionId: string) => void
      } => ({
        pickWorkspace: async () => {
          const { path } = await callHive('workspace.pick')
          if (path === null) return null
          const workspace = await ctx.workspaces.create({ path })
          return {
            id: workspace.workspaceId,
            path: workspace.path,
            title: workspace.title,
          }
        },
        openSession: (sessionId: string) => {
          // uiWorkspace selects the Session and shows it in the native chat.
          const service = (ctx as unknown as {
            uiWorkspace?: { openSession: (target: string) => void }
          }).uiWorkspace
          service?.openSession(sessionId)
        },
      }),
    },
    HiveOverlay,
  ))
}
