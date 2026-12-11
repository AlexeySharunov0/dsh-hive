import { randomUUID } from 'node:crypto'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import {
  appointedRefuter,
  assignCriticLenses,
  blockEvidenceOk,
  claimsNeedingRefutation,
  claimsNeedingStance,
  lensBrief,
  liveStandingBlocks,
  whoseTurn,
  whoseTurnSlotIds,
} from '../domain/dispute.js'
import { HiveError } from '../domain/errors.js'
import { AGENT_TEAM_MESSAGE_SOURCE } from '../domain/message-source.js'
import type { TeamAggregate, TeamDispute, TeamMessage, TeamTask } from '../domain/types.js'
import type { HiveService } from '../service/hive-service.js'
import {
  assignmentContent,
  createTaskDispatchMessage,
  createTeamMessage,
  reassignmentContent,
  requireMessageContent,
  taskMessageType,
  taskUpdateContent,
  teamMessageHeader,
} from './team-messages.js'

interface TeamCommandPort {
  deliverMessage: (teamId: string, messageId: string) => Promise<boolean>
  followup: (sessionId: string, message: UserMessage) => void
  /** Apply or release the read-only critic guard after a dispute transition. */
  syncDisputeGuards?: (teamId: string) => Promise<void>
}

export interface TaskCommandResult {
  taskId: string
  status: string
  deliveryState?: 'queued' | 'delivered'
  blockedBy?: string[]
  awaitingApproval?: boolean
}

export interface DisputeChallengeInput {
  taskId: string
  findings?: Array<{
    claim: string
    severity: 'block' | 'change' | 'nit'
    evidence: string
    why: string
    check: string
  }>
  noFindings?: boolean
  checked?: string[]
}

export interface DisputeRebutInput {
  taskId: string
  responses: Array<{
    findingId: string
    decision: 'accept' | 'rebut' | 'amend'
    note?: string
    evidence?: string
  }>
}

export interface DisputeVerdictInput {
  taskId: string
  outcome: 'accept' | 'accept-with-changes' | 'reject'
  findings?: Array<{ findingId: string; accepted: boolean }>
  note: string
}

export interface DisputeResolveInput {
  taskId: string
  findingId: string
  stance: 'stand' | 'withdraw'
  note?: string
}

export interface DisputeRefuteInput {
  taskId: string
  findingId: string
  outcome: 'stands' | 'refuted'
  evidence?: string
}

export interface TaskDraftInput {
  title: string
  description?: string
  ownerSlotId?: string
  fileScopes?: string[]
  dependencyIds?: string[]
  requiresApproval?: boolean
}

const DISPUTE_ROUND_MS = 10 * 60_000

const ACTIVE_DISPUTE_STATUSES: ReadonlySet<TeamDispute['status']> = new Set([
  'open',
  'challenged',
  'rebutted',
  'escalated',
])

export class TeamCommandHandler {
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(
    private readonly service: HiveService,
    private readonly port: TeamCommandPort,
  ) {}

  /** Task transitions for one team must observe each other's writes. */
  private serialize<T>(teamId: string, operation: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(teamId) ?? Promise.resolve()
    const next = previous.then(operation, operation)
    this.queues.set(teamId, next.then(() => undefined, () => undefined))
    return next
  }

  async createTask(
    teamId: string,
    creatorSlotId: string,
    input: TaskDraftInput,
  ): Promise<TaskCommandResult> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      if (team.leaderSlotId !== creatorSlotId) {
        throw new HiveError('INVALID_REQUEST', 'Only the current team leader may create tasks')
      }
      return this.insertTask(teamId, creatorSlotId, input)
    })
  }

  /**
   * Tasks created from the workbench. The user already knows the team, so they
   * may address any member directly and no approval round-trip is needed.
   */
  async createUserTask(teamId: string, input: TaskDraftInput): Promise<TaskCommandResult> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      return this.insertTask(teamId, team.leaderSlotId, { ...input, requiresApproval: false })
    })
  }

  private async insertTask(
    teamId: string,
    senderSlotId: string,
    input: TaskDraftInput,
  ): Promise<TaskCommandResult> {
    const team = this.service.getTeam(teamId)
    if (input.ownerSlotId !== undefined && team.members[input.ownerSlotId] === undefined) {
      throw new HiveError('MEMBER_NOT_FOUND', `Unknown task owner '${input.ownerSlotId}'`)
    }
    const dependencies = uniqueStrings(input.dependencyIds ?? [])
    const unknown = dependencies.filter(id => team.tasks[id] === undefined)
    if (unknown.length > 0) {
      throw new HiveError('INVALID_REQUEST', 'Task depends on unknown tasks', { taskIds: unknown })
    }
    const blockedBy = blockingDependencies(team.tasks, dependencies)
    const awaitingApproval = input.requiresApproval === true
    const owner = input.ownerSlotId === undefined ? undefined : team.members[input.ownerSlotId]
    const title = requireShortText(input.title, 'Task title', 500)
    const now = new Date().toISOString()
    const taskId = randomUUID()
    const status = awaitingApproval || blockedBy.length > 0
      ? 'blocked' as const
      : owner === undefined ? 'pending' as const : 'assigned' as const
    const assignment = owner === undefined || blockedBy.length > 0 || awaitingApproval || owner.id === senderSlotId
      ? undefined
      : createTaskDispatchMessage({
        team,
        senderSlotId,
        recipientSlotId: owner.id,
        taskId,
        type: 'instruction',
        content: assignmentContent(title, input.description?.trim() ?? '', uniqueStrings(input.fileScopes ?? [])),
      })
    await this.service.updateRuntimeTeam(
      teamId,
      current => ({
        ...current,
        tasks: {
          ...current.tasks,
          [taskId]: {
            id: taskId,
            title,
            description: input.description?.trim() ?? '',
            status,
            ...(input.ownerSlotId === undefined ? {} : { ownerSlotId: input.ownerSlotId }),
            createdBySlotId: senderSlotId,
            dependencyIds: dependencies,
            fileScopes: uniqueStrings(input.fileScopes ?? []),
            ...(awaitingApproval ? { requiresApproval: true, approval: 'pending' as const } : {}),
            revision: 1,
            createdAt: now,
            updatedAt: now,
          },
        },
        outbox: assignment === undefined
          ? current.outbox
          : { ...current.outbox, [assignment.id]: assignment },
      }),
      'team.task_created',
      `Task ${title} created`,
    )
    if (assignment === undefined) {
      return {
        taskId,
        status,
        ...(blockedBy.length === 0 ? {} : { blockedBy }),
        ...(awaitingApproval ? { awaitingApproval: true } : {}),
      }
    }
    const delivered = await this.port.deliverMessage(teamId, assignment.id)
    return { taskId, status, deliveryState: delivered ? 'delivered' : 'queued' }
  }

  async updateTask(
    teamId: string,
    callerSlotId: string,
    input: {
      taskId: string
      status: 'pending' | 'assigned' | 'running' | 'blocked' | 'review' | 'completed' | 'failed' | 'cancelled'
      result?: string
      error?: string
      ownerSlotId?: string
    },
  ): Promise<TaskCommandResult> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      if (callerSlotId !== team.leaderSlotId && task.ownerSlotId !== callerSlotId) {
        throw new HiveError('INVALID_REQUEST', 'A member may update only its own task')
      }
      if (input.ownerSlotId !== undefined) {
        if (callerSlotId !== team.leaderSlotId) {
          throw new HiveError('INVALID_REQUEST', 'Only the team leader may reassign tasks')
        }
        if (team.members[input.ownerSlotId] === undefined) {
          throw new HiveError('MEMBER_NOT_FOUND', `Unknown task owner '${input.ownerSlotId}'`)
        }
      }
      const gated = task.requiresApproval === true && task.approval !== 'approved'
      if (gated && input.status !== 'blocked' && input.status !== 'pending') {
        throw new HiveError(
          'INVALID_REQUEST',
          'This task is waiting for user approval and cannot change status yet',
        )
      }
      const blockedBy = blockingDependencies(team.tasks, task.dependencyIds)
      if (blockedBy.length > 0
        && (input.status === 'assigned' || input.status === 'running' || input.status === 'completed')) {
        throw new HiveError(
          'INVALID_REQUEST',
          `This task is blocked by unfinished dependencies: ${blockedBy.join(', ')}`,
          { blockedBy },
        )
      }
      const dispute = this.disputeForTask(team, task)
      const disputeActive = dispute !== undefined && ACTIVE_DISPUTE_STATUSES.has(dispute.status)
      const authorCannotCancel = disputeActive
        && task.ownerSlotId === callerSlotId
        && callerSlotId !== team.leaderSlotId
        && (input.status === 'cancelled' || input.status === 'failed')
      if (authorCannotCancel) {
        throw new HiveError(
          'INVALID_REQUEST',
          'The task author cannot cancel or fail a task while its dispute is open; the leader or the user decides',
        )
      }
      if (disputeActive && input.status === 'completed') {
        if (dispute.status === 'rebutted'
          && task.status === 'assigned'
          && dispute.claims.some(claim => claim.decision === 'accept' || claim.decision === 'amend')) {
          return await this.resubmitDispute(teamId, task, dispute, input.result)
        }
        throw new HiveError(
          'INVALID_REQUEST',
          'This task is under an open dispute; close it with team_verdict before completing it',
        )
      }
      const needsReReview = dispute !== undefined
        && dispute.status === 'verdict'
        && dispute.verdict !== undefined
        && dispute.verdict.outcome !== 'accept'
      const closedDispute = dispute !== undefined
        && (dispute.status === 'verdict' || dispute.status === 'withdrawn')
      if (input.status === 'completed' && needsReReview) {
        const reopened = await this.openDispute(teamId, team, task, input.result)
        if (reopened === undefined) {
          throw new HiveError(
            'INVALID_REQUEST',
            'A new submission needs the critic to review it before the task can complete',
          )
        }
        return reopened
      }
      if (input.status === 'review' || (input.status === 'completed' && !closedDispute)) {
        const opened = await this.openDispute(teamId, team, task, input.result)
        if (opened !== undefined) return opened
        if (input.status === 'review') {
          throw new HiveError(
            'INVALID_REQUEST',
            'A review needs an independent critic and judge; this team has no eligible member',
          )
        }
      }
      const nextOwnerSlotId = input.ownerSlotId ?? task.ownerSlotId
      const ownerChanged = input.ownerSlotId !== undefined && input.ownerSlotId !== task.ownerSlotId
      const shouldDispatchAssignment = ownerChanged
        && nextOwnerSlotId !== undefined
        && nextOwnerSlotId !== callerSlotId
        && !gated
        && blockedBy.length === 0
        && input.status !== 'completed'
        && input.status !== 'failed'
        && input.status !== 'cancelled'
      const shouldNotifyLeader = callerSlotId !== team.leaderSlotId
      const notification = shouldDispatchAssignment
        ? createTaskDispatchMessage({
          team,
          senderSlotId: callerSlotId,
          recipientSlotId: nextOwnerSlotId!,
          taskId: task.id,
          type: 'instruction',
          content: reassignmentContent(task.title, input.result, input.error),
        })
        : shouldNotifyLeader
          ? createTaskDispatchMessage({
            team,
            senderSlotId: callerSlotId,
            recipientSlotId: team.leaderSlotId,
            taskId: task.id,
            type: taskMessageType(input.status),
            content: taskUpdateContent(task.title, input.status, input.result, input.error),
          })
          : undefined
      await this.service.updateRuntimeTeam(
        teamId,
        current => ({
          ...current,
          tasks: {
            ...current.tasks,
            [input.taskId]: {
              ...current.tasks[input.taskId]!,
              status: input.status,
              ...(input.result === undefined ? {} : { result: input.result }),
              ...(input.error === undefined ? {} : { error: input.error }),
              ...(input.ownerSlotId === undefined ? {} : { ownerSlotId: input.ownerSlotId }),
              revision: current.tasks[input.taskId]!.revision + 1,
              updatedAt: new Date().toISOString(),
            },
          },
          outbox: notification === undefined
            ? current.outbox
            : { ...current.outbox, [notification.id]: notification },
        }),
        'team.task_updated',
        `Task ${task.title} entered ${input.status}`,
      )
      if (input.status === 'completed') {
        await this.releaseDependents(teamId, input.taskId)
      } else if (input.status === 'failed' || input.status === 'cancelled') {
        if (disputeActive) await this.withdrawDispute(teamId, dispute)
        await this.cancelDependents(teamId, input.taskId)
      }
      if (notification === undefined) return { taskId: input.taskId, status: input.status }
      const delivered = await this.port.deliverMessage(teamId, notification.id)
      return {
        taskId: input.taskId,
        status: input.status,
        deliveryState: delivered ? 'delivered' : 'queued',
      }
    })
  }

  /** Approve or reject a task that was created behind a review gate. */
  async decideApproval(
    teamId: string,
    taskId: string,
    decision: 'approve' | 'reject',
  ): Promise<TaskCommandResult> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${taskId}'`)
      if (task.approval !== 'pending') {
        throw new HiveError('INTERACTION_NOT_PENDING', 'This task is not waiting for approval')
      }
      if (decision === 'reject') {
        await this.service.updateRuntimeTeam(
          teamId,
          current => ({
            ...current,
            tasks: {
              ...current.tasks,
              [taskId]: {
                ...current.tasks[taskId]!,
                status: 'cancelled',
                approval: 'rejected',
                revision: current.tasks[taskId]!.revision + 1,
                updatedAt: new Date().toISOString(),
              },
            },
          }),
          'team.task_rejected',
          `Task ${task.title} rejected`,
        )
        await this.cancelDependents(teamId, taskId)
        return { taskId, status: 'cancelled', awaitingApproval: false }
      }

      const owner = task.ownerSlotId === undefined ? undefined : team.members[task.ownerSlotId]
      const blockedBy = blockingDependencies(team.tasks, task.dependencyIds)
      const runnable = blockedBy.length === 0 && owner !== undefined && owner.id !== team.leaderSlotId
      const assignment = runnable
        ? createTaskDispatchMessage({
          team,
          senderSlotId: team.leaderSlotId,
          recipientSlotId: owner.id,
          taskId,
          type: 'instruction',
          content: assignmentContent(task.title, task.description, task.fileScopes),
        })
        : undefined
      await this.service.updateRuntimeTeam(
        teamId,
        current => ({
          ...current,
          tasks: {
            ...current.tasks,
            [taskId]: {
              ...current.tasks[taskId]!,
              approval: 'approved',
              status: blockedBy.length > 0 ? 'blocked' : owner === undefined ? 'pending' : 'assigned',
              revision: current.tasks[taskId]!.revision + 1,
              updatedAt: new Date().toISOString(),
            },
          },
          outbox: assignment === undefined
            ? current.outbox
            : { ...current.outbox, [assignment.id]: assignment },
        }),
        'team.task_approved',
        `Task ${task.title} approved`,
      )
      if (assignment === undefined) {
        return {
          taskId,
          status: blockedBy.length > 0 ? 'blocked' : owner === undefined ? 'pending' : 'assigned',
          awaitingApproval: false,
        }
      }
      const delivered = await this.port.deliverMessage(teamId, assignment.id)
      return {
        taskId,
        status: 'assigned',
        awaitingApproval: false,
        deliveryState: delivered ? 'delivered' : 'queued',
      }
    })
  }

  /**
   * When a task finishes, tasks that were only waiting for it can be handed to
   * their owners without another leader turn.
   */
  private async releaseDependents(teamId: string, completedTaskId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    const candidates = Object.values(team.tasks).filter(task =>
      task.dependencyIds.includes(completedTaskId)
      && task.status === 'blocked'
      && (task.requiresApproval !== true || task.approval === 'approved')
      && task.ownerSlotId !== undefined
      && task.ownerSlotId !== team.leaderSlotId
      && blockingDependencies(team.tasks, task.dependencyIds).length === 0)
    for (const task of candidates) {
      const owner = task.ownerSlotId === undefined ? undefined : team.members[task.ownerSlotId]
      if (owner === undefined) continue
      const assignment = createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: owner.id,
        taskId: task.id,
        type: 'instruction',
        content: assignmentContent(task.title, task.description, task.fileScopes),
      })
      await this.service.updateRuntimeTeam(
        teamId,
        current => ({
          ...current,
          tasks: {
            ...current.tasks,
            [task.id]: {
              ...current.tasks[task.id]!,
              status: 'assigned',
              revision: current.tasks[task.id]!.revision + 1,
              updatedAt: new Date().toISOString(),
            },
          },
          outbox: { ...current.outbox, [assignment.id]: assignment },
        }),
        'team.task_released',
        `Task ${task.title} released after dependencies completed`,
      )
      await this.port.deliverMessage(teamId, assignment.id)
    }
  }

  /**
   * A failed or cancelled dependency cannot be satisfied, so every task that
   * waited for it is cancelled explicitly instead of hanging in blocked.
   */
  private async cancelDependents(teamId: string, failedTaskId: string): Promise<void> {
    const team = this.service.getTeam(teamId)
    const failed = team.tasks[failedTaskId]
    if (failed === undefined) return
    const affected = new Map<string, TeamTask>()
    const frontier = [failedTaskId]
    while (frontier.length > 0) {
      const currentId = frontier.shift()!
      for (const candidate of Object.values(team.tasks)) {
        if (candidate.id === failedTaskId) continue
        if (!candidate.dependencyIds.includes(currentId)) continue
        if (affected.has(candidate.id)) continue
        if (candidate.status === 'completed' || candidate.status === 'cancelled' || candidate.status === 'failed') continue
        affected.set(candidate.id, candidate)
        frontier.push(candidate.id)
      }
    }
    if (affected.size === 0) return

    const notifications: TeamMessage[] = []
    const reason = `Dependency "${failed.title}" ${failed.status}`
    const tasks = { ...team.tasks }
    for (const candidate of affected.values()) {
      tasks[candidate.id] = {
        ...candidate,
        status: 'cancelled',
        error: reason,
        revision: candidate.revision + 1,
        updatedAt: new Date().toISOString(),
      }
      const recipient = candidate.ownerSlotId === undefined
        ? team.leaderSlotId
        : candidate.ownerSlotId
      notifications.push(createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: recipient,
        taskId: candidate.id,
        type: 'warning',
        content: `Task "${candidate.title}" was cancelled because ${reason}.`,
      }))
    }
    await this.service.updateRuntimeTeam(
      teamId,
      current => ({
        ...current,
        tasks,
        outbox: {
          ...current.outbox,
          ...Object.fromEntries(notifications.map(message => [message.id, message])),
        },
      }),
      'team.task_dependency_failed',
      `Cancelled ${affected.size} dependent task(s) after ${failed.title} ${failed.status}`,
    )
    for (const notification of notifications) {
      await this.port.deliverMessage(teamId, notification.id)
    }
  }

  /**
   * Sessions may be recreated (detach, app restart, recovery). Tasks that were
   * already assigned are no longer in the outbox, so wake their owners again.
   */
  async resumeOpenTasks(teamId: string): Promise<void> {
    await this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const queued = (taskId: string): boolean =>
        Object.values(team.outbox).some(message => message.relatedTaskId === taskId)
      const pending = Object.values(team.tasks).filter(task =>
        (task.status === 'assigned' || task.status === 'running')
        && task.ownerSlotId !== undefined
        && task.ownerSlotId !== team.leaderSlotId
        && team.members[task.ownerSlotId] !== undefined
        && !queued(task.id))
      for (const task of pending) {
        const owner = team.members[task.ownerSlotId!]!
        const message = createTaskDispatchMessage({
          team,
          senderSlotId: team.leaderSlotId,
          recipientSlotId: owner.id,
          taskId: task.id,
          type: 'instruction',
          content: [
            `Resume this team task after a session restart: ${task.title}`,
            task.description.length === 0 ? undefined : `Description: ${task.description}`,
            'Read the task board, continue the work, and report with team_update_task.',
          ].filter((line): line is string => line !== undefined).join('\n'),
        })
        await this.service.updateRuntimeTeam(
          teamId,
          current => ({
            ...current,
            outbox: { ...current.outbox, [message.id]: message },
          }),
          'team.task_resumed',
          `Task ${task.title} resumed after a session restart`,
        )
        await this.port.deliverMessage(teamId, message.id)
      }
      const reviews = Object.values(team.tasks).filter(task => {
        if (task.status !== 'review' || queued(task.id)) return false
        const dispute = this.disputeForTask(team, task)
        return dispute !== undefined && whoseTurn(dispute) !== 'user' && whoseTurn(dispute) !== 'none'
      })
      for (const task of reviews) {
        const dispute = this.disputeForTask(team, task)
        if (dispute === undefined) continue
        const messages = this.resumeDisputeMessages(team, task, dispute)
        if (messages.length === 0) continue
        await this.service.updateRuntimeTeam(
          teamId,
          current => ({
            ...current,
            outbox: {
              ...current.outbox,
              ...Object.fromEntries(messages.map(message => [message.id, message])),
            },
          }),
          'team.dispute_resumed',
          `Dispute for ${task.title} resumed after a session restart`,
        )
        for (const message of messages) {
          await this.port.deliverMessage(teamId, message.id)
        }
      }
    })
  }


  private disputeForTask(team: { disputes: Record<string, TeamDispute> }, task: TeamTask): TeamDispute | undefined {
    return task.disputeId === undefined
      ? Object.values(team.disputes).find(dispute => dispute.taskId === task.id)
      : team.disputes[task.disputeId]
  }

  private requireDispute(team: TeamAggregate, task: TeamTask): TeamDispute {
    const dispute = this.disputeForTask(team, task)
    if (dispute === undefined) {
      throw new HiveError('INVALID_REQUEST', 'This task is not part of a dispute')
    }
    return dispute
  }

  /**
   * A reviewed result opens one bounded dispute: independent critics, one
   * rebuttal round, then a judge verdict or an escalation to the user.
   */
  private async openDispute(
    teamId: string,
    team: TeamAggregate,
    task: TeamTask,
    result?: string,
  ): Promise<TaskCommandResult | undefined> {
    const authorSlotId = task.ownerSlotId ?? task.createdBySlotId ?? team.leaderSlotId
    const judge = this.selectJudge(team, authorSlotId)
    const criticSlotIds = Object.values(team.members)
      .filter(member => member.role === 'member'
        && member.id !== authorSlotId
        && member.id !== judge)
      .map(member => member.id)
    if (judge === undefined || criticSlotIds.length === 0) return undefined
    const now = new Date().toISOString()
    const criticLenses = assignCriticLenses(criticSlotIds)
    const base: TeamDispute = {
      id: randomUUID(),
      taskId: task.id,
      status: 'open',
      round: 1,
      maxRounds: 2,
      authorSlotId,
      criticSlotIds,
      ...(judge === undefined ? {} : { judgeSlotId: judge }),
      claims: [],
      submittedCriticIds: [],
      criticLenses,
      transcript: [],
      roundDeadlineAt: new Date(Date.now() + DISPUTE_ROUND_MS).toISOString(),
      createdAt: now,
      updatedAt: now,
    }
    const dispute: TeamDispute = {
      ...base,
      status: 'open',
      updatedAt: now,
    }
    const messages = criticSlotIds.map(criticId => createTaskDispatchMessage({
      team,
      senderSlotId: team.leaderSlotId,
      recipientSlotId: criticId,
      taskId: task.id,
      type: 'challenge',
      content: challengeRequestContent(team, dispute, task, result, criticId),
    }))
    await this.saveDispute(
      teamId,
      task,
      dispute,
      'review',
      messages,
      'team.dispute_opened',
      `Dispute opened for ${task.title}`,
      { ...(result === undefined ? {} : { result }), error: undefined },
    )
    return { taskId: task.id, status: 'review' }
  }

  private async resubmitDispute(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
    result?: string,
  ): Promise<TaskCommandResult> {
    const team = this.service.getTeam(teamId)
    if (dispute.judgeSlotId === undefined) {
      return this.escalateDispute(teamId, task, dispute, 'No judge is available for the next verdict')
    }
    const now = new Date().toISOString()
    const base: TeamDispute = {
      ...dispute,
      updatedAt: now,
      transcript: [...dispute.transcript],
      ...(result === undefined ? {} : {}),
    }
    if (dispute.round >= dispute.maxRounds) {
      const judge = team.members[dispute.judgeSlotId]
      if (judge === undefined) {
        return this.escalateDispute(teamId, task, dispute, 'The appointed judge left the team')
      }
      const next: TeamDispute = { ...base, status: 'rebutted' }
      const message = createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: judge.id,
        taskId: task.id,
        type: 'rebuttal',
        content: judgeRequestContent(team, next, task),
      })
      await this.saveDispute(
        teamId,
        task,
        next,
        'review',
        [message],
        'team.dispute_final_round',
        `Dispute for ${task.title} awaits the final verdict`,
        { ...(result === undefined ? {} : { result }) },
      )
      return { taskId: task.id, status: 'review' }
    }
    const next: TeamDispute = {
      ...base,
      round: dispute.round + 1,
      status: 'open',
      submittedCriticIds: [],
      roundDeadlineAt: new Date(Date.now() + DISPUTE_ROUND_MS).toISOString(),
    }
    const messages = next.criticSlotIds.map(criticId => createTaskDispatchMessage({
      team,
      senderSlotId: team.leaderSlotId,
      recipientSlotId: criticId,
      taskId: task.id,
      type: 'challenge',
      content: challengeRequestContent(team, next, task, result, criticId),
    }))
    await this.saveDispute(
      teamId,
      task,
      next,
      'review',
      messages,
      'team.dispute_reopened',
      `Dispute for ${task.title} entered round ${next.round}`,
      { ...(result === undefined ? {} : { result }) },
    )
    return { taskId: task.id, status: 'review' }
  }

  private async withdrawDispute(teamId: string, dispute: TeamDispute): Promise<void> {
    if (!ACTIVE_DISPUTE_STATUSES.has(dispute.status)) return
    const now = new Date().toISOString()
    await this.service.updateRuntimeTeam(
      teamId,
      current => ({
        ...current,
        disputes: {
          ...current.disputes,
          [dispute.id]: { ...dispute, status: 'withdrawn', updatedAt: now },
        },
      }),
      'team.dispute_withdrawn',
      'Task cancellation withdrew its dispute',
    )
    await this.port.syncDisputeGuards?.(teamId)
  }

  async challengeTask(
    teamId: string,
    callerSlotId: string,
    input: DisputeChallengeInput,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'open' && dispute.status !== 'challenged') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not accepting challenges')
      }
      if (!dispute.criticSlotIds.includes(callerSlotId)) {
        throw new HiveError('INVALID_REQUEST', 'Only an appointed critic may challenge this task')
      }
      if (dispute.submittedCriticIds.includes(callerSlotId)) {
        throw new HiveError('INVALID_REQUEST', 'You already challenged this round')
      }
      const findings = this.readFindings(input)
      const lens = dispute.criticLenses[callerSlotId]
      const claims = findings.map(finding => ({
        id: randomUUID(),
        criticSlotId: callerSlotId,
        round: dispute.round,
        claim: finding.claim,
        severity: finding.severity,
        evidence: finding.evidence,
        why: finding.why,
        check: finding.check,
        ...(lens === undefined ? {} : { lens }),
      }))
      const submittedCriticIds = [...dispute.submittedCriticIds, callerSlotId]
      const allSubmitted = dispute.criticSlotIds.every(id => submittedCriticIds.includes(id))
      const roundClaims = [
        ...dispute.claims.filter(claim => claim.round === dispute.round),
        ...claims,
      ]
      let next: TeamDispute = {
        ...dispute,
        claims: [...dispute.claims, ...claims],
        submittedCriticIds,
        updatedAt: new Date().toISOString(),
      }
      const messages: TeamMessage[] = []
      if (allSubmitted) {
        if (roundClaims.length === 0) {
          next = { ...next, status: 'rebutted' }
          if (next.judgeSlotId === undefined) {
            return await this.escalateAndReport(teamId, task, next, 'No judge is available after a no-findings review')
          }
          const judge = team.members[next.judgeSlotId]
          if (judge === undefined) {
            return await this.escalateAndReport(teamId, task, next, 'The appointed judge left the team')
          }
          messages.push(createTaskDispatchMessage({
            team,
            senderSlotId: team.leaderSlotId,
            recipientSlotId: judge.id,
            taskId: task.id,
            type: 'rebuttal',
            content: judgeRequestContent(team, next, task),
          }))
        } else {
          next = { ...next, status: 'challenged' }
          const author = team.members[next.authorSlotId]
          if (author === undefined) {
            return await this.escalateAndReport(teamId, task, next, 'The task author left the team')
          }
          messages.push(createTaskDispatchMessage({
            team,
            senderSlotId: team.leaderSlotId,
            recipientSlotId: author.id,
            taskId: task.id,
            type: 'challenge',
            content: authorPackageContent(team, next, task),
          }))
        }
      }
      await this.saveDispute(
        teamId,
        task,
        next,
        task.status,
        messages,
        'team.dispute_challenged',
        `Dispute for ${task.title} received a challenge in round ${dispute.round}`,
      )
      return { disputeId: next.id, status: next.status, round: next.round }
    })
  }

  async rebutTask(
    teamId: string,
    callerSlotId: string,
    input: DisputeRebutInput,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'challenged') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not waiting for a rebuttal')
      }
      if (callerSlotId !== dispute.authorSlotId) {
        throw new HiveError('INVALID_REQUEST', 'Only the task author may rebut findings')
      }
      const roundClaims = dispute.claims.filter(claim => claim.round === dispute.round)
      const required = roundClaims.filter(claim => claim.severity !== 'nit')
      const responses = input.responses ?? []
      const seen = new Set<string>()
      for (const response of responses) {
        if (!required.some(claim => claim.id === response.findingId)) {
          throw new HiveError('INVALID_REQUEST', `Finding '${response.findingId}' does not need an answer`)
        }
        if (seen.has(response.findingId)) {
          throw new HiveError('INVALID_REQUEST', `Finding '${response.findingId}' was answered twice`)
        }
        seen.add(response.findingId)
        if (response.decision === 'rebut' && (response.evidence ?? '').trim().length === 0) {
          throw new HiveError(
            'INVALID_REQUEST',
            `A rebuttal for finding '${response.findingId}' needs a new fact: file, test, constraint or quote`,
          )
        }
      }
      const missing = required.filter(claim => !seen.has(claim.id))
      if (missing.length > 0) {
        throw new HiveError(
          'INVALID_REQUEST',
          `Answer every block and change finding: missing ${missing.map(claim => claim.id).join(', ')}`,
        )
      }
      const now = new Date().toISOString()
      const claims = dispute.claims.map(claim => {
        const response = responses.find(item => item.findingId === claim.id)
        return response === undefined
          ? claim
          : {
            ...claim,
            decision: response.decision,
            ...(response.note === undefined ? {} : { decisionNote: response.note }),
            ...(response.evidence === undefined ? {} : { decisionEvidence: response.evidence }),
            decidedAt: now,
          }
      })
      const amended = responses.some(response => response.decision === 'accept' || response.decision === 'amend')
      const next: TeamDispute = {
        ...dispute,
        claims,
        status: 'rebutted',
        updatedAt: now,
      }
      if (amended) {
        await this.saveDispute(
          teamId,
          task,
          next,
          'assigned',
          [],
          'team.dispute_amended',
          `Author accepted findings for ${task.title} and resumes work`,
          { error: undefined },
        )
        return { disputeId: next.id, status: next.status, round: next.round }
      }
      return await this.continueAfterAuthor(teamId, task, next)
    })
  }

  async resolveFinding(
    teamId: string,
    callerSlotId: string,
    input: DisputeResolveInput,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'rebutted') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not waiting for a stand or withdraw')
      }
      const claim = dispute.claims.find(item => item.id === input.findingId)
      if (claim === undefined) {
        throw new HiveError('INVALID_REQUEST', `Unknown finding '${input.findingId}'`)
      }
      if (claim.criticSlotId !== callerSlotId) {
        throw new HiveError('INVALID_REQUEST', 'Only the original critic may stand or withdraw this finding')
      }
      if (!claimsNeedingStance(dispute).some(item => item.id === claim.id)) {
        throw new HiveError('INVALID_REQUEST', `Finding '${input.findingId}' does not need a stance`)
      }
      const now = new Date().toISOString()
      const next: TeamDispute = {
        ...dispute,
        claims: dispute.claims.map(item => item.id === claim.id
          ? {
            ...item,
            stance: input.stance,
            ...(input.note === undefined ? {} : { stanceNote: input.note.trim() }),
            stanceAt: now,
          }
          : item),
        updatedAt: now,
      }
      if (claimsNeedingStance(next).length > 0) {
        await this.saveDispute(
          teamId,
          task,
          next,
          task.status,
          [],
          'team.dispute_stance',
          `Critic ${input.stance === 'stand' ? 'stood by' : 'withdrew'} a finding on ${task.title}`,
        )
        return { disputeId: next.id, status: next.status, round: next.round }
      }
      return await this.continueAfterStance(teamId, task, next)
    })
  }

  async refuteFinding(
    teamId: string,
    callerSlotId: string,
    input: DisputeRefuteInput,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'rebutted') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not waiting for a refutation')
      }
      const claim = dispute.claims.find(item => item.id === input.findingId)
      if (claim === undefined) {
        throw new HiveError('INVALID_REQUEST', `Unknown finding '${input.findingId}'`)
      }
      if (!claimsNeedingRefutation(dispute).some(item => item.id === claim.id)) {
        throw new HiveError('INVALID_REQUEST', `Finding '${input.findingId}' does not need a refutation`)
      }
      if (callerSlotId === claim.criticSlotId) {
        throw new HiveError('INVALID_REQUEST', 'A critic cannot refute its own finding')
      }
      if (callerSlotId === dispute.authorSlotId) {
        throw new HiveError('INVALID_REQUEST', 'The author cannot refute findings on its own work')
      }
      const expected = appointedRefuter(dispute, claim)
      if (expected === undefined || callerSlotId !== expected) {
        throw new HiveError('INVALID_REQUEST', 'Only the appointed refuter may verify this finding')
      }
      if (input.outcome === 'refuted' && (input.evidence ?? '').trim().length === 0) {
        throw new HiveError(
          'INVALID_REQUEST',
          `A refutation of finding '${input.findingId}' needs a new fact: file, test, constraint or quote`,
        )
      }
      const now = new Date().toISOString()
      const next: TeamDispute = {
        ...dispute,
        claims: dispute.claims.map(item => item.id === claim.id
          ? {
            ...item,
            refutation: input.outcome,
            ...(input.evidence === undefined ? {} : { refutationEvidence: input.evidence.trim() }),
            refutationBySlotId: callerSlotId,
            refutationAt: now,
          }
          : item),
        updatedAt: now,
      }
      if (claimsNeedingRefutation(next).length > 0) {
        await this.saveDispute(
          teamId,
          task,
          next,
          task.status,
          [],
          'team.dispute_refuted',
          `A standing finding on ${task.title} was ${input.outcome}`,
        )
        return { disputeId: next.id, status: next.status, round: next.round }
      }
      return await this.continueAfterRefute(teamId, task, next)
    })
  }

  async decideEscalatedDispute(
    teamId: string,
    taskId: string,
    decision: 'accept' | 'reject' | 'cancel',
  ): Promise<TaskCommandResult> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'escalated') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not waiting for a user decision')
      }
      const now = new Date().toISOString()
      if (decision === 'cancel') {
        const next: TeamDispute = {
          ...dispute,
          status: 'withdrawn',
          userDecision: 'cancel',
          updatedAt: now,
        }
        await this.saveDispute(
          teamId,
          task,
          next,
          'cancelled',
          [],
          'team.dispute_user_cancel',
          `User cancelled ${task.title}`,
        )
        return { taskId: task.id, status: 'cancelled' }
      }
      const next: TeamDispute = {
        ...dispute,
        status: 'verdict',
        userDecision: decision,
        updatedAt: now,
        verdict: {
          outcome: decision === 'accept' ? 'accept' : 'reject',
          note: decision === 'accept' ? 'User accepted the disputed result' : 'User sent the work back',
          findings: [],
          bySlotId: 'user',
          at: now,
        },
      }
      const taskStatus: TeamTask['status'] = decision === 'accept' ? 'completed' : 'assigned'
      const author = team.members[next.authorSlotId]
      const messages = author === undefined ? [] : [createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: author.id,
        taskId: task.id,
        type: 'verdict',
        content: decision === 'accept'
          ? `The user accepted the disputed result for "${task.title}". The task is complete.`
          : `The user rejected the disputed result for "${task.title}". Fix the standing findings and resubmit.`,
      })]
      await this.saveDispute(
        teamId,
        task,
        next,
        taskStatus,
        messages,
        decision === 'accept' ? 'team.dispute_user_accept' : 'team.dispute_user_reject',
        `User ${decision === 'accept' ? 'accepted' : 'rejected'} ${task.title}`,
        decision === 'accept'
          ? { error: undefined }
          : { error: 'The user sent this work back after an unresolved dispute' },
      )
      if (decision === 'accept') await this.releaseDependents(teamId, task.id)
      return { taskId: task.id, status: taskStatus }
    })
  }

  async verdictTask(
    teamId: string,
    callerSlotId: string,
    input: DisputeVerdictInput,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; taskStatus: TeamTask['status'] }> {
    return this.serialize(teamId, async () => {
      const team = this.service.getTeam(teamId)
      const task = team.tasks[input.taskId]
      if (task === undefined) throw new HiveError('INVALID_REQUEST', `Unknown task '${input.taskId}'`)
      const dispute = this.requireDispute(team, task)
      if (dispute.status !== 'rebutted') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is not waiting for a verdict')
      }
      const turn = whoseTurn(dispute)
      if (turn === 'critic') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is waiting for the critic to stand or withdraw')
      }
      if (turn === 'refuter') {
        throw new HiveError('INVALID_REQUEST', 'This dispute is waiting for a refutation')
      }
      if (dispute.judgeSlotId === undefined) {
        throw new HiveError('INVALID_REQUEST', 'This dispute has no judge')
      }
      if (callerSlotId !== dispute.judgeSlotId) {
        throw new HiveError('INVALID_REQUEST', 'Only the appointed judge may decide this dispute')
      }
      if (callerSlotId === dispute.authorSlotId) {
        throw new HiveError('INVALID_REQUEST', 'The author cannot judge its own work')
      }
      const blocks = liveStandingBlocks(dispute).filter(claim => claim.refutation === 'stands')
      const findings = input.findings ?? []
      const seen = new Set<string>()
      for (const finding of findings) {
        if (!blocks.some(claim => claim.id === finding.findingId)) {
          throw new HiveError('INVALID_REQUEST', `Finding '${finding.findingId}' is not an open block finding`)
        }
        if (seen.has(finding.findingId)) {
          throw new HiveError('INVALID_REQUEST', `Finding '${finding.findingId}' was decided twice`)
        }
        seen.add(finding.findingId)
      }
      const missing = blocks.filter(claim => !seen.has(claim.id))
      if (missing.length > 0) {
        throw new HiveError(
          'INVALID_REQUEST',
          `Decide every open block finding: missing ${missing.map(claim => claim.id).join(', ')}`,
        )
      }
      if (input.outcome === 'accept-with-changes' && findings.some(finding => !finding.accepted)) {
        throw new HiveError(
          'INVALID_REQUEST',
          'Accept-with-changes needs every block finding marked accepted by the author',
        )
      }
      const note = input.note.trim()
      if (note.length === 0) {
        throw new HiveError('INVALID_REQUEST', 'A verdict needs a short reason')
      }
      const now = new Date().toISOString()
      const next: TeamDispute = {
        ...dispute,
        status: 'verdict',
        updatedAt: now,
        verdict: {
          outcome: input.outcome,
          note,
          findings: findings.map(finding => ({ findingId: finding.findingId, accepted: finding.accepted })),
          bySlotId: callerSlotId,
          at: now,
        },
      }
      const taskStatus: TeamTask['status'] = input.outcome === 'accept' ? 'completed' : 'assigned'
      const author = team.members[next.authorSlotId]
      const messages = author === undefined ? [] : [createTaskDispatchMessage({
        team,
        senderSlotId: callerSlotId,
        recipientSlotId: author.id,
        taskId: task.id,
        type: 'verdict',
        content: `Verdict for "${task.title}": ${input.outcome}\n${note}`,
      })]
      await this.saveDispute(
        teamId,
        task,
        next,
        taskStatus,
        messages,
        'team.dispute_verdict',
        `Dispute for ${task.title} reached a verdict: ${input.outcome}`,
        input.outcome === 'accept'
          ? { error: undefined }
          : { error: `Verdict: ${input.outcome}. ${note}` },
      )
      if (input.outcome === 'accept') await this.releaseDependents(teamId, task.id)
      return { disputeId: next.id, status: next.status, taskStatus }
    })
  }

  private async continueAfterAuthor(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    const pending = claimsNeedingStance(dispute)
    if (pending.length === 0) return await this.continueAfterStance(teamId, task, dispute)
    const team = this.service.getTeam(teamId)
    const messages = whoseTurnSlotIds(dispute).flatMap(slotId => {
      const member = team.members[slotId]
      if (member === undefined) return []
      return [createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: member.id,
        taskId: task.id,
        type: 'rebuttal',
        content: stanceRequestContent(team, dispute, task, slotId),
      })]
    })
    if (messages.length === 0) {
      return await this.escalateAndReport(teamId, task, dispute, 'The appointed critic left before standing or withdrawing')
    }
    await this.saveDispute(
      teamId,
      task,
      dispute,
      'review',
      messages,
      'team.dispute_rebutted',
      `Author rebutted findings for ${task.title}`,
    )
    return { disputeId: dispute.id, status: dispute.status, round: dispute.round }
  }

  private async continueAfterStance(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    const pending = claimsNeedingRefutation(dispute)
    if (pending.length === 0) return await this.continueAfterRefute(teamId, task, dispute)
    const missingRefuter = pending.find(claim => appointedRefuter(dispute, claim) === undefined)
    if (missingRefuter !== undefined) {
      return await this.escalateAndReport(
        teamId,
        task,
        dispute,
        'No independent refuter is available for a standing finding',
      )
    }
    const team = this.service.getTeam(teamId)
    const messages = whoseTurnSlotIds(dispute).flatMap(slotId => {
      const member = team.members[slotId]
      if (member === undefined) return []
      return [createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: member.id,
        taskId: task.id,
        type: 'challenge',
        content: refuteRequestContent(team, dispute, task, slotId),
      })]
    })
    if (messages.length === 0) {
      return await this.escalateAndReport(
        teamId,
        task,
        dispute,
        'The appointed refuter left the team',
      )
    }
    await this.saveDispute(
      teamId,
      task,
      dispute,
      'review',
      messages,
      'team.dispute_standing',
      `Standing findings on ${task.title} await an independent refuter`,
    )
    return { disputeId: dispute.id, status: dispute.status, round: dispute.round }
  }

  private async continueAfterRefute(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    const standing = liveStandingBlocks(dispute).filter(claim => claim.refutation === 'stands')
    if (standing.length > 0 && dispute.round >= dispute.maxRounds) {
      return await this.escalateAndReport(
        teamId,
        task,
        dispute,
        'The second round ended with an unresolved block finding',
      )
    }
    return await this.askJudge(teamId, task, dispute)
  }

  private async askJudge(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    if (dispute.judgeSlotId === undefined) {
      return await this.escalateAndReport(teamId, task, dispute, 'No judge is available for the verdict')
    }
    const team = this.service.getTeam(teamId)
    const judge = team.members[dispute.judgeSlotId]
    if (judge === undefined) {
      return await this.escalateAndReport(teamId, task, dispute, 'The appointed judge left the team')
    }
    const message = createTaskDispatchMessage({
      team,
      senderSlotId: team.leaderSlotId,
      recipientSlotId: judge.id,
      taskId: task.id,
      type: 'rebuttal',
      content: judgeRequestContent(team, dispute, task),
    })
    await this.saveDispute(
      teamId,
      task,
      dispute,
      'review',
      [message],
      'team.dispute_rebutted',
      `Dispute for ${task.title} awaits the judge`,
    )
    return { disputeId: dispute.id, status: dispute.status, round: dispute.round }
  }

  private resumeDisputeMessages(
    team: TeamAggregate,
    task: TeamTask,
    dispute: TeamDispute,
  ): TeamMessage[] {
    const turn = whoseTurn(dispute)
    return whoseTurnSlotIds(dispute).flatMap(slotId => {
      const member = team.members[slotId]
      if (member === undefined) return []
      const content = turn === 'critic' && dispute.status === 'open'
        ? [
          `Resume the adversarial review for "${task.title}" after a session restart.`,
          challengeRequestContent(team, dispute, task, task.result, slotId),
        ].join('\n\n')
        : turn === 'author'
          ? [
            `Resume the rebuttal for "${task.title}" after a session restart.`,
            authorPackageContent(team, dispute, task),
          ].join('\n\n')
          : turn === 'critic'
            ? [
              `Resume stand/withdraw for "${task.title}" after a session restart.`,
              stanceRequestContent(team, dispute, task, slotId),
            ].join('\n\n')
            : turn === 'refuter'
              ? [
                `Resume the independent check for "${task.title}" after a session restart.`,
                refuteRequestContent(team, dispute, task, slotId),
              ].join('\n\n')
              : [
                `Resume the verdict for "${task.title}" after a session restart.`,
                judgeRequestContent(team, dispute, task),
              ].join('\n\n')
      return [createTaskDispatchMessage({
        team,
        senderSlotId: team.leaderSlotId,
        recipientSlotId: member.id,
        taskId: task.id,
        type: turn === 'author' || turn === 'judge' ? 'rebuttal' : 'challenge',
        content,
      })]
    })
  }

  private async escalateDispute(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
    reason: string,
  ): Promise<TaskCommandResult> {
    const now = new Date().toISOString()
    const next: TeamDispute = {
      ...dispute,
      status: 'escalated',
      escalationReason: reason,
      updatedAt: now,
    }
    await this.saveDispute(
      teamId,
      task,
      next,
      'blocked',
      [],
      'team.dispute_escalated',
      `Dispute for ${task.title} escalated`,
      { error: reason },
    )
    return { taskId: task.id, status: 'blocked' }
  }

  private async escalateAndReport(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
    reason: string,
  ): Promise<{ disputeId: string; status: TeamDispute['status']; round: number }> {
    await this.escalateDispute(teamId, task, dispute, reason)
    return { disputeId: dispute.id, status: 'escalated', round: dispute.round }
  }

  private async saveDispute(
    teamId: string,
    task: TeamTask,
    dispute: TeamDispute,
    taskStatus: TeamTask['status'],
    messages: readonly TeamMessage[],
    activity: string,
    summary: string,
    extraTask: Partial<TeamTask> = {},
  ): Promise<void> {
    const now = dispute.updatedAt
    const nextTask: TeamTask = {
      ...task,
      ...extraTask,
      status: taskStatus,
      disputeId: dispute.id,
      revision: task.revision + 1,
      updatedAt: now,
    }
    await this.service.updateRuntimeTeam(
      teamId,
      current => ({
        ...current,
        tasks: { ...current.tasks, [task.id]: nextTask },
        disputes: { ...current.disputes, [dispute.id]: dispute },
        outbox: {
          ...current.outbox,
          ...Object.fromEntries(messages.map(message => [message.id, message])),
        },
      }),
      activity,
      summary,
    )
    for (const message of messages) {
      await this.port.deliverMessage(teamId, message.id)
    }
    await this.port.syncDisputeGuards?.(teamId)
  }

  private readFindings(input: DisputeChallengeInput): Array<{
    claim: string
    severity: 'block' | 'change' | 'nit'
    evidence: string
    why: string
    check: string
  }> {
    const findings = input.findings ?? []
    if (input.noFindings === true) {
      if (findings.length > 0) {
        throw new HiveError('INVALID_REQUEST', 'A no-findings review cannot include findings')
      }
      if ((input.checked ?? []).filter(item => item.trim().length > 0).length === 0) {
        throw new HiveError('INVALID_REQUEST', 'A no-findings review must list what you checked')
      }
      return []
    }
    if (findings.length === 0) {
      throw new HiveError('INVALID_REQUEST', 'Add at least one finding, or declare no-findings with checked items')
    }
    return findings.map(finding => {
      if (finding.severity !== 'block' && finding.severity !== 'change' && finding.severity !== 'nit') {
        throw new HiveError('INVALID_REQUEST', 'Every finding needs severity block, change or nit')
      }
      for (const [label, value] of Object.entries({
        claim: finding.claim,
        evidence: finding.evidence,
        why: finding.why,
        check: finding.check,
      })) {
        if ((value ?? '').trim().length === 0) {
          throw new HiveError('INVALID_REQUEST', `Every finding needs ${label}`)
        }
      }
      if (finding.severity === 'block' && !blockEvidenceOk(finding.evidence)) {
        throw new HiveError(
          'INVALID_REQUEST',
          'A block finding needs evidence with a file path and line, for example src/app.ts:42',
        )
      }
      return {
        claim: finding.claim.trim(),
        severity: finding.severity,
        evidence: finding.evidence.trim(),
        why: finding.why.trim(),
        check: finding.check.trim(),
      }
    })
  }

  private selectJudge(team: TeamAggregate, authorSlotId: string): string | undefined {
    if (authorSlotId !== team.leaderSlotId) return team.leaderSlotId
    const reviewers = Object.values(team.members).filter(member =>
      member.id !== authorSlotId
      && member.role === 'member'
      && /review/i.test(`${member.displayName} ${member.assistantSnapshot.instructions}`))
    return (reviewers[0] ?? Object.values(team.members).find(member =>
      member.id !== authorSlotId && member.role === 'member'))?.id
  }


  /**
   * A round that misses its deadline is closed with the challenges it has, so a
   * silent critic cannot park the author forever.
   */
  async flushDisputeDeadlines(now = Date.now()): Promise<void> {
    for (const team of this.service.listTeams().items) {
      const due = Object.values(team.disputes).filter(dispute =>
        dispute.status === 'open'
        && dispute.roundDeadlineAt !== undefined
        && Date.parse(dispute.roundDeadlineAt) <= now)
      for (const dispute of due) {
        await this.serialize(team.id, async () => {
          const current = this.service.getTeam(team.id)
          const task = current.tasks[dispute.taskId]
          const latest = current.disputes[dispute.id]
          if (task === undefined || latest === undefined) return
          if (latest.status !== 'open') return
          if (latest.roundDeadlineAt === undefined || Date.parse(latest.roundDeadlineAt) > now) return
          const roundClaims = latest.claims.filter(claim => claim.round === latest.round)
          if (latest.submittedCriticIds.length === 0) {
            await this.escalateDispute(
              team.id,
              task,
              latest,
              `No critic answered round ${latest.round} before the deadline`,
            )
            return
          }
          const updatedAt = new Date().toISOString()
          if (roundClaims.length === 0) {
            const next: TeamDispute = { ...latest, status: 'rebutted', updatedAt }
            if (next.judgeSlotId === undefined) {
              await this.escalateDispute(team.id, task, next, 'No judge is available after a no-findings review')
              return
            }
            const judge = current.members[next.judgeSlotId]
            if (judge === undefined) {
              await this.escalateDispute(team.id, task, next, 'The appointed judge left the team')
              return
            }
            const message = createTaskDispatchMessage({
              team: current,
              senderSlotId: current.leaderSlotId,
              recipientSlotId: judge.id,
              taskId: task.id,
              type: 'rebuttal',
              content: judgeRequestContent(current, next, task),
            })
            await this.saveDispute(
              team.id,
              task,
              next,
              task.status,
              [message],
              'team.dispute_round_timeout',
              `Dispute for ${task.title} closed its round on the deadline`,
            )
            return
          }
          const next: TeamDispute = { ...latest, status: 'challenged', updatedAt }
          const author = current.members[next.authorSlotId]
          if (author === undefined) {
            await this.escalateDispute(team.id, task, next, 'The task author left the team')
            return
          }
          const message = createTaskDispatchMessage({
            team: current,
            senderSlotId: current.leaderSlotId,
            recipientSlotId: author.id,
            taskId: task.id,
            type: 'challenge',
            content: authorPackageContent(current, next, task),
          })
          await this.saveDispute(
            team.id,
            task,
            next,
            task.status,
            [message],
            'team.dispute_round_timeout',
            `Dispute for ${task.title} closed its round on the deadline`,
          )
        })
      }
    }
  }

  async sendMemberMessage(
    teamId: string,
    senderSlotId: string,
    recipientSlotId: string,
    rawContent: string,
    type: 'instruction' | 'progress' | 'result' | 'question' | 'warning' = 'progress',
  ): Promise<{ messageId: string; deliveryState: 'delivered' }> {
    const team = this.service.getTeam(teamId)
    const sender = team.members[senderSlotId]
    const recipient = team.members[recipientSlotId]
    if (sender === undefined || recipient === undefined) {
      throw new HiveError('MEMBER_NOT_FOUND', 'Sender or recipient is not a current team member')
    }
    if (senderSlotId !== team.leaderSlotId && recipientSlotId !== team.leaderSlotId && !team.directMemberChat) {
      throw new HiveError('INVALID_REQUEST', 'Direct member-to-member messages are disabled')
    }
    const content = requireMessageContent(rawContent)
    const relay = createUserMessage({
      content: [{ type: 'text', text: `${teamMessageHeader(sender.displayName, sender.id)}\n${content}` }],
      source: AGENT_TEAM_MESSAGE_SOURCE,
    })
    const record = createTeamMessage({
      id: String(relay.id),
      teamId,
      sender: { kind: 'member', id: senderSlotId },
      recipient: recipientSlotId === team.leaderSlotId
        ? { kind: 'leader', slotId: recipientSlotId }
        : { kind: 'member', slotId: recipientSlotId },
      type,
      content,
      idempotencyKey: String(relay.id),
    })
    await this.service.putRuntimeMessage(record)
    try {
      this.port.followup(recipient.sessionId, relay)
      await this.service.putRuntimeMessage({ ...record, deliveryState: 'delivered' })
      return { messageId: record.id, deliveryState: 'delivered' }
    } catch (error) {
      await this.service.putRuntimeMessage({ ...record, deliveryState: 'failed' })
      throw error
    }
  }
}

function blockingDependencies(tasks: Record<string, TeamTask>, dependencyIds: readonly string[]): string[] {
  return dependencyIds.filter(id => {
    const dependency = tasks[id]
    return dependency !== undefined && dependency.status !== 'completed'
  })
}

function requireShortText(value: string, label: string, maxLength: number): string {
  const normalized = value.trim()
  if (normalized.length === 0) throw new HiveError('INVALID_REQUEST', `${label} cannot be empty`)
  if (normalized.length > maxLength) throw new HiveError('INVALID_REQUEST', `${label} is too long`)
  return normalized
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map(value => value.trim()).filter(Boolean))]
}


function challengeRequestContent(
  team: TeamAggregate,
  dispute: TeamDispute,
  task: TeamTask,
  result: string | undefined,
  criticSlotId: string,
): string {
  const lens = dispute.criticLenses[criticSlotId]
  return [
    `Round ${dispute.round}/${dispute.maxRounds} of an adversarial review for task "${task.title}".`,
    `Author: ${team.members[dispute.authorSlotId]?.displayName ?? dispute.authorSlotId}.`,
    lens === undefined ? undefined : lensBrief(lens),
    result === undefined ? undefined : `Author result:\n${result}`,
    task.description.length === 0 ? undefined : `Task description: ${task.description}`,
    'Challenge only this result with team_challenge. Stay inside your lens. Do not read or repeat other critics.',
    'A block finding must quote a file path and line, for example src/app.ts:42.',
    'If you found nothing, call team_challenge with noFindings=true and list exactly what you checked. Agreement without a new check is a role failure.',
    'Do not edit the author files while the dispute is open.',
  ].filter((line): line is string => line !== undefined).join('\n\n')
}

function authorPackageContent(
  team: TeamAggregate,
  dispute: TeamDispute,
  task: TeamTask,
): string {
  const roundClaims = dispute.claims.filter(claim => claim.round === dispute.round)
  return [
    `Findings for task "${task.title}" (round ${dispute.round}/${dispute.maxRounds}).`,
    formatClaims(roundClaims),
    'Answer every block and change finding with team_rebut: exactly one decision per finding id.',
    'accept or amend means you change the work and resubmit; rebut needs a new fact (file, test, constraint or quote).',
    'Do not argue tone. Fix it or bring evidence.',
  ].join('\n\n')
}

function stanceRequestContent(
  team: TeamAggregate,
  dispute: TeamDispute,
  task: TeamTask,
  criticSlotId: string,
): string {
  const mine = claimsNeedingStance(dispute).filter(claim => claim.criticSlotId === criticSlotId)
  return [
    `The author answered your findings on "${task.title}" (round ${dispute.round}/${dispute.maxRounds}).`,
    formatClaims(mine),
    'Call team_resolve_finding on each of your block and change finding ids: stand or withdraw.',
    'Stand if the new fact does not kill the claim. Withdraw if it does. Do not argue tone.',
  ].join('\n\n')
}

function refuteRequestContent(
  team: TeamAggregate,
  dispute: TeamDispute,
  task: TeamTask,
  refuterSlotId: string,
): string {
  const mine = claimsNeedingRefutation(dispute).filter(claim =>
    appointedRefuter(dispute, claim) === refuterSlotId)
  return [
    `Independent check for "${task.title}" (round ${dispute.round}/${dispute.maxRounds}).`,
    'You see only these standing claims. Do not read the rest of the discussion.',
    formatClaims(mine, { evidenceOnly: true }),
    'Call team_refute on each finding id: stands, or refuted with a new fact (file, test, constraint or quote).',
    'Empty evidence does not count. You cannot refute a finding you authored.',
  ].join('\n\n')
}

function judgeRequestContent(
  team: TeamAggregate,
  dispute: TeamDispute,
  task: TeamTask,
): string {
  const standing = liveStandingBlocks(dispute).filter(claim => claim.refutation === 'stands')
  const author = team.members[dispute.authorSlotId]?.displayName ?? dispute.authorSlotId
  return [
    `Judge the dispute for task "${task.title}" (round ${dispute.round}/${dispute.maxRounds}).`,
    `Author: ${author}.`,
    standing.length === 0
      ? 'No standing block findings remain. Issue team_verdict accept unless you have a concrete reason to reject.'
      : formatClaims(standing),
    'Use team_verdict with accept, accept-with-changes or reject. Decide every standing block finding by id.',
    'Do not average positions and do not accept a side without evidence.',
  ].join('\n\n')
}

function formatClaims(
  claims: TeamDispute['claims'],
  options: { evidenceOnly?: boolean } = {},
): string {
  if (claims.length === 0) return 'No findings were raised in this round.'
  return claims.map(claim => [
    `- finding ${claim.id} [${claim.severity}${claim.lens === undefined ? '' : `/${claim.lens}`}] by ${claim.criticSlotId}`,
    `  claim: ${claim.claim}`,
    `  evidence: ${claim.evidence}`,
    options.evidenceOnly === true ? undefined : `  why wrong or risky: ${claim.why}`,
    options.evidenceOnly === true ? undefined : `  check: ${claim.check}`,
    claim.decision === undefined
      ? undefined
      : `  author decision: ${claim.decision}${claim.decisionEvidence === undefined ? '' : ` — ${claim.decisionEvidence}`}`,
    claim.stance === undefined ? undefined : `  critic stance: ${claim.stance}`,
    claim.refutation === undefined ? undefined : `  refutation: ${claim.refutation}`,
  ].filter((line): line is string => line !== undefined).join('\n')).join('\n')
}
