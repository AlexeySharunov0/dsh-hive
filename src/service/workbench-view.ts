import { whoseTurn, whoseTurnSlotIds } from '../domain/dispute.js'
import type { TeamActivity, TeamAggregate, TeamDispute, TeamTask } from '../domain/types.js'
import type {
  MemberConversationView,
  MemberUsageView,
  TeamActivityView,
  TeamMemoryView,
  TeamTaskDisputeView,
  TeamTaskView,
  TeamUsageView,
  WorkspaceConflictView,
} from '../transport/contracts.js'
import type { ConversationNode } from '../transport/contracts.js'

const FILE_TOOL_PATTERN = /^(write|edit|apply_patch|multi_edit|str_replace|create_file|patch)$/i
const PATH_KEYS = ['path', 'file_path', 'filePath', 'file', 'target'] as const
const CONFLICT_WINDOW_MS = 30 * 60 * 1000
const ACTIVITY_LIMIT = 200

export function buildTaskViews(team: TeamAggregate): TeamTaskView[] {
  return Object.values(team.tasks)
    .map(task => toTaskView(team, task))
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function toTaskView(team: TeamAggregate, task: TeamTask): TeamTaskView {
  const blockedBy = task.dependencyIds.filter(id => {
    const dependency = team.tasks[id]
    return dependency !== undefined && dependency.status !== 'completed'
  })
  const dispute = task.disputeId === undefined
    ? Object.values(team.disputes).find(item => item.taskId === task.id)
    : team.disputes[task.disputeId]
  return {
    id: task.id,
    title: task.title,
    description: task.description,
    status: task.status,
    ...(task.ownerSlotId === undefined ? {} : { ownerSlotId: task.ownerSlotId }),
    ...(task.createdBySlotId === undefined ? {} : { createdBySlotId: task.createdBySlotId }),
    dependencyIds: [...task.dependencyIds],
    blockedBy,
    fileScopes: [...task.fileScopes],
    requiresApproval: task.requiresApproval === true,
    ...(task.approval === undefined ? {} : { approval: task.approval }),
    ...(task.result === undefined ? {} : { result: task.result }),
    ...(task.error === undefined ? {} : { error: task.error }),
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    ...(dispute === undefined ? {} : { dispute: toDisputeView(dispute) }),
  }
}

function toDisputeView(dispute: TeamDispute): TeamTaskDisputeView {
  return {
    id: dispute.id,
    status: dispute.status,
    round: dispute.round,
    maxRounds: dispute.maxRounds,
    whoseTurn: whoseTurn(dispute),
    whoseTurnSlotIds: whoseTurnSlotIds(dispute),
    criticLenses: Object.entries(dispute.criticLenses).map(([slotId, lens]) => ({ slotId, lens })),
    ...(dispute.escalationReason === undefined ? {} : { escalationReason: dispute.escalationReason }),
    ...(dispute.userDecision === undefined ? {} : { userDecision: dispute.userDecision }),
    claims: dispute.claims.map(claim => ({
      id: claim.id,
      criticSlotId: claim.criticSlotId,
      ...(claim.lens === undefined ? {} : { lens: claim.lens }),
      severity: claim.severity,
      claim: claim.claim,
      evidence: claim.evidence,
      why: claim.why,
      check: claim.check,
      ...(claim.decision === undefined ? {} : { decision: claim.decision }),
      ...(claim.stance === undefined ? {} : { stance: claim.stance }),
      ...(claim.refutation === undefined ? {} : { refutation: claim.refutation }),
    })),
  }
}

export function toActivityViews(activities: readonly TeamActivity[]): TeamActivityView[] {
  return activities
    .slice(-ACTIVITY_LIMIT)
    .reverse()
    .map(activity => ({
      id: activity.id,
      kind: activity.kind,
      summary: activity.summary,
      ...(activity.entityId === undefined ? {} : { entityId: activity.entityId }),
      createdAt: activity.createdAt,
    }))
}

export function buildUsage(conversations: readonly MemberConversationView[]): TeamUsageView {
  const members: MemberUsageView[] = conversations.map(conversation => {
    const usage = conversation.contextUsage
    return {
      slotId: conversation.slotId,
      usedTokens: usage?.usedTokens ?? 0,
      inputTokens: usage?.inputTokens ?? 0,
      outputTokens: usage?.outputTokens ?? 0,
      cacheReadTokens: usage?.cacheReadTokens ?? 0,
      cacheWriteTokens: usage?.cacheWriteTokens ?? 0,
      reasoningTokens: usage?.reasoningTokens ?? 0,
      ...(usage?.contextWindow === undefined ? {} : { contextWindow: usage.contextWindow }),
    }
  })
  return {
    members,
    total: members.reduce((total, member) => ({
      usedTokens: total.usedTokens + member.usedTokens,
      inputTokens: total.inputTokens + member.inputTokens,
      outputTokens: total.outputTokens + member.outputTokens,
      cacheReadTokens: total.cacheReadTokens + member.cacheReadTokens,
      cacheWriteTokens: total.cacheWriteTokens + member.cacheWriteTokens,
    }), {
      usedTokens: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
    }),
  }
}

/**
 * Two members touching the same file within the window usually means a stale
 * read or an overwritten edit, so the workbench surfaces it before the merge.
 */
export function findWorkspaceConflicts(
  conversations: readonly MemberConversationView[],
  now = Date.now(),
): WorkspaceConflictView[] {
  const byPath = new Map<string, Map<string, number>>()
  for (const conversation of conversations) {
    for (const node of conversation.nodes) {
      if (node.kind !== 'tool' || node.status === 'error') continue
      if (!FILE_TOOL_PATTERN.test(node.name)) continue
      const path = filePathOf(node)
      if (path === undefined) continue
      const slots = byPath.get(path) ?? new Map<string, number>()
      slots.set(conversation.slotId, Math.max(slots.get(conversation.slotId) ?? 0, node.time))
      byPath.set(path, slots)
    }
  }
  const conflicts: WorkspaceConflictView[] = []
  for (const [path, slots] of byPath) {
    if (slots.size < 2) continue
    const times = [...slots.values()]
    const updatedAt = new Date(Math.max(...times)).toISOString()
    if (now - Math.max(...times) > CONFLICT_WINDOW_MS) continue
    conflicts.push({ path, slotIds: [...slots.keys()], updatedAt })
  }
  return conflicts.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)).slice(0, 20)
}

function filePathOf(node: Extract<ConversationNode, { kind: 'tool' }>): string | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(node.arguments)
  } catch {
    return undefined
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined
  for (const key of PATH_KEYS) {
    const value = (parsed as Record<string, unknown>)[key]
    if (typeof value === 'string' && value.trim().length > 0) return value.trim()
  }
  return undefined
}

export function buildMemoryView(
  team: TeamAggregate,
  memory: { content: string; bytes: number; updatedAt?: string },
  limitBytes: number,
): TeamMemoryView {
  return {
    enabled: team.memoryEnabled !== false,
    bytes: memory.bytes,
    limitBytes,
    content: memory.content,
    ...(memory.updatedAt === undefined ? {} : { updatedAt: memory.updatedAt }),
  }
}
