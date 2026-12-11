import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import {
  assembleContextFor,
  installModelSelection,
  type Agent,
  type AgentHandle,
  type ModelSelectionRef,
} from '@deepseek-ai/dsh-agent'
import { createUserMessage, ReasoningEffortId } from '@deepseek-ai/dsh-llm'
import { SessionId, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-persistence'
import { isModelInvocable, isUserInvocable } from '@deepseek-ai/dsh-skill'
import { WorkspaceId } from '@deepseek-ai/dsh-workspace'
import type { Config } from '../config.js'
import { HiveError } from '../domain/errors.js'
import { mcpServerFromToolName } from '../domain/mcp.js'
import type {
  TeamAggregate,
  TeamMemberSlot,
  TeamMessage,
} from '../domain/types.js'
import type { HiveService } from '../service/hive-service.js'
import type {
  InteractionResponseInput,
  MemberConversationView,
  TeamWorkbenchView,
} from '../transport/contracts.js'
import { AssistantStreamTracker, projectContextUsage, projectConversation } from './conversation-projector.js'
import { registerScopedSkillProvider } from './scoped-skills.js'
import { TeamCommandHandler } from './team-command-handler.js'
import { TeamInteractionBridge } from './team-interaction-bridge.js'
import { TeamMessageDispatcher } from './team-message-dispatcher.js'
import {
  createSystemTeamMessage as systemTeamMessage,
  createTeamMessage as teamMessage,
  requireMessageContent as requireContent,
} from './team-messages.js'
import { liveSessionEvents, readPersistedSessionEvents } from './session-log.js'
import { memberPrompt, rosterPrompt } from './team-prompts.js'
import { buildTaskViews, findWorkspaceConflicts, buildUsage, toActivityViews } from '../service/workbench-view.js'
import { registerTeamTools } from './team-tools.js'

interface OwnedAgent {
  teamId: string
  slotId: string
  handle: AgentHandle
  modelSelection: ModelSelectionRef
}

export class TeamRuntime {
  private readonly owned = new Map<string, OwnedAgent>()
  private readonly activating = new Map<string, { teamId: string; slotId: string }>()
  private readonly operations = new Map<string, Promise<unknown>>()
  private readonly disposeStatusListener: () => void
  private readonly disposeConversationListener: () => void
  private readonly disposeStreamListener: () => void
  private readonly streams = new AssistantStreamTracker()
  private readonly conversationPublishes = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly disputeTimer: ReturnType<typeof setInterval>
  private readonly disputeGuardPresets = new Map<string, string>()
  private readonly publishedNodes = new Map<string, Map<string, string>>()
  private readonly messages: TeamMessageDispatcher
  private readonly commands: TeamCommandHandler
  private readonly interactions: TeamInteractionBridge
  private closing = false

  constructor(
    private readonly ctx: Context,
    private readonly config: Config,
    private readonly service: HiveService,
  ) {
    this.messages = new TeamMessageDispatcher(service, {
      resolveAgent: sessionId => this.requireOwned(sessionId).handle.agent,
      warn: (message, error) => { ctx.logger.warn(message, error) },
    })
    this.commands = new TeamCommandHandler(service, {
      deliverMessage: (teamId, messageId) => this.messages.deliver(teamId, messageId),
      followup: (sessionId, message) => { this.requireOwned(sessionId).handle.agent.followup(message) },
      syncDisputeGuards: teamId => this.syncDisputeGuards(teamId),
    })
    this.interactions = new TeamInteractionBridge(ctx, {
      acceptsSession: sessionId => this.owned.has(sessionId),
      isWorkbenchVisible: () => this.service.isWorkbenchVisible,
      onChange: sessionId => { this.publishOwnedConversation(sessionId) },
    })
    this.disputeTimer = setInterval(() => {
      void this.commands.flushDisputeDeadlines()
        .catch(error => { ctx.logger.warn('dsh-hive: dispute deadline flush failed', error) })
    }, 30_000)
    this.disputeTimer.unref?.()
    this.disposeStatusListener = ctx.on('agent/status', ({ agent, status }) => {
      const owned = this.owned.get(String(agent.id))
      if (owned === undefined) return
      void this.setMemberRuntimeState(owned.teamId, owned.slotId, status)
        .catch(error => this.ctx.logger.warn('dsh-hive: failed to persist agent status', error))
    })
    this.disposeConversationListener = ctx.on('session/event', (session) => {
      this.scheduleConversationPublish(String(session.id))
    })
    this.disposeStreamListener = ctx.on('agent/assistant-stream', ({ agent, frame }) => {
      const sessionId = String(agent.id)
      this.streams.observe(sessionId, frame)
      if (frame.type === 'start') return
      this.scheduleConversationPublish(sessionId)
    })
  }

  /**
   * Coalesce conversation publishes of one Session into a single recent update.
   * @param sessionId - the Session whose view is stale.
   * @returns nothing.
   */
  private scheduleConversationPublish(sessionId: string): void {
    if (!this.owned.has(sessionId) || this.conversationPublishes.has(sessionId)) return
    const timer = setTimeout(() => {
      this.conversationPublishes.delete(sessionId)
      try {
        this.publishOwnedConversation(sessionId)
      } catch (error) {
        this.ctx.logger.warn('dsh-hive: failed to publish conversation update', error)
      }
    }, 48)
    this.conversationPublishes.set(sessionId, timer)
  }

  startInteractionBridge(): void {
    this.interactions.start()
  }

  interactionBridge(): TeamInteractionBridge {
    return this.interactions
  }

  async getWorkbench(teamId: string): Promise<TeamWorkbenchView> {
    const team = this.service.getTeam(teamId)
    const conversations = await Promise.all(Object.values(team.members).map(async member => {
      const owned = this.owned.get(member.sessionId)
      let events: readonly SessionEvent[] | undefined = owned === undefined
        ? undefined
        : liveSessionEvents(owned.handle.agent.session)
      if (events === undefined) {
        try {
          events = await readPersistedSessionEvents(
            this.ctx.sessionPersistence,
            SessionId(member.sessionId),
          )
        } catch {
          events = []
        }
      }
      return this.projectMemberConversation(team, member, events)
    }))
    const memory = await this.service.getMemory(team.id).catch(() => ({
      enabled: team.memoryEnabled !== false,
      bytes: 0,
      limitBytes: 16 * 1024,
      content: '',
    }))
    return {
      schemaVersion: 1,
      teamId: team.id,
      revision: team.revision,
      conversations,
      tasks: buildTaskViews(team),
      activities: toActivityViews(this.service.listActivities(team.id)),
      usage: buildUsage(conversations),
      conflicts: findWorkspaceConflicts(conversations),
      memory,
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
  ): Promise<void> {
    await this.exclusive(teamId, async () => {
      await this.commands.createUserTask(teamId, input)
    })
  }

  /** A person cancelling from the inspector; the leader identity carries that authority. */
  async cancelUserTask(teamId: string, taskId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    await this.commands.updateTask(teamId, team.leaderSlotId, { taskId, status: 'cancelled' })
  }

  async decideTaskApproval(
    teamId: string,
    taskId: string,
    decision: 'approve' | 'reject',
  ): Promise<void> {
    await this.exclusive(teamId, async () => {
      await this.commands.decideApproval(teamId, taskId, decision)
    })
  }

  async decideEscalatedDispute(
    teamId: string,
    taskId: string,
    decision: 'accept' | 'reject' | 'cancel',
  ): Promise<void> {
    await this.exclusive(teamId, async () => {
      await this.commands.decideEscalatedDispute(teamId, taskId, decision)
    })
  }

  /** Dispose every handle this plugin owns for the team, keeping sessions intact. */
  async forceReleaseTeam(teamId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    for (const member of Object.values(team.members)) {
      const owned = this.owned.get(member.sessionId)
      if (owned === undefined) continue
      try {
        owned.handle.agent.cancel({ kind: 'disposed' }, { keepInbox: true })
        await owned.handle.agent.whenIdle()
        await this.ctx.sessions.flush(owned.handle.agent.session)
        await owned.handle.dispose()
      } catch (error) {
        this.ctx.logger.warn(`dsh-hive: failed to release session '${member.sessionId}'`, error)
      }
      this.owned.delete(member.sessionId)
      this.disputeGuardPresets.delete(member.sessionId)
      this.publishedNodes.delete(member.sessionId)
      this.interactions.forget(member.sessionId)
    }
  }

  async stopMember(teamId: string, slotId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    if (team.state !== 'active') throw new HiveError('TEAM_NOT_ACTIVE', `Team '${team.name}' is not active`)
    const member = team.members[slotId]
    if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    const owned = this.requireOwned(member.sessionId)
    owned.handle.agent.cancel({ kind: 'user' })
    await owned.handle.agent.whenIdle()
    await this.setMemberRuntimeState(teamId, slotId, 'idle')
    const current = this.service.getTeam(teamId)
    const currentMember = current.members[slotId]
    if (currentMember !== undefined) {
      this.service.publishConversation(
        teamId,
        current.revision,
        this.projectMemberConversation(current, currentMember, liveSessionEvents(owned.handle.agent.session)),
      )
    }
  }

  async respondToInteraction(
    teamId: string,
    slotId: string,
    interactionId: string,
    response: InteractionResponseInput,
  ): Promise<void> {
    const team = this.service.getTeam(teamId)
    const member = team.members[slotId]
    if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    const owned = this.owned.get(member.sessionId)
    if (owned === undefined || owned.teamId !== teamId || owned.slotId !== slotId) {
      throw new HiveError('INTERACTION_NOT_FOUND', 'This interaction does not belong to the specified team member')
    }
    await this.interactions.respond(member.sessionId, interactionId, response)
  }

  /**
   * A critic must not write files while a dispute is open. Downgrade the live
   * session to the read-only preset and restore the member preset afterwards.
   */
  private async syncDisputeGuards(teamId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    const readOnly = this.ctx.permissionPresets.names.includes('read-only')
      ? 'read-only'
      : undefined
    const activeStatuses = new Set(['open', 'challenged', 'rebutted', 'escalated'])
    const critics = new Set<string>()
    for (const dispute of Object.values(team.disputes)) {
      if (!activeStatuses.has(dispute.status)) continue
      for (const criticId of dispute.criticSlotIds) critics.add(criticId)
    }
    for (const member of Object.values(team.members)) {
      const owned = this.owned.get(member.sessionId)
      if (owned === undefined) continue
      const desired = critics.has(member.id) && readOnly !== undefined
        ? readOnly
        : member.permissionPresetId
      if (this.disputeGuardPresets.get(member.sessionId) === desired) continue
      this.ctx.permissionPresets.set(owned.handle.agent.session, desired)
      this.disputeGuardPresets.set(member.sessionId, desired)
    }
  }

  setMemberPermissionPreset(
    teamId: string,
    slotId: string,
    permissionPresetId: string,
  ): Promise<TeamAggregate> {
    return this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      if (team.state !== 'active' && team.state !== 'error') {
        throw new HiveError(
          'TEAM_NOT_ACTIVE',
          `Cannot change member permission while team is '${team.state}'`,
        )
      }
      const member = team.members[slotId]
      if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
      const owned = this.requireOwned(member.sessionId)
      const previous = member.permissionPresetId
      this.ctx.permissionPresets.set(owned.handle.agent.session, permissionPresetId)
      try {
        const next = await this.service.updateRuntimeTeam(
          teamId,
          current => ({
            ...current,
            members: mapMembers(current, currentMember => currentMember.id === slotId
              ? { ...currentMember, permissionPresetId }
              : currentMember),
          }),
          'team.member_permission_changed',
          `Member ${member.displayName} permission changed to ${permissionPresetId}`,
        )
        await this.syncDisputeGuards(teamId)
        return next
      } catch (error) {
        this.ctx.permissionPresets.set(owned.handle.agent.session, previous)
        throw error
      }
    })
  }

  setMemberReasoningEffort(
    teamId: string,
    slotId: string,
    reasoningEffort: string | undefined,
  ): Promise<TeamAggregate> {
    return this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      if (team.state !== 'active' && team.state !== 'error') {
        throw new HiveError(
          'TEAM_NOT_ACTIVE',
          `Cannot change member reasoning while team is '${team.state}'`,
        )
      }
      const member = team.members[slotId]
      if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
      const owned = this.requireOwned(member.sessionId)
      const previous = owned.modelSelection.current
      owned.modelSelection.current = {
        provider: member.assistantSnapshot.provider,
        model: member.assistantSnapshot.model,
        ...(reasoningEffort === undefined ? {} : { reasoningEffort: ReasoningEffortId(reasoningEffort) }),
      }
      try {
        return await this.service.updateRuntimeTeam(
          teamId,
          current => ({
            ...current,
            members: mapMembers(current, currentMember => currentMember.id === slotId
              ? withReasoningEffort(currentMember, reasoningEffort)
              : currentMember),
          }),
          'team.member_reasoning_changed',
          `Member ${member.displayName} reasoning changed to ${reasoningEffort ?? 'model default'}`,
        )
      } catch (error) {
        owned.modelSelection.current = previous
        throw error
      }
    })
  }

  private projectMemberConversation(
    team: TeamAggregate,
    member: TeamMemberSlot,
    events: readonly SessionEvent[],
  ): MemberConversationView {
    const owned = this.owned.get(member.sessionId)
    const status: MemberConversationView['status'] = owned?.handle.agent.status ?? member.lastRuntimeState
    const contextUsage = projectContextUsage(events)
    return {
      slotId: member.id,
      sessionId: member.sessionId,
      status,
      pendingInteractions: this.interactions.list(member.sessionId),
      ...projectConversation(events, 240, {
        team,
        messages: this.service.listMessages(team.id).items,
      }, this.streams.list(member.sessionId)),
      ...(contextUsage === undefined ? {} : { contextUsage }),
    }
  }

  startTeam(teamId: string): Promise<TeamAggregate> {
    return this.exclusive(teamId, () => this.startTeamUnlocked(teamId))
  }

  /**
   * Undo a partial batch add: dispose any agents that booted and drop the
   * new slots so the team stays as it was before team.addMembers.
   */
  async rollbackAddedMembers(teamId: string, slotIds: readonly string[]): Promise<void> {
    if (slotIds.length === 0) return
    await this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
      for (const slotId of slotIds) {
        const member = this.service.getTeam(teamId).members[slotId]
        if (member === undefined) continue
        const owned = this.owned.get(member.sessionId)
        if (owned !== undefined) {
          try {
            owned.handle.agent.cancel({ kind: 'user' }, { keepInbox: false })
            await owned.handle.agent.whenIdle()
            await this.ctx.sessions.flush(owned.handle.agent.session)
            await owned.handle.dispose()
          } catch (error) {
            this.ctx.logger.warn(`dsh-hive: failed to dispose rolled-back member '${member.sessionId}'`, error)
          }
          this.owned.delete(member.sessionId)
          this.publishedNodes.delete(member.sessionId)
          this.interactions.forget(member.sessionId)
          this.disputeGuardPresets.delete(member.sessionId)
        }
        if (workspace !== undefined) {
          try {
            await workspace.detachSession(SessionId(member.sessionId))
          } catch (error) {
            this.ctx.logger.warn(`dsh-hive: failed to detach rolled-back member '${member.sessionId}'`, error)
          }
        }
      }
      const drop = new Set(slotIds)
      await this.service.updateRuntimeTeam(
        teamId,
        current => {
          const members = { ...current.members }
          for (const slotId of drop) delete members[slotId]
          return {
            ...current,
            members,
            state: current.state === 'error' ? 'active' : current.state,
          }
        },
        'team.members_add_rolled_back',
        `Rolled back ${slotIds.length} member add(s)`,
      )
    })
  }

  activateMember(teamId: string, slotId: string): Promise<TeamAggregate> {
    return this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const member = team.members[slotId]
      if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
      const materialized = new Set((await this.ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id)))
      try {
        await this.ensureMemberOnline(team, member, materialized.has(member.sessionId))
        const current = this.service.getTeam(teamId)
        if (current.members[slotId] === undefined) {
          throw new HiveError('MEMBER_NOT_FOUND', `Member '${slotId}' disappeared during activation`)
        }
        return current
      } catch (error) {
        await this.markTeamError(teamId, error)
        throw error
      }
    })
  }

  removeMember(teamId: string, slotId: string): Promise<TeamAggregate> {
    return this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      if (team.state !== 'active' && team.state !== 'error') {
        throw new HiveError('TEAM_NOT_ACTIVE', `Cannot remove a runtime member while team is '${team.state}'`)
      }
      const member = team.members[slotId]
      if (member === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
      if (slotId === team.leaderSlotId) {
        throw new HiveError('MEMBER_IS_LEADER', 'Choose a successor before removing the current leader')
      }
      const openTasks = Object.values(team.tasks).filter(task =>
        task.ownerSlotId === slotId && !['completed', 'failed', 'cancelled'].includes(task.status))
      if (openTasks.length > 0) {
        throw new HiveError('MEMBER_BUSY', 'Resolve this member’s open tasks before removal', {
          taskIds: openTasks.map(task => task.id),
        })
      }

      const owned = this.owned.get(member.sessionId)
      const sessionId = SessionId(member.sessionId)
      if (owned === undefined && this.ctx.agents.get(sessionId) !== undefined) {
        throw new HiveError(
          'AGENT_HANDLE_OWNERSHIP_CONFLICT',
          `Session '${member.sessionId}' is live without this plugin's AgentHandle`,
        )
      }
      if (owned !== undefined) {
        owned.handle.agent.cancel({ kind: 'user' }, { keepInbox: false })
        await owned.handle.agent.whenIdle()
        await this.ctx.sessions.flush(owned.handle.agent.session)
        this.owned.delete(member.sessionId)
        this.publishedNodes.delete(member.sessionId)
        this.interactions.forget(member.sessionId)
        await owned.handle.dispose()
      }
      const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
      if (workspace !== undefined) await workspace.detachSession(sessionId)
      const removedAt = new Date().toISOString()
      const notice = systemTeamMessage({
        team,
        recipientSlotId: team.leaderSlotId,
        content: `Team member "${member.displayName}" (member id: ${member.id}) was removed; its session is stopped and archived. Assign its remaining work to another member.`,
      })
      await this.service.updateRuntimeTeam(
        teamId,
        current => {
          const members = { ...current.members }
          delete members[slotId]
          return {
            ...current,
            members,
            retiredSessions: {
              ...current.retiredSessions,
              [member.sessionId]: {
                formerSlotId: member.id,
                sessionId: member.sessionId,
                displayName: member.displayName,
                removedAt,
              },
            },
            outbox: { ...current.outbox, [notice.id]: notice },
          }
        },
        'team.member_removed',
        `Member ${member.displayName} removed; Session history retained`,
      )
        await this.messages.deliver(teamId, notice.id)
      return this.service.getTeam(teamId)
    })
  }

  resetTeam(teamId: string): Promise<TeamAggregate> {
    return this.exclusive(teamId, async () => {
      const team = this.service.getTeam(teamId)
      if (!['draft', 'active', 'error'].includes(team.state)) {
        throw new HiveError('TEAM_NOT_ACTIVE', `Cannot reset team in state '${team.state}'`)
      }

      const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
      if (workspace === undefined || await workspace.status() !== 'ok' || workspace.path !== team.workspacePath) {
        throw new HiveError('WORKSPACE_UNAVAILABLE', `Workspace '${team.workspaceId}' is unavailable or changed`)
      }

      const members = Object.values(team.members)
      for (const member of members) {
        const sessionId = SessionId(member.sessionId)
        if (this.owned.get(member.sessionId) === undefined && this.ctx.agents.get(sessionId) !== undefined) {
          throw new HiveError(
            'AGENT_HANDLE_OWNERSHIP_CONFLICT',
            `Session '${member.sessionId}' is live without this plugin's AgentHandle`,
          )
        }
      }

      const owned = members
        .map(member => ({ member, owned: this.owned.get(member.sessionId) }))
        .filter((entry): entry is { member: TeamMemberSlot; owned: OwnedAgent } => entry.owned !== undefined)
      for (const entry of owned) {
        entry.owned.handle.agent.cancel({ kind: 'user' }, { keepInbox: false })
      }
      await Promise.all(owned.map(entry => entry.owned.handle.agent.whenIdle()))

      for (const entry of owned) {
        try {
          await this.ctx.sessions.flush(entry.owned.handle.agent.session)
        } catch (error) {
          this.ctx.logger.warn(`dsh-hive: old session flush failed during reset for ${entry.member.sessionId}`, error)
        }
        this.owned.delete(entry.member.sessionId)
        this.publishedNodes.delete(entry.member.sessionId)
        this.interactions.forget(entry.member.sessionId)
        await entry.owned.handle.dispose()
      }
      for (const member of members) {
        try {
          await workspace.detachSession(SessionId(member.sessionId))
        } catch (error) {
          this.ctx.logger.warn(`dsh-hive: old workspace session detach failed during reset for ${member.sessionId}`, error)
        }
      }

      await this.service.retireQueuedMessages(teamId)
      const resetAt = new Date().toISOString()
      const shouldRestart = team.state !== 'draft'
      const next = await this.service.updateRuntimeTeam(
        teamId,
        current => ({
          ...current,
          state: shouldRestart ? 'starting' : 'draft',
          tasks: {},
          outbox: {},
          retiredSessions: current.state === 'draft'
            ? current.retiredSessions
            : {
              ...current.retiredSessions,
              ...Object.fromEntries(Object.values(current.members).map(member => [
                member.sessionId,
                {
                  formerSlotId: member.id,
                  sessionId: member.sessionId,
                  displayName: member.displayName,
                  removedAt: resetAt,
                },
              ])),
            },
          members: mapMembers(current, member => ({
            ...member,
            sessionId: `dsh-hive:${randomUUID()}`,
            desiredState: current.state === 'draft' ? 'offline' : 'online',
            lastRuntimeState: shouldRestart ? 'starting' : 'offline',
          })),
        }),
        'team.context_reset',
        `Team ${team.name} task board and member contexts reset`,
      )

      if (!shouldRestart) return next
      try {
        await this.ensureMembersOnline(next)
        return await this.service.updateRuntimeTeam(
          teamId,
          current => ({ ...current, state: 'active' }),
          'team.context_reset_completed',
          `Team ${team.name} restarted with fresh member contexts`,
        )
      } catch (error) {
        await this.markTeamError(teamId, error)
        throw error
      }
    })
  }

  dissolveTeam(teamId: string): Promise<void> {
    return this.exclusive(teamId, async () => {
      let team = this.service.getTeam(teamId)
      const members = Object.values(team.members)
      for (const member of members) {
        const sessionId = SessionId(member.sessionId)
        if (this.owned.get(member.sessionId) === undefined && this.ctx.agents.get(sessionId) !== undefined) {
          throw new HiveError(
            'AGENT_HANDLE_OWNERSHIP_CONFLICT',
            `Session '${member.sessionId}' is live without this plugin's AgentHandle`,
          )
        }
      }

      if (team.state !== 'deleting') {
        team = await this.service.updateRuntimeTeam(
          teamId,
          current => ({ ...current, state: 'deleting' }),
          'team.deleting',
          `Team ${team.name} dissolution started`,
        )
      }

      try {
        const owned = members
          .map(member => ({ member, owned: this.owned.get(member.sessionId) }))
          .filter((entry): entry is { member: TeamMemberSlot; owned: OwnedAgent } => entry.owned !== undefined)
        for (const entry of owned) {
          entry.owned.handle.agent.cancel({ kind: 'user' }, { keepInbox: false })
        }
        await Promise.all(owned.map(entry => entry.owned.handle.agent.whenIdle()))

        for (const entry of owned) {
          try {
            await this.ctx.sessions.flush(entry.owned.handle.agent.session)
          } catch (error) {
            this.ctx.logger.warn(`dsh-hive: final session flush failed during dissolution for ${entry.member.sessionId}`, error)
          }
          await entry.owned.handle.dispose()
          this.owned.delete(entry.member.sessionId)
          this.publishedNodes.delete(entry.member.sessionId)
          this.interactions.forget(entry.member.sessionId)
        }

        const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
        if (workspace !== undefined) {
          const sessionIds = new Set([
            ...members.map(member => member.sessionId),
            ...Object.keys(team.retiredSessions),
          ])
          for (const sessionId of sessionIds) {
            await workspace.detachSession(SessionId(sessionId))
          }
        }

        await this.service.deleteTeamRecords(teamId)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        try {
          await this.service.updateRuntimeTeam(
            teamId,
            current => ({ ...current, state: 'delete_blocked' }),
            'team.delete_blocked',
            message,
          )
        } catch (updateError) {
          this.ctx.logger.warn(`dsh-hive: failed to persist blocked dissolution for ${teamId}`, updateError)
        }
        throw error instanceof HiveError
          ? error
          : new HiveError(
            'TEAM_DELETE_FAILED',
            `Team "${team.name}" failed to dissolve: ${message}`,
            { teamId, cause: message },
            { cause: error },
          )
      }
    })
  }

  async sendUserMessage(
    teamId: string,
    rawContent: string,
    targetSlotId?: string,
  ): Promise<TeamMessage> {
    const team = this.service.getTeam(teamId)
    if (team.state !== 'active') {
      throw new HiveError('TEAM_NOT_ACTIVE', `Team '${team.name}' is not active`)
    }
    const slotId = targetSlotId ?? team.leaderSlotId
    const target = team.members[slotId]
    if (target === undefined) throw new HiveError('MEMBER_NOT_FOUND', `Unknown member '${slotId}'`)
    if (slotId !== team.leaderSlotId && !team.directMemberChat) {
      throw new HiveError('INVALID_REQUEST', 'Direct member chat is disabled for this team')
    }
    const content = requireContent(rawContent)
    const owned = this.requireOwned(target.sessionId)
    const message = createUserMessage({
      content: [{ type: 'text', text: content }],
      source: { kind: 'user' },
    })
    const record = teamMessage({
      id: String(message.id),
      teamId,
      sender: { kind: 'user', id: 'local-user' },
      recipient: slotId === team.leaderSlotId
        ? { kind: 'leader', slotId }
        : { kind: 'member', slotId },
      type: 'instruction',
      content,
      idempotencyKey: String(message.id),
    })
    await this.service.putRuntimeMessage(record)
    try {
      owned.handle.agent.followup(message)
      const delivered = { ...record, deliveryState: 'delivered' as const }
      await this.service.putRuntimeMessage(delivered)
      return delivered
    } catch (error) {
      await this.service.putRuntimeMessage({ ...record, deliveryState: 'failed' })
      throw error
    }
  }

  async recoverTeams(): Promise<void> {
    const recoverable = this.service.listTeams().items.filter(team =>
      team.state === 'active'
      || team.state === 'starting'
      || team.state === 'error')
    await mapConcurrent(recoverable, this.config.runtimeConcurrency, async team => {
      try {
        await this.exclusive(team.id, async () => {
          await this.service.loadMemory(team.id)
          await this.ensureMembersOnline(team)
          await this.syncDisputeGuards(team.id)
      await this.messages.recover(this.service.getTeam(team.id))
          await this.commands.resumeOpenTasks(team.id)
          await this.service.updateRuntimeTeam(
            team.id,
            current => ({ ...current, state: 'active' }),
            'team.recovered',
            `Team ${team.name} recovered after plugin startup`,
          )
        })
      } catch (error) {
        this.ctx.logger.warn(`dsh-hive: failed to recover team ${team.id}`, error)
        await this.markTeamError(team.id, error)
      }
    })
  }

  async dispose(): Promise<void> {
    if (this.closing) return
    this.closing = true
    clearInterval(this.disputeTimer)
    this.disposeStatusListener()
    this.disposeConversationListener()
    this.disposeStreamListener()
    await this.interactions.dispose()
    for (const timer of this.conversationPublishes.values()) clearTimeout(timer)
    this.conversationPublishes.clear()
    for (const sessionId of this.owned.keys()) this.streams.clear(sessionId)
    await Promise.allSettled([...this.operations.values()])
    const owned = [...this.owned.values()]
    for (const entry of owned) entry.handle.agent.cancel({ kind: 'disposed' }, { keepInbox: true })
    await Promise.allSettled(owned.map(entry => entry.handle.agent.whenIdle()))
    for (const entry of owned) {
      try {
        await this.ctx.sessions.flush(entry.handle.agent.session)
      } catch (error) {
        this.ctx.logger.warn(`dsh-hive: session flush failed for ${entry.handle.agent.id}`, error)
      }
    }
    await Promise.allSettled(owned.map(entry => entry.handle.dispose()))
    this.owned.clear()
  }

  private publishOwnedConversation(sessionId: string): void {
    try {
      const owned = this.owned.get(sessionId)
      if (owned === undefined) return
      const team = this.service.getTeam(owned.teamId)
      const member = team.members[owned.slotId]
      if (member === undefined) return
      const conversation = this.projectMemberConversation(
        team,
        member,
        liveSessionEvents(owned.handle.agent.session),
      )
      this.service.publishConversation(
        team.id,
        team.revision,
        this.incrementalConversation(sessionId, conversation),
      )
    } catch (error) {
      this.ctx.logger.warn('dsh-hive: failed to publish interaction update', error)
    }
  }

  /**
   * Streaming nodes keep their id while their text grows, so the delta is
   * computed per node id instead of per sequence number. A node that vanished
   * (history truncation or a reset) forces a full snapshot.
   */
  private incrementalConversation(
    sessionId: string,
    conversation: MemberConversationView,
  ): MemberConversationView {
    const previous = this.publishedNodes.get(sessionId)
    const current = new Map<string, string>()
    for (const node of conversation.nodes) current.set(node.id, JSON.stringify(node))
    this.publishedNodes.set(sessionId, current)
    if (previous === undefined) return conversation
    const removed = [...previous.keys()].some(id => !current.has(id))
    if (removed) return conversation
    const changed = conversation.nodes.filter(node => previous.get(node.id) !== current.get(node.id))
    return { ...conversation, nodes: changed, incremental: true }
  }

  private async startTeamUnlocked(teamId: string): Promise<TeamAggregate> {
    const team = this.service.getTeam(teamId)
    if (team.state !== 'draft' && team.state !== 'error') {
      throw new HiveError('TEAM_NOT_ACTIVE', `Cannot start team in state '${team.state}'`)
    }
    await this.service.updateRuntimeTeam(
      teamId,
      current => ({
        ...current,
        state: 'starting',
        members: mapMembers(current, member => ({
          ...member,
          desiredState: 'online',
          lastRuntimeState: this.owned.has(member.sessionId) ? member.lastRuntimeState : 'starting',
        })),
      }),
      'team.starting',
      `Team ${team.name} is starting`,
    )
    try {
      await this.service.loadMemory(teamId)
      await this.ensureMembersOnline(this.service.getTeam(teamId))
      await this.syncDisputeGuards(teamId)
      await this.messages.recover(this.service.getTeam(teamId))
      await this.commands.resumeOpenTasks(teamId)
      return await this.service.updateRuntimeTeam(
        teamId,
        current => ({ ...current, state: 'active' }),
        'team.started',
        `Team ${team.name} started`,
      )
    } catch (error) {
      await this.markTeamError(teamId, error)
      throw error
    }
  }

  private async ensureMembersOnline(team: TeamAggregate): Promise<void> {
    const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
    if (workspace === undefined || await workspace.status() !== 'ok' || workspace.path !== team.workspacePath) {
      throw new HiveError('WORKSPACE_UNAVAILABLE', `Workspace '${team.workspaceId}' is unavailable or changed`)
    }
    const materialized = new Set((await this.ctx.sessionPersistence.list()).map(snapshot => String(snapshot.header.id)))
    await mapConcurrent(Object.values(team.members), this.config.runtimeConcurrency, async member => {
      if (member.desiredState === 'removing') return
      await this.ensureMemberOnline(team, member, materialized.has(member.sessionId))
    })
  }

  /**
   * Read the skills inherited from one Agent Preset through a short-lived scope lease.
   * @param presetId - the preset whose standing mount is read; undefined reads the default.
   * @param cwd - project root for project-scoped skills.
   * @param signal - cancellation for discovery.
   * @returns every skill the preset layer contributes.
   */
  private async listPresetSkills(
    presetId: string | undefined,
    cwd: string | undefined,
    signal?: AbortSignal,
  ): Promise<Awaited<ReturnType<Context['skills']['list']>>> {
    const scope = await this.ctx.agentPresets.acquireScope(presetId)
    try {
      return await this.ctx.skills.list({ cwd, signal, scope: scope.key })
    } finally {
      await scope[Symbol.asyncDispose]()
    }
  }

  private async ensureMemberOnline(
    team: TeamAggregate,
    member: TeamMemberSlot,
    persisted: boolean,
  ): Promise<void> {
    const prior = this.owned.get(member.sessionId)
    if (prior !== undefined) return
    const sessionId = SessionId(member.sessionId)
    const live = this.ctx.agents.get(sessionId)
    if (live !== undefined) {
      await this.service.updateRuntimeTeam(
        team.id,
        current => ({ ...current, state: 'ownership_conflict' }),
        'team.ownership_conflict',
        `Session ${member.sessionId} is live but not owned by Hive`,
      )
      throw new HiveError(
        'AGENT_HANDLE_OWNERSHIP_CONFLICT',
        `Session '${member.sessionId}' is live without this plugin's AgentHandle`,
      )
    }

    try {
      this.activating.set(member.sessionId, { teamId: team.id, slotId: member.id })
      const model = await this.resolveMemberModel(member)
      const modelSelection: ModelSelectionRef = {
        current: {
          provider: model.provider,
          model: model.model,
          ...(member.reasoningEffort === undefined
            ? {}
            : { reasoningEffort: ReasoningEffortId(member.reasoningEffort) }),
        },
        assembled: undefined,
      }
      const setup = async (agentCtx: Context, agent: Agent): Promise<void> => {
        await this.ctx.agentPresets.mount(agentCtx, member.assistantSnapshot.agentPresetId)
        installModelSelection(agentCtx, modelSelection)
        const identitySection = `dsh-hive:identity:${member.id}`
        const rosterSection = `dsh-hive:roster:${team.id}`
        agentCtx.systemPrompt.section({
          name: identitySection,
          order: 10,
          text: () => {
            const latest = this.service.getTeam(team.id)
            const latestMember = latest.members[member.id]
            return latestMember === undefined
              ? 'This Hive membership is no longer active.'
              : memberPrompt(latest, latestMember, this.service.getMemorySync(team.id))
          },
        })
        agentCtx.systemPrompt.section({
          name: rosterSection,
          order: 11,
          text: () => rosterPrompt(this.service.getTeam(team.id)),
        })
        registerTeamTools(agentCtx, {
          assertIdentity: agent => { this.assertToolIdentity(agent, team.id, member.id) },
          getTaskBoard: () => {
            const latest = this.service.getTeam(team.id)
            const tasks = JSON.parse(JSON.stringify(Object.values(latest.tasks))) as Array<Record<string, string | number | string[]>>
            return { teamId: latest.id, revision: latest.revision, tasks }
          },
          createTask: input => this.commands.createTask(team.id, member.id, input),
          updateTask: input => this.commands.updateTask(team.id, member.id, input),
          sendMessage: (recipientSlotId, content, type) => (
            this.commands.sendMemberMessage(team.id, member.id, recipientSlotId, content, type)
          ),
          challenge: input => this.commands.challengeTask(team.id, member.id, input),
          rebut: input => this.commands.rebutTask(team.id, member.id, input),
          resolveFinding: input => this.commands.resolveFinding(team.id, member.id, input),
          refute: input => this.commands.refuteFinding(team.id, member.id, input),
          verdict: input => this.commands.verdictTask(team.id, member.id, input),
        })
        const selectedMcpServers = new Set(member.assistantSnapshot.mcpServers)
        // Empty selections inherit the preset defaults instead of denying everything.
        if (selectedMcpServers.size > 0) {
          const mcpTools = agentCtx.tools.schemas(agent).flatMap(tool => {
            const serverName = mcpServerFromToolName(tool.name)
            return serverName === undefined ? [] : [{ name: tool.name, serverName }]
          })
          const availableMcpServers = new Set(mcpTools.map(tool => tool.serverName))
          const missingMcpServers = [...selectedMcpServers]
            .filter(serverName => !availableMcpServers.has(serverName))
          if (missingMcpServers.length > 0) {
            throw new HiveError(
              'MCP_REFERENCE_INVALID',
              `Member '${member.displayName}' cannot access selected MCP Server(s): ${missingMcpServers.join(', ')}`,
              { memberId: member.id, missing: missingMcpServers },
            )
          }
          const deniedMcpTools = mcpTools
            .filter(tool => !selectedMcpServers.has(tool.serverName))
            .map(tool => tool.name)
          if (deniedMcpTools.length > 0) agentCtx.tools.restrict({ deny: deniedMcpTools })
          agentCtx.tools.guard(execution => {
            const serverName = mcpServerFromToolName(execution.name)
            return serverName === undefined || selectedMcpServers.has(serverName)
              ? undefined
              : 'This MCP Server is not selected for the assistant.'
          })
        }
        const selectedSkills = new Set(member.assistantSnapshot.skillAllowlist)
        if (selectedSkills.size > 0) {
          const skills = await this.ctx.skills.list({
            cwd: team.workspacePath,
            scope: agent,
          })
          const available = new Set(skills
            .filter(skill => isModelInvocable(skill) || isUserInvocable(skill))
            .map(skill => skill.name))
          const missing = [...selectedSkills].filter(name => !available.has(name))
          if (missing.length > 0) {
            throw new HiveError(
              'SKILL_REFERENCE_INVALID',
              `Member '${member.displayName}' cannot access selected Skill(s): ${missing.join(', ')}`,
              { memberId: member.id, missing },
            )
          }
          if (agentCtx.tools.get('skill', agent) === undefined) {
            throw new HiveError(
              'SKILL_REFERENCE_INVALID',
              `Member '${member.displayName}' selected Skills, but its Agent Preset does not expose the skill loader`,
              { memberId: member.id },
            )
          }
          const skillSelectionProvider = `dsh-hive-selection-${member.id}`
          await registerScopedSkillProvider(agentCtx, () => ({
            name: skillSelectionProvider,
            list: async options => {
              const inherited = await this.listPresetSkills(
                member.assistantSnapshot.agentPresetId,
                options.cwd,
                options.signal,
              )
              return inherited.filter(skill => !selectedSkills.has(skill.name)).map(skill => ({
                name: skill.name,
                description: skill.description,
                invocation: { modelInvocable: false, userInvocable: false },
                source: 'runtime',
                provider: skillSelectionProvider,
                rank: 0,
                locator: skill.name,
              }))
            },
            get: async candidate => ({
              name: candidate.name,
              description: candidate.description,
              invocation: { modelInvocable: false, userInvocable: false },
              source: 'runtime',
              provider: skillSelectionProvider,
              content: '',
            }),
          }))
          agentCtx.tools.guard(execution => {
            if (execution.name !== 'skill') return undefined
            const name = skillNameFromArguments(execution.arguments)
            return name !== undefined && selectedSkills.has(name)
              ? undefined
              : 'This Skill is not selected for the assistant.'
          })
        }
        this.ctx.permissionPresets.set(
          agent.session,
          member.permissionPresetId,
        )
        const assembly = await agentCtx.systemPrompt.assemble(assembleContextFor(agent))
        const names = new Set(assembly.sections.map(section => section.name))
        if (!names.has(identitySection) || !names.has(rosterSection)) {
          throw new HiveError(
            'PRESET_PROMPT_INCOMPATIBLE',
            `Preset '${member.assistantSnapshot.agentPresetId}' replaced Hive prompt sections`,
          )
        }
      }
      const agentOptions = {
        provider: model.provider,
        model: model.model,
      }
      const handle = persisted
        ? await this.ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup })
        : await this.ctx.agents.create({
          sessionId,
          meta: { cwd: team.workspacePath, agentPreset: member.assistantSnapshot.agentPresetId },
          agentOptions,
          setup,
        })
      const workspace = this.ctx.workspaceRegistry.get(WorkspaceId(team.workspaceId))
      if (workspace === undefined) {
        await handle.dispose()
        throw new HiveError('WORKSPACE_UNAVAILABLE', 'Workspace disappeared during start')
      }
      try {
        await workspace.attachSession(sessionId)
      } catch (error) {
        await handle.dispose()
        throw error
      }
      this.owned.set(member.sessionId, {
        teamId: team.id,
        slotId: member.id,
        handle,
        modelSelection,
      })
      this.activating.delete(member.sessionId)
      await this.setMemberRuntimeState(team.id, member.id, handle.agent.status)
    } catch (error) {
      this.activating.delete(member.sessionId)
      const causeMessage = error instanceof Error ? error.message : String(error)
      this.ctx.logger.warn(
        `dsh-hive: member '${member.displayName}' activation failed: ${causeMessage}`,
        error,
      )
      throw error instanceof HiveError
        ? error
        : new HiveError(
          'SESSION_CREATE_FAILED',
          `Member "${member.displayName}" failed to start: ${causeMessage}`,
          { memberId: member.id, cause: causeMessage },
          { cause: error },
        )
    }
  }



  /**
   * Prefer the assistant model, but fall back when this profile cannot resolve
   * it (removed provider, renamed model) instead of failing the whole team.
   */
  private async resolveMemberModel(
    member: TeamMemberSlot,
  ): Promise<{ provider: string; model: string }> {
    const primary = {
      provider: member.assistantSnapshot.provider,
      model: member.assistantSnapshot.model,
    }
    const fallbackProvider = member.assistantSnapshot.fallbackProvider
    const fallbackModel = member.assistantSnapshot.fallbackModel
    if (fallbackProvider === undefined || fallbackModel === undefined) return primary
    if (fallbackProvider === primary.provider && fallbackModel === primary.model) return primary
    try {
      await this.ctx.llm.resolveModelInfo(primary.provider, primary.model)
      return primary
    } catch (error) {
      this.ctx.logger.warn(
        `dsh-hive: member '${member.displayName}' cannot resolve ${primary.provider}/${primary.model}; using the fallback`,
        error,
      )
      return { provider: fallbackProvider, model: fallbackModel }
    }
  }

  private assertToolIdentity(agent: Agent | undefined, teamId: string, slotId: string): void {
    if (agent === undefined) throw new HiveError('INVALID_REQUEST', 'Team tool requires an Agent caller')
    const owned = this.owned.get(String(agent.id))
    const identity = owned ?? this.activating.get(String(agent.id))
    if (identity === undefined || identity.teamId !== teamId || identity.slotId !== slotId) {
      throw new HiveError('INVALID_REQUEST', 'Team tool caller identity does not match its scoped member')
    }
  }

  private requireOwned(sessionId: string): OwnedAgent {
    const owned = this.owned.get(sessionId)
    if (owned === undefined) {
      throw new HiveError('TEAM_NOT_ACTIVE', `Team member session '${sessionId}' is not online`)
    }
    return owned
  }

  private async setMemberRuntimeState(
    teamId: string,
    slotId: string,
    state: 'idle' | 'running',
  ): Promise<void> {
    const current = this.service.getTeam(teamId)
    if (current.members[slotId]?.lastRuntimeState === state) return
    await this.service.updateRuntimeTeam(
      teamId,
      team => ({
        ...team,
        members: mapMembers(team, member => member.id === slotId
          ? { ...member, desiredState: 'online', lastRuntimeState: state }
          : member),
      }),
      'team.member_status',
      `Member ${slotId} entered ${state}`,
    )
  }

  private async markTeamError(teamId: string, error: unknown): Promise<void> {
    const message = error instanceof Error ? error.message : String(error)
    await this.service.updateRuntimeTeam(
      teamId,
      team => ({ ...team, state: team.state === 'ownership_conflict' ? team.state : 'error' }),
      'team.runtime_error',
      message,
    )
  }


  private exclusive<T>(teamId: string, operation: () => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Hive runtime is closing'))
    const prior = this.operations.get(teamId) ?? Promise.resolve()
    const current = prior.catch(() => undefined).then(operation)
    this.operations.set(teamId, current)
    void current.finally(() => {
      if (this.operations.get(teamId) === current) this.operations.delete(teamId)
    }).catch(() => undefined)
    return current
  }
}

function mapMembers(
  team: TeamAggregate,
  map: (member: TeamMemberSlot) => TeamMemberSlot,
): TeamAggregate['members'] {
  return Object.fromEntries(Object.entries(team.members).map(([id, member]) => [id, map(member)]))
}

function withReasoningEffort(
  member: TeamMemberSlot,
  reasoningEffort: string | undefined,
): TeamMemberSlot {
  const { reasoningEffort: _current, ...rest } = member
  return reasoningEffort === undefined ? rest : { ...rest, reasoningEffort }
}

function skillNameFromArguments(value: unknown): string | undefined {
  if (typeof value !== 'object' || value === null || !('name' in value)) return undefined
  return typeof value.name === 'string' ? value.name : undefined
}

async function mapConcurrent<T>(
  values: readonly T[],
  concurrency: number,
  run: (value: T) => Promise<void>,
): Promise<void> {
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++
      await run(values[index]!)
    }
  })
  await Promise.all(workers)
}
