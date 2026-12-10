import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-host-directory-picker'
import type {} from '@deepseek-ai/dsh-host-webserver'
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-permission-presets'
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import type {} from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-storage-domain'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-user-approval'
import type {} from '@deepseek-ai/dsh-user-questions'
import type {} from '@deepseek-ai/dsh-workspace'
import type { Context } from '@deepseek-ai/cordis'
import type {} from './domain/message-source.js'
import { Config, type Config as HiveConfig } from './config.js'
import { HiveService } from './service/hive-service.js'
import { AssistantBuilderRuntime } from './runtime/assistant-builder-runtime.js'
import { TeamRuntime } from './runtime/team-runtime.js'
import { hiveDomainSpec } from './storage/domain.js'
import {
  assistantBuilderPreferencesDomainSpec,
  DomainAssistantBuilderModelPreferenceStore,
} from './storage/assistant-builder-preferences.js'
import { DomainHiveStore } from './storage/store.js'
import { registerWebTransport } from './transport/web.js'

export const name = 'dsh-hive'
export const inject = [
  'agents',
  'agentPresets',
  'approval',
  'llm',
  'permissionPresets',
  'sessionPersistence',
  'sessions',
  'skills',
  'storageDomain',
  'systemPrompt',
  'tools',
  'userQuestions',
  'webServer',
  'workspaceRegistry',
]
export { Config }

export async function apply(ctx: Context, config: HiveConfig): Promise<void> {
  const domain = await ctx.storageDomain.open(hiveDomainSpec)
  const assistantBuilderPreferencesDomain = await ctx.storageDomain
    .open(assistantBuilderPreferencesDomainSpec)
    .catch(async error => {
      await domain.close()
      throw error
    })
  let runtime: TeamRuntime | undefined
  let assistantBuilderRuntime: AssistantBuilderRuntime | undefined
  let transport: ReturnType<typeof registerWebTransport> | undefined
  let service: HiveService | undefined
  try {
    const store = new DomainHiveStore(domain)
    const assistantBuilderModelPreferences = new DomainAssistantBuilderModelPreferenceStore(
      assistantBuilderPreferencesDomain,
    )
    service = new HiveService(ctx, config, store)
    runtime = new TeamRuntime(ctx, config, service)
    assistantBuilderRuntime = new AssistantBuilderRuntime(
      ctx,
      config,
      service,
      assistantBuilderModelPreferences,
      runtime.interactionBridge(),
    )
    service.attachRuntime(runtime)
    service.attachAssistantBuilderRuntime(assistantBuilderRuntime)
    transport = registerWebTransport(ctx, config, service)
    ctx.effect(() => async () => {
      transport?.dispose()
      await service?.disposeWorkspaceTracking()
      await assistantBuilderRuntime?.dispose()
      await runtime?.dispose()
      await assistantBuilderPreferencesDomain.close()
      await domain.close()
    }, 'dsh-hive: ordered shutdown')
    await runtime.recoverTeams()
    runtime.startInteractionBridge()
    service.startWorkspaceTracking()
  } catch (error) {
    transport?.dispose()
    await service?.disposeWorkspaceTracking()
    await assistantBuilderRuntime?.dispose()
    await runtime?.dispose()
    await assistantBuilderPreferencesDomain.close()
    await domain.close()
    throw error
  }
}

export { HiveError } from './domain/errors.js'
export type * from './domain/types.js'
export type { HiveChange, CatalogSnapshot } from './service/hive-service.js'
