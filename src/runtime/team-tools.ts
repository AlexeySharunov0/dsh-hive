import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'

interface TeamToolHandlers {
  assertIdentity: (agent: Agent | undefined) => void
  getTaskBoard: () => {
    teamId: string
    revision: number
    tasks: Array<Record<string, string | number | string[]>>
  }
  createTask: (input: {
    title: string
    description?: string
    ownerSlotId?: string
    fileScopes?: string[]
    dependencyIds?: string[]
    requiresApproval?: boolean
  }) => Promise<{ taskId: string; status: string; deliveryState?: 'queued' | 'delivered' }>
  updateTask: (input: {
    taskId: string
    status: 'pending' | 'assigned' | 'running' | 'blocked' | 'review' | 'completed' | 'failed' | 'cancelled'
    result?: string
    error?: string
    ownerSlotId?: string
  }) => Promise<{ taskId: string; status: string; deliveryState?: 'queued' | 'delivered' }>
  sendMessage: (
    recipientSlotId: string,
    content: string,
    type?: 'instruction' | 'progress' | 'result' | 'question' | 'warning',
  ) => Promise<{ messageId: string; deliveryState: 'delivered' }>
  challenge: (input: {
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
  }) => Promise<{ disputeId: string; status: string; round: number }>
  rebut: (input: {
    taskId: string
    responses: Array<{
      findingId: string
      decision: 'accept' | 'rebut' | 'amend'
      note?: string
      evidence?: string
    }>
  }) => Promise<{ disputeId: string; status: string; round: number }>
  verdict: (input: {
    taskId: string
    outcome: 'accept' | 'accept-with-changes' | 'reject'
    findings?: Array<{ findingId: string; accepted: boolean }>
    note: string
  }) => Promise<{ disputeId: string; status: string; taskStatus: string }>
  resolveFinding: (input: {
    taskId: string
    findingId: string
    stance: 'stand' | 'withdraw'
    note?: string
  }) => Promise<{ disputeId: string; status: string; round: number }>
  refute: (input: {
    taskId: string
    findingId: string
    outcome: 'stands' | 'refuted'
    evidence?: string
  }) => Promise<{ disputeId: string; status: string; round: number }>
}

export function registerTeamTools(
  agentCtx: Context,
  handlers: TeamToolHandlers,
): void {
  agentCtx.tools.register(defineTool({
    name: 'team_get_task_board',
    description: 'Read the current shared task board for this Hive.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (_args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.getTaskBoard()
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_create_task',
    description: 'Create and optionally assign a task on the shared team task board. Only the current leader may call this.',
    parameters: {
      title: { type: 'string', required: true },
      description: { type: 'string' },
      ownerSlotId: { type: 'string', description: 'Current member slot id to assign.' },
      fileScopes: { type: 'array', items: { type: 'string' }, description: 'Workspace-relative file scopes.' },
      dependencyIds: {
        type: 'array',
        items: { type: 'string' },
        description: 'Task ids that must complete before this task can start.',
      },
      requiresApproval: {
        type: 'boolean',
        description: 'Ask the user to approve the task before it is delivered to its owner.',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          deliveryState: { type: 'string', enum: ['queued', 'delivered'] },
          blockedBy: { type: 'array', items: { type: 'string' } },
          awaitingApproval: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Created team task ${value.taskId} (${value.status})${value.deliveryState === undefined ? '' : `; assignment ${value.deliveryState}`}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.createTask(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_update_task',
    description: 'Update a task you own; the team leader may update any task.',
    parameters: {
      taskId: { type: 'string', required: true },
      status: {
        type: 'string',
        required: true,
        enum: ['pending', 'assigned', 'running', 'blocked', 'review', 'completed', 'failed', 'cancelled'],
      },
      result: { type: 'string' },
      error: { type: 'string' },
      ownerSlotId: { type: 'string', description: 'Leader-only reassignment target.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          taskId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          deliveryState: { type: 'string', enum: ['queued', 'delivered'] },
          blockedBy: { type: 'array', items: { type: 'string' } },
          awaitingApproval: { type: 'boolean' },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Updated team task ${value.taskId} (${value.status})${value.deliveryState === undefined ? '' : `; notification ${value.deliveryState}`}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.updateTask(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_send_message',
    description: 'Send a message to another member in this Hive and wake that member.',
    parameters: {
      recipientSlotId: { type: 'string', required: true, description: 'Recipient member slot id.' },
      content: { type: 'string', required: true, description: 'Message content.' },
      type: {
        type: 'string',
        enum: ['instruction', 'progress', 'result', 'question', 'warning'],
        description: 'Message purpose.',
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          messageId: { type: 'string', required: true },
          deliveryState: { type: 'string', const: 'delivered', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: `Delivered team message ${value.messageId}` }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.sendMessage(args.recipientSlotId, args.content, args.type)
    },
  }))

  agentCtx.tools.register(defineTool({
    name: 'team_challenge',
    description: [
      'Challenge a result that is under adversarial review. Only the appointed critic may call this.',
      'Attack the author claim itself: quote file or text evidence, give severity block/change/nit, say why it is wrong or risky, and name what to check.',
      'A no-findings review must declare what was checked; agreement without a new check is a role failure.',
      'A block finding must quote a file path and line, for example src/app.ts:42.',
      'Do not edit the author files while the dispute is open. Only team_challenge counts as a dispute turn.',
    ].join(' '),
    parameters: {
      taskId: { type: 'string', required: true },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            claim: { type: 'string', required: true },
            severity: { type: 'string', enum: ['block', 'change', 'nit'], required: true },
            evidence: { type: 'string', required: true },
            why: { type: 'string', required: true },
            check: { type: 'string', required: true },
          },
        },
      },
      noFindings: { type: 'boolean', description: 'Declare an explicit no-findings review.' },
      checked: { type: 'array', items: { type: 'string' }, description: 'What was checked for a no-findings review.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          disputeId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          round: { type: 'integer', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Dispute ${value.disputeId} is ${value.status} in round ${value.round}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.challenge(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_rebut',
    description: [
      'Answer review findings as the task author. Only the author may call this.',
      'Give exactly one decision per block and change finding id: accept, amend or rebut.',
      'A rebut without a new fact (file, test, constraint or quote) is rejected. Accept or amend returns the task to work.',
    ].join(' '),
    parameters: {
      taskId: { type: 'string', required: true },
      responses: {
        type: 'array',
        required: true,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            findingId: { type: 'string', required: true },
            decision: { type: 'string', enum: ['accept', 'rebut', 'amend'], required: true },
            note: { type: 'string' },
            evidence: { type: 'string', description: 'New fact required for a rebut.' },
          },
        },
      },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          disputeId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          round: { type: 'integer', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Rebuttal recorded; dispute ${value.disputeId} is ${value.status} in round ${value.round}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.rebut(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_resolve_finding',
    description: [
      'After the author rebuts, the critic who raised a block or change finding must stand or withdraw.',
      'Stand means you still believe the finding after the new fact. Withdraw drops it.',
      'Only the original critic may call this, and only on their own finding id.',
    ].join(' '),
    parameters: {
      taskId: { type: 'string', required: true },
      findingId: { type: 'string', required: true },
      stance: { type: 'string', enum: ['stand', 'withdraw'], required: true },
      note: { type: 'string' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          disputeId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          round: { type: 'integer', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Finding stance recorded; dispute ${value.disputeId} is ${value.status} in round ${value.round}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.resolveFinding(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_refute',
    description: [
      'Verify a standing finding. You see only that claim and its evidence, not the rest of the discussion.',
      'You cannot refute a finding you authored, and you cannot be the task author.',
      'outcome=refuted needs a new fact (file, test, constraint or quote). Empty evidence does not count.',
      'outcome=stands means the finding survives to the judge.',
    ].join(' '),
    parameters: {
      taskId: { type: 'string', required: true },
      findingId: { type: 'string', required: true },
      outcome: { type: 'string', enum: ['stands', 'refuted'], required: true },
      evidence: { type: 'string', description: 'Required when outcome is refuted.' },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          disputeId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          round: { type: 'integer', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Refutation recorded; dispute ${value.disputeId} is ${value.status} in round ${value.round}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.refute(args)
    },
  }))
  agentCtx.tools.register(defineTool({
    name: 'team_verdict',
    description: [
      'Decide a dispute as its independent judge. The author can never judge its own work.',
      'Outcome: accept, accept-with-changes or reject. Decide every open block finding by id.',
      'Do not average positions; if evidence is missing, escalate instead of guessing.',
    ].join(' '),
    parameters: {
      taskId: { type: 'string', required: true },
      outcome: { type: 'string', enum: ['accept', 'accept-with-changes', 'reject'], required: true },
      findings: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            findingId: { type: 'string', required: true },
            accepted: { type: 'boolean', required: true },
          },
        },
      },
      note: { type: 'string', required: true },
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          disputeId: { type: 'string', required: true },
          status: { type: 'string', required: true },
          taskStatus: { type: 'string', required: true },
        },
        additionalProperties: false,
      },
      render: (_args, value) => [{
        type: 'text',
        text: `Verdict recorded; dispute ${value.disputeId} is ${value.status}, task is ${value.taskStatus}`,
      }],
    },
    execute: async (args, exec) => {
      handlers.assertIdentity(exec.agent)
      return handlers.verdict(args)
    },
  }))
}