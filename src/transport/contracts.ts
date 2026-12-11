import type {
  AddTeamMemberInput,
  AssistantTemplate,
  CloneTeamInput,
  CreateAssistantInput,
  CreateTeamDraftInput,
  TeamAggregate,
  TeamMessage,
  UpdateAssistantInput,
} from '../domain/types.js'

export const HIVE_API_PATH = '/dsh-hive/api'
export const HIVE_EVENTS_PATH = '/dsh-hive/events'
export const HIVE_UPLOAD_PATH = '/dsh-hive/upload'

export const HIVE_METHODS = [
  'catalog.get',
  'catalog.model.get',
  'skill.catalog',
  'mcp.catalog',
  'assistant.list',
  'assistant.get',
  'assistant.create',
  'assistant.update',
  'assistant.clone',
  'assistant.delete',
  'assistant.builder.list',
  'assistant.builder.draft.get',
  'assistant.builder.draft.configure',
  'assistant.builder.start',
  'assistant.builder.get',
  'assistant.builder.configure',
  'assistant.builder.send',
  'assistant.builder.interaction.respond',
  'assistant.builder.stop',
  'assistant.builder.archive',
  'team.list',
  'team.get',
  'team.createDraft',
  'team.clone',
  'team.start',
  'team.addMember',
  'team.addMembers',
  'team.removeMember',
  'team.changeLeader',
  'team.reset',
  'team.message.list',
  'team.message.send',
  'team.workbench.get',
  'team.member.stop',
  'team.interaction.respond',
  'team.member.setPermissionPreset',
  'team.member.setReasoningEffort',
  'team.workspace.list',
  'team.workspace.search',
  'team.workspace.changes',
  'team.workspace.diff',
  'workspace.pick',
  'team.dissolve',
  'team.ui.setVisible',
  'team.task.create',
  'team.task.decide',
  'team.task.cancel',
  'team.dispute.decide',
  'team.workspace.read',
  'team.memory.set',
  'team.templates',
  'team.createFromTemplate',
  'team.export',
  'team.import',
  'team.forceDetach',
  'team.forceDelete',
  'system.health',
] as const

export type HiveMethod = typeof HIVE_METHODS[number]

export type AssistantView = AssistantTemplate
export type TeamView = TeamAggregate

export interface PageView<T> {
  items: T[]
  total: number
}

export interface CatalogView {
  providers: Array<{ id: string; name: string }>
  models: Record<string, Array<{ id: string; name: string; description?: string }>>
  agentPresets: Array<{ id: string; name: string; description?: string; broken?: string }>
  permissionPresets: Array<{ value: string; name: string; description?: string }>
  workspaces: Array<{ id: string; path: string; title: string; status: 'ok' | 'missing-dir' }>
}

export interface ModelCapabilitiesView {
  provider: string
  model: string
  reasoning?: {
    efforts: Array<{ id: string; name: string; description?: string }>
    defaultEffort?: string
  }
}

export interface SkillCatalogView {
  agentPresetId: string
  skills: Array<{
    name: string
    description: string
    source: string
    modelInvocable: boolean
    userInvocable: boolean
  }>
}

export interface McpCatalogView {
  agentPresetId: string
  servers: Array<{
    name: string
    tools: Array<{ name: string; description: string }>
  }>
}

export type ConversationNode =
  | {
    id: string
    kind: 'user' | 'assistant'
    seq: number
    time: number
    text: string
    reasoning?: string
    reasoningStartedAt?: number
    reasoningCompletedAt?: number
    streaming?: boolean
  }
  | {
    id: string
    kind: 'team-message'
    seq: number
    time: number
    text: string
    senderName: string
    senderId: string
    senderRole: 'leader' | 'member' | 'system'
    messageType: 'instruction' | 'progress' | 'result' | 'question' | 'warning' | 'system' | 'challenge' | 'rebuttal' | 'verdict'
    relatedTaskId?: string
  }
  | {
    id: string
    kind: 'tool'
    seq: number
    time: number
    callId: string
    name: string
    arguments: string
    status: 'running' | 'success' | 'error'
    result?: string
    error?: string
  }
  | {
    id: string
    kind: 'notice'
    seq: number
    time: number
    tone: 'neutral' | 'error' | 'warning'
    text: string
  }

export interface QuestionOptionView {
  label: string
  description?: string
}

export interface QuestionItemView {
  id: string
  question: string
  detail?: string
  header?: string
  options?: QuestionOptionView[]
  multiSelect?: boolean
  intent?: {
    kind: 'plan-review'
    approve: string
  }
}

export type PendingInteractionView =
  | {
    id: string
    kind: 'question'
    questions: QuestionItemView[]
  }
  | {
    id: string
    kind: 'approval'
    approvalId: string
    toolName: string
    callId?: string
    reason?: string
  }

export interface QuestionAnswerView {
  id: string
  selected: string[]
  custom?: string
}

export type InteractionResponseInput =
  | {
    kind: 'question'
    answers: QuestionAnswerView[]
  }
  | {
    kind: 'approval'
    outcome: 'allowed-once' | 'rejected'
  }

export interface MemberConversationView {
  slotId: string
  sessionId: string
  throughSeq: number
  status: 'offline' | 'starting' | 'idle' | 'running' | 'waiting_approval' | 'error'
  nodes: ConversationNode[]
  /** True when `nodes` only carries additions and updates since the last push. */
  incremental?: boolean
  pendingInteractions: PendingInteractionView[]
  contextUsage?: {
    usedTokens: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
    reasoningTokens: number
    contextWindow?: number
  }
}

export interface TeamTaskDisputeClaimView {
  id: string
  criticSlotId: string
  lens?: 'correctness' | 'tests' | 'security'
  severity: 'block' | 'change' | 'nit'
  claim: string
  evidence: string
  why: string
  check: string
  decision?: 'accept' | 'rebut' | 'amend'
  stance?: 'stand' | 'withdraw'
  refutation?: 'stands' | 'refuted' | 'void'
}

export interface TeamTaskDisputeView {
  id: string
  status: 'open' | 'challenged' | 'rebutted' | 'verdict' | 'escalated' | 'withdrawn'
  round: number
  maxRounds: number
  whoseTurn: 'critic' | 'author' | 'refuter' | 'judge' | 'user' | 'none'
  whoseTurnSlotIds: string[]
  criticLenses: Array<{ slotId: string; lens: 'correctness' | 'tests' | 'security' }>
  escalationReason?: string
  userDecision?: 'accept' | 'reject' | 'cancel'
  claims: TeamTaskDisputeClaimView[]
}

export interface TeamTaskView {
  id: string
  title: string
  description: string
  status: 'pending' | 'assigned' | 'running' | 'blocked' | 'review' | 'completed' | 'failed' | 'cancelled'
  ownerSlotId?: string
  createdBySlotId?: string
  dependencyIds: string[]
  blockedBy: string[]
  fileScopes: string[]
  requiresApproval: boolean
  approval?: 'pending' | 'approved' | 'rejected'
  result?: string
  error?: string
  createdAt: string
  updatedAt: string
  dispute?: TeamTaskDisputeView
}

export interface TeamActivityView {
  id: string
  kind: string
  summary: string
  entityId?: string
  createdAt: string
}

export interface MemberUsageView {
  slotId: string
  usedTokens: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  reasoningTokens: number
  contextWindow?: number
}

export interface TeamUsageView {
  members: MemberUsageView[]
  total: {
    usedTokens: number
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    cacheWriteTokens: number
  }
}

export interface WorkspaceConflictView {
  path: string
  slotIds: string[]
  updatedAt: string
}

export interface TeamMemoryView {
  enabled: boolean
  bytes: number
  limitBytes: number
  content: string
  updatedAt?: string
}

export interface TeamWorkbenchView {
  schemaVersion: 1
  teamId: string
  revision: number
  conversations: MemberConversationView[]
  tasks: TeamTaskView[]
  activities: TeamActivityView[]
  usage: TeamUsageView
  conflicts: WorkspaceConflictView[]
  memory: TeamMemoryView
}

export interface AssistantBuilderConversationView {
  schemaVersion: 1
  sessionId: string
  status: 'starting' | 'idle' | 'running' | 'error'
  throughSeq: number
  nodes: ConversationNode[]
  pendingInteractions: PendingInteractionView[]
  configuration: {
    provider: string
    model: string
    agentPresetId: string
    permissionPresetId: string
  }
}

export interface AssistantBuilderConversationSummary {
  sessionId: string
  title: string
  createdAt: string
  updatedAt: string
  state: 'new' | 'in_progress' | 'completed'
}

export interface AssistantBuilderConversationListView {
  items: AssistantBuilderConversationSummary[]
  total: number
}

export interface AssistantBuilderDraftView {
  schemaVersion: 1
  configuration: AssistantBuilderConversationView['configuration']
}

export interface WorkspaceEntryView {
  name: string
  path: string
  kind: 'file' | 'directory' | 'symlink'
}

export interface WorkspaceGitChangeView {
  path: string
  originalPath?: string
  kind: 'added' | 'copied' | 'deleted' | 'modified' | 'renamed' | 'type-changed' | 'unmerged' | 'untracked'
  staged: boolean
  unstaged: boolean
  indexCode: string
  workTreeCode: string
}

export interface WorkspaceGitStatusView {
  state: 'repository' | 'not-repository'
  changes: WorkspaceGitChangeView[]
  truncated: boolean
}

export interface WorkspaceGitDiffView {
  path: string
  scope: 'staged' | 'unstaged'
  layout: 'unified' | 'split'
  theme: 'light' | 'dark'
  html: string
  binary: boolean
}

export interface WorkspaceUploadView {
  name: string
  path: string
  bytes: number
}

export interface WorkspaceFileView {
  path: string
  kind: 'text' | 'binary' | 'missing'
  bytes: number
  truncated: boolean
  content: string
}

export interface TeamTemplateView {
  id: string
  name: string
  description: string
  members: Array<{
    role: 'leader' | 'member'
    roleName: string
    instructions: string
    permissionPresetId: string
    agentPresetId?: string
  }>
}

export interface TeamExportView {
  schemaVersion: 1
  exportedAt: string
  team: { name: string; directMemberChat: boolean }
  assistants: Array<{
    name: string
    description?: string
    instructions: string
    provider: string
    model: string
    reasoningEffort?: string
    agentPresetId: string
    permissionPresetId: string
    skillAllowlist: string[]
    mcpServers: string[]
    role: 'leader' | 'member'
  }>
}

export interface HealthCheckView {
  id: string
  status: 'ok' | 'warn' | 'error'
  detail: string
}

export interface HealthReportView {
  pluginVersion: string
  hostVersion?: string
  nodeVersion: string
  platform: string
  checks: HealthCheckView[]
  counts: { teams: number; members: number; messages: number; activities: number }
  watchers: number
  sseClients: number
}

export interface HiveRequestMap {
  'catalog.get': { payload: undefined; result: CatalogView }
  'catalog.model.get': {
    payload: { provider: string; model: string }
    result: ModelCapabilitiesView
  }
  'skill.catalog': { payload: { agentPresetId: string }; result: SkillCatalogView }
  'mcp.catalog': { payload: { agentPresetId: string }; result: McpCatalogView }
  'assistant.list': { payload: undefined; result: PageView<AssistantView> }
  'assistant.get': { payload: { id: string }; result: AssistantView }
  'assistant.create': { payload: CreateAssistantInput; result: AssistantView }
  'assistant.update': { payload: { id: string; value: UpdateAssistantInput }; result: AssistantView }
  'assistant.clone': { payload: { id: string; name?: string }; result: AssistantView }
  'assistant.delete': { payload: { id: string }; result: null }
  'assistant.builder.list': { payload: undefined; result: AssistantBuilderConversationListView }
  'assistant.builder.draft.get': { payload: undefined; result: AssistantBuilderDraftView }
  'assistant.builder.draft.configure': {
    payload: { provider: string; model: string }
    result: AssistantBuilderDraftView
  }
  'assistant.builder.start': {
    payload: { provider: string; model: string; content: string; locale?: 'en' | 'zh' | 'ru' }
    result: AssistantBuilderConversationView
  }
  'assistant.builder.get': { payload: { sessionId: string }; result: AssistantBuilderConversationView }
  'assistant.builder.configure': {
    payload: { sessionId: string; provider: string; model: string }
    result: AssistantBuilderConversationView
  }
  'assistant.builder.send': {
    payload: { sessionId: string; content: string }
    result: { messageId: string }
  }
  'assistant.builder.interaction.respond': {
    payload: {
      sessionId: string
      interactionId: string
      response: InteractionResponseInput
    }
    result: { accepted: boolean }
  }
  'assistant.builder.stop': { payload: { sessionId: string }; result: { accepted: boolean } }
  'assistant.builder.archive': { payload: { sessionId: string }; result: { archived: boolean } }
  'team.list': { payload: undefined; result: PageView<TeamView> }
  'team.get': { payload: { id: string }; result: TeamView }
  'team.createDraft': { payload: CreateTeamDraftInput; result: TeamView }
  'team.clone': { payload: CloneTeamInput & { teamId: string }; result: TeamView }
  'team.start': { payload: { id: string }; result: TeamView }
  'team.addMember': { payload: { teamId: string; value: AddTeamMemberInput }; result: TeamView }
  'team.addMembers': { payload: { teamId: string; assistants: Array<{ assistantId: string }> }; result: TeamView }
  'team.removeMember': { payload: { teamId: string; slotId: string }; result: TeamView }
  'team.changeLeader': { payload: { teamId: string; successorSlotId: string }; result: TeamView }
  'team.reset': { payload: { teamId: string; confirmation: string }; result: TeamView }
  'team.message.list': { payload: { id: string }; result: PageView<TeamMessage> }
  'team.message.send': {
    payload: { teamId: string; content: string; targetSlotId?: string }
    result: TeamMessage
  }
  'team.workbench.get': { payload: { id: string }; result: TeamWorkbenchView }
  'team.member.stop': { payload: { teamId: string; slotId: string }; result: { accepted: boolean } }
  'team.interaction.respond': {
    payload: {
      teamId: string
      slotId: string
      interactionId: string
      response: InteractionResponseInput
    }
    result: { accepted: boolean }
  }
  'team.member.setPermissionPreset': {
    payload: { teamId: string; slotId: string; permissionPresetId: string }
    result: TeamView
  }
  'team.member.setReasoningEffort': {
    payload: { teamId: string; slotId: string; reasoningEffort?: string }
    result: TeamView
  }
  'team.workspace.list': {
    payload: { teamId: string; path?: string }
    result: WorkspaceEntryView[]
  }
  'team.workspace.search': {
    payload: { teamId: string; query?: string; limit?: number }
    result: WorkspaceEntryView[]
  }
  'team.workspace.changes': { payload: { teamId: string }; result: WorkspaceGitStatusView }
  'team.workspace.diff': {
    payload: {
      teamId: string
      path: string
      scope: 'staged' | 'unstaged'
      layout: 'unified' | 'split'
      theme: 'light' | 'dark'
    }
    result: WorkspaceGitDiffView
  }
  'workspace.pick': { payload: undefined; result: { path: string | null } }
  'team.task.create': {
    payload: {
      teamId: string
      title: string
      description?: string
      ownerSlotId?: string
      fileScopes?: string[]
      dependencyIds?: string[]
      requiresApproval?: boolean
    }
    result: TeamWorkbenchView
  }
  'team.task.decide': {
    payload: { teamId: string; taskId: string; decision: 'approve' | 'reject' }
    result: TeamWorkbenchView
  }
  'team.task.cancel': { payload: { teamId: string; taskId: string }; result: null }
  'team.dispute.decide': {
    payload: { teamId: string; taskId: string; decision: 'accept' | 'reject' | 'cancel' }
    result: TeamWorkbenchView
  }
  'team.workspace.read': {
    payload: { teamId: string; path: string }
    result: WorkspaceFileView
  }
  'team.memory.set': {
    payload: { teamId: string; content: string; enabled?: boolean }
    result: TeamWorkbenchView
  }
  'team.templates': { payload: undefined; result: TeamTemplateView[] }
  'team.createFromTemplate': {
    payload: { templateId: string; name: string; workspaceId: string; provider: string; model: string }
    result: TeamView
  }
  'team.export': { payload: { teamId: string }; result: TeamExportView }
  'team.import': {
    payload: { name: string; workspaceId: string; data: TeamExportView }
    result: TeamView
  }
  'team.forceDetach': { payload: { teamId: string }; result: TeamView }
  'team.forceDelete': { payload: { teamId: string; confirmation: string }; result: null }
  'system.health': { payload: { teamId?: string }; result: HealthReportView }
  'team.dissolve': { payload: { teamId: string; confirmation: string }; result: null }
  'team.ui.setVisible': { payload: { visible: boolean }; result: null }
}

export type HivePayload<M extends HiveMethod> = HiveRequestMap[M]['payload']
export type HiveResult<M extends HiveMethod> = HiveRequestMap[M]['result']

export interface HiveRequest {
  requestId: string
  method: HiveMethod
  expectedRevision?: number
  payload: unknown
}

export type HiveResponse =
  | { requestId: string; ok: true; value: unknown }
  | {
    requestId: string
    ok: false
    error: {
      code: string
      message: string
      details?: Readonly<Record<string, unknown>>
    }
  }
