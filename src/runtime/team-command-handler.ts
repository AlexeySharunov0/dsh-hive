import { randomUUID } from 'node:crypto'
import { createUserMessage, type UserMessage } from '@deepseek-ai/dsh-llm'
import { HiveError } from '../domain/errors.js'
import { AGENT_TEAM_MESSAGE_SOURCE } from '../domain/message-source.js'
import type { TeamTask } from '../domain/types.js'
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
}

export interface TaskCommandResult {
  taskId: string
  status: string
  deliveryState?: 'queued' | 'delivered'
  blockedBy?: string[]
  awaitingApproval?: boolean
}

export interface TaskDraftInput {
  title: string
  description?: string
  ownerSlotId?: string
  fileScopes?: string[]
  dependencyIds?: string[]
  requiresApproval?: boolean
}

export class TeamCommandHandler {
  constructor(
    private readonly service: HiveService,
    private readonly port: TeamCommandPort,
  ) {}

  async createTask(
    teamId: string,
    creatorSlotId: string,
    input: TaskDraftInput,
  ): Promise<TaskCommandResult> {
    const team = this.service.getTeam(teamId)
    if (team.leaderSlotId !== creatorSlotId) {
      throw new HiveError('INVALID_REQUEST', 'Only the current team leader may create tasks')
    }
    return this.insertTask(teamId, creatorSlotId, input)
  }

  /**
   * Tasks created from the workbench. The user already knows the team, so they
   * may address any member directly and no approval round-trip is needed.
   */
  async createUserTask(teamId: string, input: TaskDraftInput): Promise<TaskCommandResult> {
    const team = this.service.getTeam(teamId)
    return this.insertTask(teamId, team.leaderSlotId, { ...input, requiresApproval: false })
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
      status: 'pending' | 'assigned' | 'running' | 'blocked' | 'completed' | 'failed' | 'cancelled'
      result?: string
      error?: string
      ownerSlotId?: string
    },
  ): Promise<TaskCommandResult> {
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
    const nextOwnerSlotId = input.ownerSlotId ?? task.ownerSlotId
    const ownerChanged = input.ownerSlotId !== undefined && input.ownerSlotId !== task.ownerSlotId
    const gated = task.requiresApproval === true && task.approval !== 'approved'
    const shouldDispatchAssignment = ownerChanged
      && nextOwnerSlotId !== undefined
      && nextOwnerSlotId !== callerSlotId
      && !gated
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
    if (input.status === 'completed' || input.status === 'failed' || input.status === 'cancelled') {
      await this.releaseDependents(teamId, input.taskId)
    }
    if (notification === undefined) return { taskId: input.taskId, status: input.status }
    const delivered = await this.port.deliverMessage(teamId, notification.id)
    return {
      taskId: input.taskId,
      status: input.status,
      deliveryState: delivered ? 'delivered' : 'queued',
    }
  }

  /** Approve or reject a task that was created behind a review gate. */
  async decideApproval(
    teamId: string,
    taskId: string,
    decision: 'approve' | 'reject',
  ): Promise<TaskCommandResult> {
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
    if (assignment === undefined) return { taskId, status: 'assigned', awaitingApproval: false }
    const delivered = await this.port.deliverMessage(teamId, assignment.id)
    return {
      taskId,
      status: 'assigned',
      awaitingApproval: false,
      deliveryState: delivered ? 'delivered' : 'queued',
    }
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
      && task.requiresApproval !== true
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
