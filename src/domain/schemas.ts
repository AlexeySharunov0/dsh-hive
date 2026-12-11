import { z } from 'zod'

const isoDate = z.iso.datetime({ offset: true })
const nonEmpty = z.string().trim().min(1)

export const assistantSnapshotSchema = z.object({
  assistantId: nonEmpty,
  revision: z.int().positive(),
  name: nonEmpty,
  instructions: z.string(),
  provider: nonEmpty,
  model: nonEmpty,
  reasoningEffort: nonEmpty.optional(),
  fallbackProvider: nonEmpty.optional(),
  fallbackModel: nonEmpty.optional(),
  agentPresetId: nonEmpty,
  permissionPresetId: nonEmpty,
  skillAllowlist: z.array(nonEmpty),
  mcpServers: z.array(nonEmpty),
}).strict()

export const assistantTemplateSchema = z.object({
  schemaVersion: z.literal(1),
  id: nonEmpty,
  name: nonEmpty,
  description: z.string().optional(),
  icon: z.string().optional(),
  instructions: z.string(),
  provider: nonEmpty,
  model: nonEmpty,
  reasoningEffort: nonEmpty.optional(),
  fallbackProvider: nonEmpty.optional(),
  fallbackModel: nonEmpty.optional(),
  agentPresetId: nonEmpty,
  permissionPresetId: nonEmpty,
  skillAllowlist: z.array(nonEmpty),
  mcpServers: z.array(nonEmpty),
  revision: z.int().positive(),
  createdAt: isoDate,
  updatedAt: isoDate,
}).strict()

export const memberRuntimeStateSchema = z.enum([
  'offline',
  'starting',
  'idle',
  'running',
  'waiting_approval',
  'error',
])

export const teamMemberSlotSchema = z.object({
  id: nonEmpty,
  assistantId: nonEmpty,
  displayName: nonEmpty,
  role: z.enum(['leader', 'member']),
  assistantSnapshot: assistantSnapshotSchema,
  permissionPresetId: nonEmpty,
  reasoningEffort: nonEmpty.optional(),
  sessionId: nonEmpty,
  desiredState: z.enum(['online', 'offline', 'removing']),
  lastRuntimeState: memberRuntimeStateSchema,
  joinedAt: isoDate,
}).strict()

export const retiredMemberSessionSchema = z.object({
  formerSlotId: nonEmpty,
  sessionId: nonEmpty,
  displayName: nonEmpty,
  removedAt: isoDate,
}).strict()

export const teamTaskSchema = z.object({
  id: nonEmpty,
  title: nonEmpty,
  description: z.string(),
  status: z.enum(['pending', 'assigned', 'running', 'blocked', 'review', 'completed', 'failed', 'cancelled']),
  ownerSlotId: nonEmpty.optional(),
  createdBySlotId: nonEmpty.optional(),
  dependencyIds: z.array(nonEmpty),
  fileScopes: z.array(nonEmpty),
  requiresApproval: z.boolean().optional(),
  approval: z.enum(['pending', 'approved', 'rejected']).optional(),
  disputeId: nonEmpty.optional(),
  result: z.string().optional(),
  error: z.string().optional(),
  revision: z.int().positive(),
  createdAt: isoDate,
  updatedAt: isoDate,
}).strict()


export const disputeLensSchema = z.enum(['correctness', 'tests', 'security'])

export const disputeClaimSchema = z.object({
  id: nonEmpty,
  criticSlotId: nonEmpty,
  round: z.int().positive(),
  claim: nonEmpty,
  severity: z.enum(['block', 'change', 'nit']),
  evidence: nonEmpty,
  why: nonEmpty,
  check: nonEmpty,
  lens: disputeLensSchema.optional(),
  decision: z.enum(['accept', 'rebut', 'amend']).optional(),
  decisionNote: z.string().optional(),
  decisionEvidence: z.string().optional(),
  decidedAt: isoDate.optional(),
  stance: z.enum(['stand', 'withdraw']).optional(),
  stanceNote: z.string().optional(),
  stanceAt: isoDate.optional(),
  refutation: z.enum(['stands', 'refuted', 'void']).optional(),
  refutationEvidence: z.string().optional(),
  refutationBySlotId: nonEmpty.optional(),
  refutationAt: isoDate.optional(),
}).strict()

export const disputeVerdictSchema = z.object({
  outcome: z.enum(['accept', 'accept-with-changes', 'reject']),
  note: z.string(),
  findings: z.array(z.object({
    findingId: nonEmpty,
    accepted: z.boolean(),
  }).strict()),
  bySlotId: nonEmpty,
  at: isoDate,
}).strict()

export const teamDisputeSchema = z.object({
  id: nonEmpty,
  taskId: nonEmpty,
  status: z.enum(['open', 'challenged', 'rebutted', 'verdict', 'escalated', 'withdrawn']),
  round: z.int().positive(),
  maxRounds: z.int().positive(),
  authorSlotId: nonEmpty,
  criticSlotIds: z.array(nonEmpty),
  judgeSlotId: nonEmpty.optional(),
  claims: z.array(disputeClaimSchema),
  submittedCriticIds: z.array(nonEmpty),
  criticLenses: z.record(z.string(), disputeLensSchema).default({}),
  transcript: z.array(nonEmpty),
  verdict: disputeVerdictSchema.optional(),
  escalationReason: z.string().optional(),
  userDecision: z.enum(['accept', 'reject', 'cancel']).optional(),
  roundDeadlineAt: isoDate.optional(),
  createdAt: isoDate,
  updatedAt: isoDate,
}).strict()

export const teamMessageSchema = z.object({
  schemaVersion: z.literal(1),
  id: nonEmpty,
  teamId: nonEmpty,
  sender: z.object({
    kind: z.enum(['user', 'member', 'system']),
    id: nonEmpty,
  }).strict(),
  recipient: z.object({
    kind: z.enum(['leader', 'member', 'broadcast']),
    slotId: nonEmpty.optional(),
  }).strict(),
  type: z.enum(['instruction', 'progress', 'result', 'question', 'warning', 'system', 'challenge', 'rebuttal', 'verdict']),
  content: z.string(),
  relatedTaskId: nonEmpty.optional(),
  deliveryState: z.enum(['queued', 'delivered', 'failed']),
  idempotencyKey: nonEmpty,
  createdAt: isoDate,
}).strict()

export const teamAggregateSchema = z.object({
  schemaVersion: z.literal(1),
  id: nonEmpty,
  name: nonEmpty,
  workspaceId: nonEmpty,
  workspacePath: nonEmpty,
  leaderSlotId: nonEmpty,
  state: z.enum([
    'draft',
    'starting',
    'active',
    'ownership_conflict',
    'deleting',
    'delete_blocked',
    'error',
  ]),
  directMemberChat: z.boolean(),
  disputeProtocol: z.boolean().default(true),
  disputes: z.record(z.string(), teamDisputeSchema).default({}),
  memoryEnabled: z.boolean().optional(),
  members: z.record(z.string(), teamMemberSlotSchema),
  retiredSessions: z.record(z.string(), retiredMemberSessionSchema),
  tasks: z.record(z.string(), teamTaskSchema),
  outbox: z.record(z.string(), teamMessageSchema),
  revision: z.int().positive(),
  createdAt: isoDate,
  updatedAt: isoDate,
}).strict()

export const teamActivitySchema = z.object({
  schemaVersion: z.literal(1),
  id: nonEmpty,
  teamId: nonEmpty,
  kind: nonEmpty,
  entityId: nonEmpty.optional(),
  summary: z.string(),
  revision: z.int().nonnegative(),
  createdAt: isoDate,
}).strict()

export const createAssistantInputSchema = assistantTemplateSchema.pick({
  name: true,
  description: true,
  icon: true,
  instructions: true,
  provider: true,
  model: true,
  reasoningEffort: true,
  fallbackProvider: true,
  fallbackModel: true,
  agentPresetId: true,
  permissionPresetId: true,
  skillAllowlist: true,
  mcpServers: true,
})

export const updateAssistantInputSchema = createAssistantInputSchema.partial().strict()

export const createTeamMemberInputSchema = z.object({
  assistantId: nonEmpty,
  role: z.enum(['leader', 'member']),
}).strict()

export const addTeamMemberInputSchema = createTeamMemberInputSchema.omit({ role: true }).strict()

export const addTeamMembersInputSchema = z.object({
  assistants: z.array(addTeamMemberInputSchema).min(1),
}).strict()

export const createTeamDraftInputSchema = z.object({
  name: nonEmpty,
  workspaceId: nonEmpty,
  directMemberChat: z.boolean().optional(),
  disputeProtocol: z.boolean().optional(),
  members: z.array(createTeamMemberInputSchema).min(1),
}).strict()

export const cloneTeamInputSchema = z.object({
  name: nonEmpty,
  workspaceId: nonEmpty,
}).strict()
