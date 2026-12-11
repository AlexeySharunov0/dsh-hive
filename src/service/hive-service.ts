import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import type { DirectoryPicker } from '@deepseek-ai/dsh-host-directory-picker'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import { isModelInvocable, isSkillName, isUserInvocable } from '@deepseek-ai/dsh-skill'
import type { Config } from '../config.js'
import { HiveError } from '../domain/errors.js'
import { isMcpServerName, mcpServerFromToolName } from '../domain/mcp.js'
import {
  createAssistantInputSchema,
  addTeamMemberInputSchema,
  addTeamMembersInputSchema,
  cloneTeamInputSchema,
  createTeamDraftInputSchema,
  updateAssistantInputSchema,
} from '../domain/schemas.js'
import {
  snapshotAssistant,
  type AddTeamMemberInput,
  type AddTeamMembersInput,
  type AssistantTemplate,
  type CloneTeamInput,
  type CreateAssistantInput,
  type CreateTeamDraftInput,
  type Page,
  type TeamActivity,
  type TeamAggregate,
  type TeamMemberSlot,
  type TeamMessage,
  type UpdateAssistantInput,
} from '../domain/types.js'
import type { HiveStore } from '../storage/store.js'
import type { AssistantBuilderRuntime } from '../runtime/assistant-builder-runtime.js'
import type { TeamRuntime } from '../runtime/team-runtime.js'
import { TEAM_TEMPLATES, findTemplate } from '../domain/templates.js'
import { pluginVersion } from '../version.js'
import { WorkspaceService } from './workspace-service.js'
import type {
  AssistantBuilderConversationView,
  HealthCheckView,
  HealthReportView,
  TeamExportView,
  TeamMemoryView,
  TeamTemplateView,
  AssistantBuilderConversationListView,
  AssistantBuilderDraftView,
  InteractionResponseInput,
  MemberConversationView,
  TeamWorkbenchView,
  WorkspaceEntryView,
  WorkspaceFileView,
  WorkspaceGitStatusView,
  WorkspaceGitDiffView,
  WorkspaceUploadView,
} from '../transport/contracts.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    hive: HiveService
  }
}

export interface MutationOptions {
  expectedRevision?: number
}

export interface HiveChange {
  cursor: number
  entityType: 'assistant' | 'assistant-builder' | 'team' | 'conversation' | 'workspace' | 'catalog'
  entityId: string
  revision: number
  kind: string
  conversation?: MemberConversationView
  assistantBuilderConversation?: AssistantBuilderConversationView
}

export interface CatalogSnapshot {
  providers: ReturnType<Context['llm']['listProviders']>
  models: Record<string, Array<{ id: string; name: string; description?: string }>>
  agentPresets: Array<{ id: string; name: string; description?: string; broken?: string }>
  permissionPresets: Array<ReturnType<Context['permissionPresets']['optionOf']>>
  workspaces: Array<{
    id: string
    path: string
    title: string
    status: 'ok' | 'missing-dir'
  }>
}

export interface SkillCatalogSnapshot {
  agentPresetId: string
  skills: Array<{
    name: string
    description: string
    source: string
    modelInvocable: boolean
    userInvocable: boolean
  }>
}

export interface ModelCapabilitiesSnapshot {
  provider: string
  model: string
  reasoning?: {
    efforts: Array<{ id: string; name: string; description?: string }>
    defaultEffort?: string
  }
}

export interface McpCatalogSnapshot {
  agentPresetId: string
  servers: Array<{
    name: string
    tools: Array<{ name: string; description: string }>
  }>
}

const MEMORY_LIMIT_BYTES = 16 * 1024

const PERMISSION_PRESET_LABELS: Readonly<Record<string, string>> = {
  'read-only': 'Read only',
  'workspace-write': 'Workspace write',
  'danger-full-access': 'Full access',
  standard: 'Standard',
}

export class HiveService extends Service {
  private readonly listeners = new Set<(change: HiveChange) => void>()
  private cursor = 0
  private runtime?: TeamRuntime
  private assistantBuilderRuntime?: AssistantBuilderRuntime
  private readonly workspace: WorkspaceService
  private readonly memoryCache = new Map<string, string>()
  private sseClients = 0
  private workbenchVisible = false

  constructor(
    ctx: Context,
    readonly config: Config,
    private readonly store: HiveStore,
  ) {
    super(ctx, 'hive')
    this.workspace = new WorkspaceService(
      ctx,
      store,
      () => this.config.workspaceWatch,
      teamId => {
        const team = this.store.getTeam(teamId)
        if (team !== undefined) this.publish('workspace', teamId, team.revision, 'workspace.changed')
      },
      (teamId, error) => {
        this.ctx.logger.warn(`dsh-hive: Workspace watcher failed for team '${teamId}'`, error)
      },
    )
    ctx.on('llm/adapters-updated', () => {
      this.publish('catalog', 'models', 0, 'catalog.models_updated')
    })
  }

  subscribe(listener: (change: HiveChange) => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  attachRuntime(runtime: TeamRuntime): void {
    if (this.runtime !== undefined) throw new Error('Hive runtime is already attached')
    this.runtime = runtime
  }

  attachAssistantBuilderRuntime(runtime: AssistantBuilderRuntime): void {
    if (this.assistantBuilderRuntime !== undefined) throw new Error('Assistant Builder runtime is already attached')
    this.assistantBuilderRuntime = runtime
  }

  startWorkspaceTracking(): void {
    this.workspace.startTracking()
  }

  disposeWorkspaceTracking(): Promise<void> {
    return this.workspace.dispose()
  }

  async catalog(): Promise<CatalogSnapshot> {
    const providers = this.ctx.llm.listProviders()
    const modelEntries = await Promise.all(providers.map(async provider => [
      provider.id,
      (await this.ctx.llm.listModels(provider.id)).map(model => ({
        id: model.id,
        name: model.name,
        ...(model.description === undefined ? {} : { description: model.description }),
      })),
    ] as const))
    const presets = await this.ctx.agentPresets.list()
    const workspaces = await Promise.all(this.ctx.workspaceRegistry.list().map(async workspace => ({
      id: String(workspace.id),
      path: workspace.path,
      title: workspace.title,
      status: await workspace.status(),
    })))
    return {
      providers,
      models: Object.fromEntries(modelEntries),
      agentPresets: presets.map(preset => ({
        id: preset.id,
        name: preset.name ?? preset.id,
        ...(preset.description === undefined ? {} : { description: preset.description }),
        ...(preset.broken === undefined ? {} : { broken: preset.broken }),
      })),
      permissionPresets: this.ctx.permissionPresets.names.map(name => {
        const option = this.ctx.permissionPresets.optionOf(name)
        return {
          ...option,
          name: PERMISSION_PRESET_LABELS[option.value] ?? option.name,
        }
      }),
      workspaces,
    }
  }

  async modelCapabilities(providerValue: string, modelValue: string): Promise<ModelCapabilitiesSnapshot> {
    const provider = providerValue.trim()
    const model = modelValue.trim()
    let info: Awaited<ReturnType<Context['llm']['resolveModelInfo']>>
    try {
      info = await this.ctx.llm.resolveModelInfo(provider, model)
    } catch (error) {
      throw new HiveError(
        'MODEL_REFERENCE_INVALID',
        `Cannot resolve model '${provider}/${model}'`,
        undefined,
        { cause: error },
      )
    }
    return {
      provider,
      model,
      ...(info.reasoning === undefined
        ? {}
        : {
            reasoning: {
              efforts: info.reasoning.efforts.map(effort => ({
                id: String(effort.id),
                name: effort.name,
                ...(effort.description === undefined ? {} : { description: effort.description }),
              })),
              ...(info.reasoning.defaultEffort === undefined
                ? {}
                : { defaultEffort: String(info.reasoning.defaultEffort) }),
            },
          }),
    }
  }

  async skillCatalog(agentPresetId: string): Promise<SkillCatalogSnapshot> {
    try {
      await this.ctx.agentPresets.resolve(agentPresetId)
      const scope = await this.ctx.agentPresets.acquireScope(agentPresetId)
      try {
        if (this.ctx.tools.get('skill', scope.key) === undefined) {
          return { agentPresetId, skills: [] }
        }
        const skills = await this.ctx.skills.list({ scope: scope.key })
        return {
          agentPresetId,
          skills: skills.filter(skill => isModelInvocable(skill) || isUserInvocable(skill)).map(skill => ({
            name: skill.name,
            description: skill.description,
            source: skill.source,
            modelInvocable: isModelInvocable(skill),
            userInvocable: isUserInvocable(skill),
          })),
        }
      } finally {
        await scope[Symbol.asyncDispose]()
      }
    } catch (error) {
      if (error instanceof HiveError) throw error
      throw new HiveError(
        'PRESET_REFERENCE_INVALID',
        `Cannot read Skills for agent preset '${agentPresetId}'`,
        undefined,
        { cause: error },
      )
    }
  }

  async mcpCatalog(agentPresetId: string): Promise<McpCatalogSnapshot> {
    try {
      await this.ctx.agentPresets.resolve(agentPresetId)
      const scope = await this.ctx.agentPresets.acquireScope(agentPresetId)
      const servers = new Map<string, Array<{ name: string; description: string }>>()
      try {
        for (const tool of this.ctx.tools.schemas(scope.key)) {
          const serverName = mcpServerFromToolName(tool.name)
          if (serverName === undefined) continue
          const entries = servers.get(serverName) ?? []
          entries.push({ name: tool.name, description: tool.description })
          servers.set(serverName, entries)
        }
      } finally {
        await scope[Symbol.asyncDispose]()
      }
      return {
        agentPresetId,
        servers: [...servers.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([name, tools]) => ({
          name,
          tools: tools.sort((left, right) => left.name.localeCompare(right.name)),
        })),
      }
    } catch (error) {
      if (error instanceof HiveError) throw error
      throw new HiveError(
        'PRESET_REFERENCE_INVALID',
        `Cannot read MCP Servers for agent preset '${agentPresetId}'`,
        undefined,
        { cause: error },
      )
    }
  }

  getAssistant(id: string): AssistantTemplate {
    return requireAssistant(this.store, id)
  }

  listAssistants(): Page<AssistantTemplate> {
    const items = this.store.listAssistants()
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
    return { items, total: items.length }
  }

  async createAssistant(raw: CreateAssistantInput): Promise<AssistantTemplate> {
    const input = await this.validateAssistantDraft(raw)
    const now = new Date().toISOString()
    const assistant: AssistantTemplate = {
      schemaVersion: 1,
      id: randomUUID(),
      ...input,
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    await this.store.putAssistant(assistant)
    await this.activity('assistant.created', assistant.id, assistant.revision, `Assistant ${assistant.name} created`)
    this.publish('assistant', assistant.id, assistant.revision, 'assistant.created')
    return assistant
  }

  async validateAssistantDraft(raw: CreateAssistantInput): Promise<CreateAssistantInput> {
    const input = normalizeAssistantInput(createAssistantInputSchema.parse(raw))
    await this.validateAssistantReferences(input)
    return input
  }

  async updateAssistant(
    id: string,
    raw: UpdateAssistantInput,
    options: MutationOptions = {},
  ): Promise<AssistantTemplate> {
    const patch = updateAssistantInputSchema.parse(raw)
    const current = requireAssistant(this.store, id)
    assertRevision('assistant', current.revision, options.expectedRevision)
    const candidate = normalizeAssistantInput(createAssistantInputSchema.parse({
      ...assistantInputOf(current),
      ...patch,
    }))
    await this.validateAssistantReferences(candidate)
    const next = await this.store.updateAssistant(id, value => ({
      ...value,
      ...candidate,
      revision: value.revision + 1,
      updatedAt: new Date().toISOString(),
    }))
    await this.activity('assistant.updated', next.id, next.revision, `Assistant ${next.name} updated`)
    this.publish('assistant', next.id, next.revision, 'assistant.updated')
    return next
  }

  async cloneAssistant(id: string, name?: string): Promise<AssistantTemplate> {
    const source = requireAssistant(this.store, id)
    return this.createAssistant({
      ...assistantInputOf(source),
      name: name?.trim() || `${source.name} Copy`,
    })
  }

  async deleteAssistant(id: string): Promise<void> {
    const assistant = requireAssistant(this.store, id)
    const references = this.store.listTeams()
      .filter(team => Object.values(team.members).some(member => member.assistantId === id))
      .map(team => ({ id: team.id, name: team.name }))
    if (references.length > 0) {
      throw new HiveError(
        'ASSISTANT_IN_USE',
        `Assistant '${assistant.name}' is used by active team members`,
        { teams: references },
      )
    }
    await this.store.deleteAssistant(id)
    await this.activity('assistant.deleted', id, assistant.revision + 1, `Assistant ${assistant.name} deleted`)
    this.publish('assistant', id, assistant.revision + 1, 'assistant.deleted')
  }

  listAssistantBuilderConversations(): Promise<AssistantBuilderConversationListView> {
    return this.requireAssistantBuilderRuntime().listConversations()
  }

  getAssistantBuilderDraft(): Promise<AssistantBuilderDraftView> {
    return this.requireAssistantBuilderRuntime().getDraft()
  }

  configureAssistantBuilderDraft(provider: string, model: string): Promise<AssistantBuilderDraftView> {
    return this.requireAssistantBuilderRuntime().configureDraft(provider, model)
  }

  startAssistantBuilderConversation(
    provider: string,
    model: string,
    content: string,
    locale?: string,
  ): Promise<AssistantBuilderConversationView> {
    return locale === undefined
      ? this.requireAssistantBuilderRuntime().startConversation(provider, model, content)
      : this.requireAssistantBuilderRuntime().startConversation(provider, model, content, locale)
  }

  getAssistantBuilderConversation(sessionId: string): Promise<AssistantBuilderConversationView> {
    return this.requireAssistantBuilderRuntime().getConversation(sessionId)
  }

  configureAssistantBuilder(
    sessionId: string,
    provider: string,
    model: string,
  ): Promise<AssistantBuilderConversationView> {
    return this.requireAssistantBuilderRuntime().configure(sessionId, provider, model)
  }

  sendAssistantBuilderMessage(sessionId: string, content: string): Promise<{ messageId: string }> {
    return this.requireAssistantBuilderRuntime().sendMessage(sessionId, content)
  }

  respondToAssistantBuilderInteraction(
    sessionId: string,
    interactionId: string,
    response: InteractionResponseInput,
  ): Promise<void> {
    return this.requireAssistantBuilderRuntime().respondToInteraction(sessionId, interactionId, response)
  }

  stopAssistantBuilder(sessionId: string): Promise<void> {
    return this.requireAssistantBuilderRuntime().stop(sessionId)
  }

  archiveAssistantBuilderConversation(sessionId: string): Promise<void> {
    return this.requireAssistantBuilderRuntime().archiveConversation(sessionId)
  }

  getTeam(id: string): TeamAggregate {
    return requireTeam(this.store, id)
  }

  listTeams(): Page<TeamAggregate> {
    const items = this.store.listTeams()
    return { items, total: items.length }
  }

  async createTeamDraft(raw: CreateTeamDraftInput): Promise<TeamAggregate> {
    const input = createTeamDraftInputSchema.parse(raw)
    const leaders = input.members.filter(member => member.role === 'leader')
    if (leaders.length !== 1) {
      throw new HiveError('TEAM_INVALID_LEADER', 'A team must contain exactly one leader')
    }
    const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(input.workspaceId))
    if (workspace === undefined || await workspace.status() !== 'ok') {
      throw new HiveError('WORKSPACE_UNAVAILABLE', `Workspace '${input.workspaceId}' is unavailable`)
    }

    const now = new Date().toISOString()
    const members: Record<string, TeamMemberSlot> = {}
    let leaderSlotId = ''
    for (const item of input.members) {
      const assistant = requireAssistant(this.store, item.assistantId)
      const slotId = randomUUID()
      members[slotId] = {
        id: slotId,
        assistantId: assistant.id,
        displayName: assistant.name,
        role: item.role,
        assistantSnapshot: snapshotAssistant(assistant),
        permissionPresetId: assistant.permissionPresetId,
        ...(assistant.reasoningEffort === undefined ? {} : { reasoningEffort: assistant.reasoningEffort }),
        sessionId: `dsh-hive:${randomUUID()}`,
        desiredState: 'offline',
        lastRuntimeState: 'offline',
        joinedAt: now,
      }
      if (item.role === 'leader') leaderSlotId = slotId
    }

    const team: TeamAggregate = {
      schemaVersion: 1,
      id: randomUUID(),
      name: input.name.trim(),
      workspaceId: String(workspace.id),
      workspacePath: workspace.path,
      leaderSlotId,
      state: 'draft',
      directMemberChat: input.directMemberChat ?? this.config.directMemberChatDefault,
      disputeProtocol: input.disputeProtocol ?? true,
      disputes: {},
      members,
      retiredSessions: {},
      tasks: {},
      outbox: {},
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    await this.store.putTeam(team)
    this.workspace.watch(team.id, team.workspacePath)
    await this.activity('team.created', team.id, team.revision, `Team ${team.name} draft created`)
    this.publish('team', team.id, team.revision, 'team.created')
    return team
  }

  async cloneTeam(sourceTeamId: string, raw: CloneTeamInput): Promise<TeamAggregate> {
    const input = cloneTeamInputSchema.parse(raw)
    const source = requireTeam(this.store, sourceTeamId)
    const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(input.workspaceId))
    if (workspace === undefined || await workspace.status() !== 'ok') {
      throw new HiveError('WORKSPACE_UNAVAILABLE', `Workspace '${input.workspaceId}' is unavailable`)
    }

    const now = new Date().toISOString()
    const members: Record<string, TeamMemberSlot> = {}
    let leaderSlotId = ''
    for (const sourceMember of Object.values(source.members)) {
      const member = cloneMemberSlot(sourceMember, now)
      members[member.id] = member
      if (sourceMember.id === source.leaderSlotId) leaderSlotId = member.id
    }
    if (leaderSlotId === '') {
      throw new HiveError('TEAM_INVALID_LEADER', 'Source team has no valid leader')
    }

    const team: TeamAggregate = {
      schemaVersion: 1,
      id: randomUUID(),
      name: input.name.trim(),
      workspaceId: String(workspace.id),
      workspacePath: workspace.path,
      leaderSlotId,
      state: 'draft',
      directMemberChat: source.directMemberChat,
      disputeProtocol: source.disputeProtocol,
      disputes: {},
      members,
      retiredSessions: {},
      tasks: {},
      outbox: {},
      revision: 1,
      createdAt: now,
      updatedAt: now,
    }
    await this.store.putTeam(team)
    this.workspace.watch(team.id, team.workspacePath)
    await this.activity('team.cloned', team.id, team.revision, `Team ${team.name} cloned from ${source.name}`)
    this.publish('team', team.id, team.revision, 'team.cloned')
    return team
  }

  async changeLeader(
    teamId: string,
    successorSlotId: string,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const current = requireTeam(this.store, teamId)
    assertTeamMutable(current)
    assertRevision('team', current.revision, options.expectedRevision)
    if (current.members[successorSlotId] === undefined) {
      throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${successorSlotId}'`)
    }
    if (current.leaderSlotId === successorSlotId) {
      throw new HiveError('INVALID_REQUEST', 'The selected member is already the team leader')
    }
    const next = await this.store.updateTeam(teamId, team => ({
      ...team,
      members: Object.fromEntries(Object.entries(team.members).map(([slotId, member]) => [
        slotId,
        { ...member, role: slotId === successorSlotId ? 'leader' : 'member' },
      ])),
      leaderSlotId: successorSlotId,
      revision: team.revision + 1,
      updatedAt: new Date().toISOString(),
    }))
    await this.activity('team.leader_changed', teamId, next.revision, 'Team leader changed')
    this.publish('team', teamId, next.revision, 'team.leader_changed')
    return next
  }

  async addMember(
    teamId: string,
    raw: AddTeamMemberInput,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const input = addTeamMemberInputSchema.parse(raw)
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    if (team.state !== 'draft' && team.state !== 'active') {
      throw new HiveError('TEAM_NOT_ACTIVE', `Cannot add a member while team is '${team.state}'`)
    }
    const assistant = requireAssistant(this.store, input.assistantId)
    const displayName = assistant.name
    const now = new Date().toISOString()
    const member = createMemberSlot(assistant, displayName, 'member', now, team.state === 'draft' ? 'offline' : 'online')
    const next = await this.store.updateTeam(teamId, current => ({
      ...current,
      members: { ...current.members, [member.id]: member },
      revision: current.revision + 1,
      updatedAt: now,
    }))
    await this.activity('team.member_added', teamId, next.revision, `Member ${displayName} added`)
    this.publish('team', teamId, next.revision, 'team.member_added')
    if (next.state !== 'draft') return this.requireRuntime().activateMember(teamId, member.id)
    return next
  }

  async addMembers(
    teamId: string,
    raw: AddTeamMembersInput,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const input = addTeamMembersInputSchema.parse(raw)
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    if (team.state !== 'draft' && team.state !== 'active') {
      throw new HiveError('TEAM_NOT_ACTIVE', `Cannot add members while team is '${team.state}'`)
    }
    const now = new Date().toISOString()
    const created = input.assistants.map(entry => {
      const assistant = requireAssistant(this.store, entry.assistantId)
      return createMemberSlot(
        assistant,
        assistant.name,
        'member',
        now,
        team.state === 'draft' ? 'offline' : 'online',
      )
    })
    const next = await this.store.updateTeam(teamId, current => ({
      ...current,
      members: {
        ...current.members,
        ...Object.fromEntries(created.map(member => [member.id, member])),
      },
      revision: current.revision + 1,
      updatedAt: now,
    }))
    await this.activity(
      'team.members_added',
      teamId,
      next.revision,
      `${created.length} member(s) added`,
    )
    this.publish('team', teamId, next.revision, 'team.members_added')
    if (next.state === 'draft') return next
    const createdIds = created.map(member => member.id)
    try {
      for (const member of created) {
        await this.requireRuntime().activateMember(teamId, member.id)
      }
      return this.getTeam(teamId)
    } catch (error) {
      try {
        await this.requireRuntime().rollbackAddedMembers(teamId, createdIds)
      } catch (rollbackError) {
        this.ctx.logger.warn('dsh-hive: failed to roll back a partial member batch', rollbackError)
      }
      throw error
    }
  }

  async removeMember(
    teamId: string,
    slotId: string,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    const member = team.members[slotId]
    if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    if (slotId === team.leaderSlotId) {
      throw new HiveError('MEMBER_IS_LEADER', 'Choose a successor before removing the current leader')
    }
    assertMemberHasNoOpenTasks(team, slotId)
    if (team.state === 'draft') {
      const next = await this.store.updateTeam(teamId, current => {
        const members = { ...current.members }
        delete members[slotId]
        return { ...current, members, revision: current.revision + 1, updatedAt: new Date().toISOString() }
      })
      await this.activity('team.member_removed', teamId, next.revision, `Member ${member.displayName} removed`)
      this.publish('team', teamId, next.revision, 'team.member_removed')
      return next
    }
    return this.requireRuntime().removeMember(teamId, slotId)
  }

  async startTeam(teamId: string, options: MutationOptions = {}): Promise<TeamAggregate> {
    const team = requireTeam(this.store, teamId)
    assertRevision('team', team.revision, options.expectedRevision)
    return this.requireRuntime().startTeam(teamId)
  }

  async resetTeam(
    teamId: string,
    confirmation: string,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    if (confirmation !== team.name) {
      throw new HiveError('INVALID_REQUEST', 'Team name confirmation does not match')
    }
    return this.requireRuntime().resetTeam(teamId)
  }

  async sendUserMessage(
    teamId: string,
    content: string,
    targetSlotId?: string,
  ): Promise<TeamMessage> {
    return this.requireRuntime().sendUserMessage(teamId, content, targetSlotId)
  }

  getWorkbench(teamId: string): Promise<TeamWorkbenchView> {
    requireTeam(this.store, teamId)
    return this.requireRuntime().getWorkbench(teamId)
  }

  stopMember(teamId: string, slotId: string): Promise<void> {
    requireTeam(this.store, teamId)
    return this.requireRuntime().stopMember(teamId, slotId)
  }

  async respondToInteraction(
    teamId: string,
    slotId: string,
    interactionId: string,
    response: InteractionResponseInput,
  ): Promise<void> {
    const team = requireTeam(this.store, teamId)
    if (team.members[slotId] === undefined) {
      throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    }
    await this.requireRuntime().respondToInteraction(teamId, slotId, interactionId, response)
  }

  async setMemberPermissionPreset(
    teamId: string,
    slotId: string,
    rawPermissionPresetId: string,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const permissionPresetId = rawPermissionPresetId.trim()
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    const member = team.members[slotId]
    if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    if (!this.ctx.permissionPresets.names.includes(permissionPresetId)) {
      throw new HiveError(
        'PERMISSION_PRESET_INVALID',
        `Unknown permission preset '${permissionPresetId}'`,
      )
    }
    if (member.permissionPresetId === permissionPresetId) return team
    if (team.state === 'draft') {
      const next = await this.store.updateTeam(teamId, current => ({
        ...current,
        members: Object.fromEntries(Object.entries(current.members).map(([id, currentMember]) => [
          id,
          id === slotId ? { ...currentMember, permissionPresetId } : currentMember,
        ])),
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      }))
      await this.activity(
        'team.member_permission_changed',
        teamId,
        next.revision,
        `Member ${member.displayName} permission changed to ${permissionPresetId}`,
      )
      this.publish('team', teamId, next.revision, 'team.member_permission_changed')
      return next
    }
    return this.requireRuntime().setMemberPermissionPreset(teamId, slotId, permissionPresetId)
  }

  async setMemberReasoningEffort(
    teamId: string,
    slotId: string,
    rawReasoningEffort: string | undefined,
    options: MutationOptions = {},
  ): Promise<TeamAggregate> {
    const reasoningEffort = rawReasoningEffort?.trim() || undefined
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    assertRevision('team', team.revision, options.expectedRevision)
    const member = team.members[slotId]
    if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    await this.validateReasoningEffort(
      member.assistantSnapshot.provider,
      member.assistantSnapshot.model,
      reasoningEffort,
    )
    if (member.reasoningEffort === reasoningEffort) return team
    if (team.state === 'draft') {
      const next = await this.store.updateTeam(teamId, current => ({
        ...current,
        members: Object.fromEntries(Object.entries(current.members).map(([id, currentMember]) => [
          id,
          id === slotId ? withReasoningEffort(currentMember, reasoningEffort) : currentMember,
        ])),
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      }))
      await this.activity(
        'team.member_reasoning_changed',
        teamId,
        next.revision,
        `Member ${member.displayName} reasoning changed to ${reasoningEffort ?? 'model default'}`,
      )
      this.publish('team', teamId, next.revision, 'team.member_reasoning_changed')
      return next
    }
    return this.requireRuntime().setMemberReasoningEffort(teamId, slotId, reasoningEffort)
  }

  listActivities(teamId: string): TeamActivity[] {
    requireTeam(this.store, teamId)
    return this.store.listActivities(teamId)
  }

  readWorkspaceFile(teamId: string, path: string): Promise<WorkspaceFileView> {
    requireTeam(this.store, teamId)
    return this.workspace.readFile(teamId, path)
  }

  async getMemory(teamId: string): Promise<TeamMemoryView> {
    const team = requireTeam(this.store, teamId)
    const memory = await this.workspace.readMemory(teamId)
    this.memoryCache.set(teamId, memory.content)
    return {
      enabled: team.memoryEnabled !== false,
      bytes: memory.bytes,
      limitBytes: MEMORY_LIMIT_BYTES,
      content: memory.content,
      ...(memory.updatedAt === undefined ? {} : { updatedAt: memory.updatedAt }),
    }
  }

  /** Prompt sections are synchronous, so they read the last loaded snapshot. */
  getMemorySync(teamId: string): string {
    return this.memoryCache.get(teamId) ?? ''
  }

  async loadMemory(teamId: string): Promise<void> {
    try {
      const memory = await this.workspace.readMemory(teamId)
      this.memoryCache.set(teamId, memory.enabled ? memory.content : '')
    } catch (error) {
      this.ctx.logger.warn(`dsh-hive: cannot read team memory for '${teamId}'`, error)
    }
  }

  async setMemory(
    teamId: string,
    content: string,
    enabled?: boolean,
  ): Promise<void> {
    const team = requireTeam(this.store, teamId)
    assertTeamMutable(team)
    const written = await this.workspace.writeMemory(teamId, content)
    this.memoryCache.set(teamId, content)
    if (enabled !== undefined && enabled !== (team.memoryEnabled !== false)) {
      await this.updateRuntimeTeam(
        teamId,
        current => ({ ...current, memoryEnabled: enabled }),
        'team.memory_toggled',
        `Team memory ${enabled ? 'enabled' : 'disabled'}`,
      )
    } else {
      this.publish('team', teamId, team.revision, 'team.memory_updated')
    }
    void written
  }

  templates(): TeamTemplateView[] {
    return TEAM_TEMPLATES.map(template => ({ ...template, members: template.members.map(member => ({ ...member })) }))
  }

  async createTeamFromTemplate(input: {
    templateId: string
    name: string
    workspaceId: string
    provider: string
    model: string
  }): Promise<TeamAggregate> {
    const template = findTemplate(input.templateId)
    if (template === undefined) throw new HiveError('TEMPLATE_NOT_FOUND', `Unknown template '${input.templateId}'`)
    const presets = await this.ctx.agentPresets.list()
    const agentPreset = presets.find(preset => preset.broken === undefined && preset.id !== undefined)
    if (agentPreset === undefined) {
      throw new HiveError('PRESET_REFERENCE_INVALID', 'No usable Agent Preset is available')
    }
    const permissions = this.ctx.permissionPresets.names
    const members: Array<{ assistantId: string; role: 'leader' | 'member' }> = []
    for (const member of template.members) {
      const assistant = await this.createAssistant({
        name: member.roleName,
        description: `${template.name} template role`,
        instructions: member.instructions,
        provider: input.provider,
        model: input.model,
        agentPresetId: agentPreset.id,
        permissionPresetId: permissions.includes(member.permissionPresetId)
          ? member.permissionPresetId
          : permissions[0] ?? 'read-only',
        skillAllowlist: [],
        mcpServers: [],
      })
      members.push({ assistantId: assistant.id, role: member.role })
    }
    const draft = await this.createTeamDraft({
      name: input.name,
      workspaceId: input.workspaceId,
      directMemberChat: true,
      disputeProtocol: true,
      members,
    })
    return this.startTeam(draft.id)
  }

  exportTeam(teamId: string): TeamExportView {
    const team = requireTeam(this.store, teamId)
    return {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      team: { name: team.name, directMemberChat: team.directMemberChat },
      assistants: Object.values(team.members).map(member => ({
        name: member.displayName,
        instructions: member.assistantSnapshot.instructions,
        provider: member.assistantSnapshot.provider,
        model: member.assistantSnapshot.model,
        ...(member.assistantSnapshot.reasoningEffort === undefined
          ? {}
          : { reasoningEffort: member.assistantSnapshot.reasoningEffort }),
        agentPresetId: member.assistantSnapshot.agentPresetId,
        permissionPresetId: member.permissionPresetId,
        skillAllowlist: [...member.assistantSnapshot.skillAllowlist],
        mcpServers: [...member.assistantSnapshot.mcpServers],
        role: member.role,
      })),
    }
  }

  async importTeam(
    name: string,
    workspaceId: string,
    data: TeamExportView,
  ): Promise<TeamAggregate> {
    if (data.schemaVersion !== 1 || !Array.isArray(data.assistants) || data.assistants.length === 0) {
      throw new HiveError('EXPORT_INVALID', 'The team file is not a Hive team export')
    }
    const leaders = data.assistants.filter(assistant => assistant.role === 'leader')
    if (leaders.length !== 1) {
      throw new HiveError('EXPORT_INVALID', 'The exported team must contain exactly one Leader')
    }
    const members: Array<{ assistantId: string; role: 'leader' | 'member' }> = []
    for (const entry of data.assistants) {
      let created: AssistantTemplate
      try {
        created = await this.createAssistant({
          name: entry.name,
          description: 'Imported from a Hive team file',
          instructions: entry.instructions,
          provider: entry.provider,
          model: entry.model,
          ...(entry.reasoningEffort === undefined ? {} : { reasoningEffort: entry.reasoningEffort }),
          agentPresetId: entry.agentPresetId,
          permissionPresetId: entry.permissionPresetId,
          skillAllowlist: entry.skillAllowlist,
          mcpServers: entry.mcpServers,
        })
      } catch (error) {
        throw new HiveError('EXPORT_INVALID', `Cannot import assistant '${entry.name}'`, undefined, { cause: error })
      }
      members.push({ assistantId: created.id, role: entry.role })
    }
    const draft = await this.createTeamDraft({
      name,
      workspaceId,
      directMemberChat: data.team.directMemberChat,
      members,
    })
    return this.startTeam(draft.id)
  }

  async forceDetach(teamId: string): Promise<TeamAggregate> {
    const team = requireTeam(this.store, teamId)
    await this.requireRuntime().forceReleaseTeam(teamId)
    const now = new Date().toISOString()
    const next = await this.store.updateTeam(teamId, current => ({
      ...current,
      // Detach hands the team back to the start flow: sessions were disposed and
      // new ids are not online yet, so `active` would be a lie.
      state: 'error',
      members: mapMembers(current.members, member => ({
        ...member,
        sessionId: `dsh-hive:${randomUUID()}`,
        desiredState: 'offline',
        lastRuntimeState: 'offline',
      })),
      tasks: current.tasks,
      outbox: {},
      revision: current.revision + 1,
      updatedAt: now,
    }))
    this.memoryCache.delete(teamId)
    await this.activity('team.forced_detach', teamId, next.revision, `Team ${team.name} detached from stale sessions`)
    this.publish('team', teamId, next.revision, 'team.forced_detach')
    // Fresh sessions are created right away; if activation fails the team stays
    // in `error`, which the recovery panel can retry.
    return this.requireRuntime().startTeam(teamId)
  }

  async forceDelete(teamId: string, confirmation: string): Promise<void> {
    const team = requireTeam(this.store, teamId)
    if (confirmation !== team.name) {
      throw new HiveError('INVALID_REQUEST', 'Team name confirmation does not match')
    }
    await this.requireRuntime().forceReleaseTeam(teamId)
    await this.deleteTeamRecords(teamId)
  }

  /** The interaction bridge only claims approvals while the workbench is open. */
  get isWorkbenchVisible(): boolean {
    return this.workbenchVisible
  }

  setWorkbenchVisible(visible: boolean): void {
    this.workbenchVisible = visible
  }

  setSseClientCount(count: number): void {
    this.sseClients = count
  }

  async health(): Promise<HealthReportView> {
    const checks: HealthCheckView[] = []
    const teams = this.store.listTeams()
    const members = teams.reduce((total, team) => total + Object.keys(team.members).length, 0)
    const messages = teams.reduce((total, team) => total + this.store.listMessages(team.id).length, 0)
    const activities = teams.reduce((total, team) => total + this.store.listActivities(team.id).length, 0)
    const providers = this.ctx.llm.listProviders()
    let modelCount = 0
    try {
      for (const provider of providers) modelCount += (await this.ctx.llm.listModels(provider.id)).length
    } catch {
      modelCount = 0
    }
    checks.push({
      id: 'models',
      status: modelCount > 0 ? 'ok' : 'error',
      detail: `${providers.length} providers, ${modelCount} models`,
    })
    let presets: Awaited<ReturnType<Context['agentPresets']['list']>> = []
    try {
      presets = await this.ctx.agentPresets.list()
    } catch {
      presets = []
    }
    const brokenPresets = presets.filter(preset => preset.broken !== undefined)
    checks.push({
      id: 'agent-presets',
      status: presets.length === 0 ? 'error' : brokenPresets.length > 0 ? 'warn' : 'ok',
      detail: brokenPresets.length === 0
        ? `${presets.length} presets`
        : `${brokenPresets.length} broken preset(s): ${brokenPresets.map(preset => preset.id).join(', ')}`,
    })
    const missingWorkspaces = teams.filter(team => team.workspacePath.length === 0)
    checks.push({
      id: 'workspaces',
      status: missingWorkspaces.length === 0 ? 'ok' : 'warn',
      detail: `${teams.length} teams, ${missingWorkspaces.length} without a workspace`,
    })
    checks.push({
      id: 'watchers',
      status: this.workspace.watcherCount() > 0 || teams.length === 0 ? 'ok' : 'warn',
      detail: `${this.workspace.watcherCount()} workspace watcher(s)`,
    })
    checks.push({
      id: 'node',
      status: 'ok',
      detail: `${process.version} on ${process.platform}`,
    })
    return {
      pluginVersion: pluginVersion(),
      nodeVersion: process.version,
      platform: process.platform,
      checks,
      counts: { teams: teams.length, members, messages, activities },
      watchers: this.workspace.watcherCount(),
      sseClients: this.sseClients,
    }
  }

  async createUserTask(
    teamId: string,
    input: {
      title: string
      description?: string
      ownerSlotId?: string
      fileScopes?: string[]
      dependencyIds?: string[]
      requiresApproval?: boolean
    },
  ): Promise<TeamWorkbenchView> {
    const team = requireTeam(this.store, teamId)
    if (team.state !== 'active' && team.state !== 'error') {
      throw new HiveError('TEAM_NOT_ACTIVE', `Cannot add tasks while the team is '${team.state}'`)
    }
    await this.requireRuntime().createUserTask(teamId, input)
    return this.getWorkbench(teamId)
  }

  async cancelUserTask(teamId: string, taskId: string): Promise<void> {
    requireTeam(this.store, teamId)
    await this.requireRuntime().cancelUserTask(teamId, taskId)
  }

  async decideTaskApproval(
    teamId: string,
    taskId: string,
    decision: 'approve' | 'reject',
  ): Promise<TeamWorkbenchView> {
    requireTeam(this.store, teamId)
    await this.requireRuntime().decideTaskApproval(teamId, taskId, decision)
    return this.getWorkbench(teamId)
  }

  async decideEscalatedDispute(
    teamId: string,
    taskId: string,
    decision: 'accept' | 'reject' | 'cancel',
  ): Promise<TeamWorkbenchView> {
    requireTeam(this.store, teamId)
    await this.requireRuntime().decideEscalatedDispute(teamId, taskId, decision)
    return this.getWorkbench(teamId)
  }

  publishConversation(teamId: string, revision: number, conversation?: MemberConversationView): void {
    this.publish('conversation', teamId, revision, 'member.conversation', conversation)
  }

  publishAssistantBuilderConversation(conversation: AssistantBuilderConversationView): void {
    const change: HiveChange = {
      cursor: ++this.cursor,
      entityType: 'assistant-builder',
      entityId: conversation.sessionId,
      revision: Math.max(0, conversation.throughSeq + 1),
      kind: 'assistant.builder.conversation',
      assistantBuilderConversation: conversation,
    }
    for (const listener of this.listeners) listener(change)
  }

  /**
   * Ask the Host's directory picker for one absolute directory.
   *
   * Harness 0.2.0 exposes picking as a capability seam: a `native` backend
   * opens the OS chooser on the host display, a `browse` backend serves
   * in-app listing primitives a browser drives. Only the native shape answers
   * a one-shot request, so every other backend is reported as unsupported.
   * @returns the chosen absolute path, or null when the operator cancelled.
   * @throws HiveError when the Host offers no native chooser.
   */
  async pickWorkspaceDirectory(): Promise<{ path: string | null }> {
    const picker: DirectoryPicker | undefined = this.ctx.directoryPicker
    const capability = picker?.capability()
    if (capability === undefined || capability.kind !== 'native') {
      throw new HiveError(
        'INVALID_REQUEST',
        'This Harness host does not provide a native directory picker; enter the workspace path manually',
      )
    }
    const path = await capability.pick(new AbortController().signal)
    return { path }
  }

  async listWorkspace(teamId: string, rawPath = ''): Promise<WorkspaceEntryView[]> {
    return this.workspace.list(teamId, rawPath)
  }

  async searchWorkspace(teamId: string, query = '', limit = 40): Promise<WorkspaceEntryView[]> {
    return this.workspace.search(teamId, query, limit)
  }

  async getWorkspaceChanges(teamId: string): Promise<WorkspaceGitStatusView> {
    return this.workspace.changes(teamId)
  }

  async getWorkspaceDiff(
    teamId: string,
    path: string,
    scope: 'staged' | 'unstaged',
    layout: 'unified' | 'split',
    theme: 'light' | 'dark',
  ): Promise<WorkspaceGitDiffView> {
    return this.workspace.diff(teamId, path, scope, layout, theme)
  }

  async uploadWorkspaceFile(
    teamId: string,
    rawName: string,
    data: Uint8Array,
  ): Promise<WorkspaceUploadView> {
    return this.workspace.upload(teamId, rawName, data)
  }

  listMessages(teamId: string): Page<TeamMessage> {
    requireTeam(this.store, teamId)
    const items = this.store.listMessages(teamId)
    return { items, total: items.length }
  }

  async updateRuntimeTeam(
    teamId: string,
    update: (team: TeamAggregate) => TeamAggregate,
    kind: string,
    summary: string,
  ): Promise<TeamAggregate> {
    const next = await this.store.updateTeam(teamId, current => {
      const candidate = update(current)
      return {
        ...candidate,
        revision: current.revision + 1,
        updatedAt: new Date().toISOString(),
      }
    })
    await this.activity(kind, teamId, next.revision, summary)
    this.publish('team', teamId, next.revision, kind)
    if (next.state === 'active') this.workspace.watch(next.id, next.workspacePath)
    return next
  }

  async putRuntimeMessage(message: TeamMessage): Promise<void> {
    await this.store.putMessage(message)
    const team = requireTeam(this.store, message.teamId)
    this.publish('team', team.id, team.revision, 'team.message')
  }

  async retireQueuedMessages(teamId: string): Promise<void> {
    requireTeam(this.store, teamId)
    const queued = this.store.listMessages(teamId).filter(message => message.deliveryState === 'queued')
    await Promise.all(queued.map(message => this.store.putMessage({ ...message, deliveryState: 'failed' })))
  }

  async dissolveTeam(
    teamId: string,
    confirmation: string,
    options: MutationOptions = {},
  ): Promise<void> {
    const team = requireTeam(this.store, teamId)
    assertRevision('team', team.revision, options.expectedRevision)
    if (confirmation !== team.name) {
      throw new HiveError('INVALID_REQUEST', 'Team name confirmation does not match')
    }
    if (team.state !== 'draft') return this.requireRuntime().dissolveTeam(teamId)
    await this.deleteTeamRecords(teamId)
  }

  async deleteTeamRecords(teamId: string): Promise<void> {
    const team = requireTeam(this.store, teamId)
    await Promise.all(this.store.listMessages(teamId).map(message => this.store.deleteMessage(message.id)))
    await Promise.all(this.store.listActivities(teamId).map(activity => this.store.deleteActivity(activity.id)))
    await this.store.deleteTeam(teamId)
    await this.workspace.unwatch(teamId)
    this.publish('team', teamId, team.revision + 1, 'team.deleted')
  }

  private async validateAssistantReferences(input: CreateAssistantInput): Promise<void> {
    const invalidSkill = input.skillAllowlist.find(name => !isSkillName(name))
    if (invalidSkill !== undefined) {
      throw new HiveError('SKILL_REFERENCE_INVALID', `Invalid Skill name '${invalidSkill}'`)
    }
    const invalidMcpServer = input.mcpServers.find(name => !isMcpServerName(name))
    if (invalidMcpServer !== undefined) {
      throw new HiveError('MCP_REFERENCE_INVALID', `Invalid MCP Server name '${invalidMcpServer}'`)
    }
    await this.validateReasoningEffort(input.provider, input.model, input.reasoningEffort)
    if (input.fallbackProvider !== undefined || input.fallbackModel !== undefined) {
      if (input.fallbackProvider === undefined || input.fallbackModel === undefined) {
        throw new HiveError(
          'MODEL_REFERENCE_INVALID',
          'A fallback model needs both a provider and a model id',
        )
      }
      try {
        await this.ctx.llm.resolveModelInfo(input.fallbackProvider, input.fallbackModel)
      } catch (error) {
        throw new HiveError(
          'MODEL_REFERENCE_INVALID',
          `Cannot resolve fallback model '${input.fallbackProvider}/${input.fallbackModel}'`,
          undefined,
          { cause: error },
        )
      }
    }
    try {
      await this.ctx.agentPresets.resolve(input.agentPresetId)
    } catch (error) {
      throw new HiveError(
        'PRESET_REFERENCE_INVALID',
        `Unknown agent preset '${input.agentPresetId}'`,
        undefined,
        { cause: error },
      )
    }
    if (!this.ctx.permissionPresets.names.includes(input.permissionPresetId)) {
      throw new HiveError(
        'PERMISSION_PRESET_INVALID',
        `Unknown permission preset '${input.permissionPresetId}'`,
      )
    }
    if (input.mcpServers.length > 0) {
      const catalog = await this.mcpCatalog(input.agentPresetId)
      const available = new Set(catalog.servers.map(server => server.name))
      const missing = input.mcpServers.filter(name => !available.has(name))
      if (missing.length > 0) {
        throw new HiveError(
          'MCP_REFERENCE_INVALID',
          `Agent Preset '${input.agentPresetId}' cannot access MCP Server(s): ${missing.join(', ')}`,
          { missing },
        )
      }
    }
  }

  private async validateReasoningEffort(
    provider: string,
    model: string,
    reasoningEffort: string | undefined,
  ): Promise<void> {
    const capabilities = await this.modelCapabilities(provider, model)
    if (reasoningEffort === undefined) return
    const supported = capabilities.reasoning?.efforts.some(effort => effort.id === reasoningEffort) ?? false
    if (!supported) {
      throw new HiveError(
        'MODEL_REFERENCE_INVALID',
        `Model '${provider}/${model}' does not support reasoning effort '${reasoningEffort}'`,
        {
          reasoningEffort,
          supportedEfforts: capabilities.reasoning?.efforts.map(effort => effort.id) ?? [],
        },
      )
    }
  }

  private async activity(kind: string, entityId: string, revision: number, summary: string): Promise<void> {
    const activity: TeamActivity = {
      schemaVersion: 1,
      id: randomUUID(),
      teamId: kind.startsWith('team.') ? entityId : 'assistant-library',
      kind,
      entityId,
      summary,
      revision,
      createdAt: new Date().toISOString(),
    }
    try {
      await this.store.putActivity(activity)
    } catch (error) {
      this.ctx.logger.warn('dsh-hive: activity write failed after primary mutation', error)
    }
  }

  private publish(
    entityType: HiveChange['entityType'],
    entityId: string,
    revision: number,
    kind: string,
    conversation?: MemberConversationView,
  ): void {
    const change: HiveChange = {
      cursor: ++this.cursor,
      entityType,
      entityId,
      revision,
      kind,
      ...(conversation === undefined ? {} : { conversation }),
    }
    for (const listener of this.listeners) listener(change)
  }

  private requireRuntime(): TeamRuntime {
    if (this.runtime === undefined) throw new Error('Hive runtime is not attached')
    return this.runtime
  }


  private requireAssistantBuilderRuntime(): AssistantBuilderRuntime {
    if (this.assistantBuilderRuntime === undefined) throw new Error('Assistant Builder runtime is not attached')
    return this.assistantBuilderRuntime
  }
}

function requireAssistant(store: HiveStore, id: string): AssistantTemplate {
  const assistant = store.getAssistant(id)
  if (assistant === undefined) {
    throw new HiveError('ASSISTANT_NOT_FOUND', `Unknown assistant '${id}'`)
  }
  return assistant
}

function requireTeam(store: HiveStore, id: string): TeamAggregate {
  const team = store.getTeam(id)
  if (team === undefined) throw new HiveError('TEAM_NOT_FOUND', `Unknown team '${id}'`)
  return team
}

function assertRevision(entity: string, actual: number, expected?: number): void {
  if (expected !== undefined && expected !== actual) {
    throw new HiveError(
      entity === 'assistant' ? 'ASSISTANT_REVISION_CONFLICT' : 'TEAM_REVISION_CONFLICT',
      `${entity} revision conflict: expected ${expected}, current ${actual}`,
      { expected, actual },
    )
  }
}

function assertTeamMutable(team: TeamAggregate): void {
  if (team.state === 'deleting' || team.state === 'delete_blocked') {
    throw new HiveError('TEAM_DELETING', `Team '${team.id}' is deleting`)
  }
}

function assistantInputOf(assistant: AssistantTemplate): CreateAssistantInput {
  return {
    name: assistant.name,
    ...(assistant.description === undefined ? {} : { description: assistant.description }),
    ...(assistant.icon === undefined ? {} : { icon: assistant.icon }),
    instructions: assistant.instructions,
    provider: assistant.provider,
    model: assistant.model,
    ...(assistant.reasoningEffort === undefined ? {} : { reasoningEffort: assistant.reasoningEffort }),
    ...(assistant.fallbackProvider === undefined ? {} : { fallbackProvider: assistant.fallbackProvider }),
    ...(assistant.fallbackModel === undefined ? {} : { fallbackModel: assistant.fallbackModel }),
    agentPresetId: assistant.agentPresetId,
    permissionPresetId: assistant.permissionPresetId,
    skillAllowlist: [...assistant.skillAllowlist],
    mcpServers: [...assistant.mcpServers],
  }
}

function normalizeAssistantInput(input: CreateAssistantInput): CreateAssistantInput {
  return {
    ...input,
    name: input.name.trim(),
    provider: input.provider.trim(),
    model: input.model.trim(),
    ...(input.reasoningEffort === undefined ? {} : { reasoningEffort: input.reasoningEffort.trim() }),
    ...(input.fallbackProvider === undefined || input.fallbackProvider.trim() === ''
      ? {}
      : { fallbackProvider: input.fallbackProvider.trim() }),
    ...(input.fallbackModel === undefined || input.fallbackModel.trim() === ''
      ? {}
      : { fallbackModel: input.fallbackModel.trim() }),
    agentPresetId: input.agentPresetId.trim(),
    permissionPresetId: input.permissionPresetId.trim(),
    skillAllowlist: unique(input.skillAllowlist),
    mcpServers: unique(input.mcpServers),
  }
}

function mapMembers(
  members: Record<string, TeamMemberSlot>,
  update: (member: TeamMemberSlot) => TeamMemberSlot,
): Record<string, TeamMemberSlot> {
  return Object.fromEntries(Object.entries(members).map(([id, member]) => [id, update(member)]))
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))]
}

function createMemberSlot(
  assistant: AssistantTemplate,
  displayName: string,
  role: 'leader' | 'member',
  now: string,
  desiredState: 'online' | 'offline',
): TeamMemberSlot {
  const slotId = randomUUID()
  return {
    id: slotId,
    assistantId: assistant.id,
    displayName,
    role,
    assistantSnapshot: snapshotAssistant(assistant),
    permissionPresetId: assistant.permissionPresetId,
    ...(assistant.reasoningEffort === undefined ? {} : { reasoningEffort: assistant.reasoningEffort }),
    sessionId: `dsh-hive:${randomUUID()}`,
    desiredState,
    lastRuntimeState: desiredState === 'online' ? 'starting' : 'offline',
    joinedAt: now,
  }
}

function cloneMemberSlot(source: TeamMemberSlot, now: string): TeamMemberSlot {
  const slotId = randomUUID()
  return {
    id: slotId,
    assistantId: source.assistantId,
    displayName: source.displayName,
    role: source.role,
    assistantSnapshot: {
      ...source.assistantSnapshot,
      skillAllowlist: [...source.assistantSnapshot.skillAllowlist],
      mcpServers: [...source.assistantSnapshot.mcpServers],
    },
    permissionPresetId: source.permissionPresetId,
    ...(source.reasoningEffort === undefined ? {} : { reasoningEffort: source.reasoningEffort }),
    sessionId: `dsh-hive:${randomUUID()}`,
    desiredState: 'offline',
    lastRuntimeState: 'offline',
    joinedAt: now,
  }
}

function withReasoningEffort(
  member: TeamMemberSlot,
  reasoningEffort: string | undefined,
): TeamMemberSlot {
  const { reasoningEffort: _current, ...rest } = member
  return reasoningEffort === undefined ? rest : { ...rest, reasoningEffort }
}

function assertMemberHasNoOpenTasks(team: TeamAggregate, slotId: string): void {
  const open = Object.values(team.tasks).filter(task =>
    task.ownerSlotId === slotId && !['completed', 'failed', 'cancelled'].includes(task.status))
  if (open.length > 0) {
    throw new HiveError(
      'MEMBER_BUSY',
      'Reassign, complete, fail, or cancel this member’s open tasks before removal',
      { taskIds: open.map(task => task.id) },
    )
  }
}
