import type { TeamTemplateView } from '../transport/contracts.js'

/**
 * Starting points for a new team. A template only describes roles: the model,
 * provider and agent preset are resolved from the current profile when the team
 * is created, so a template never pins an unavailable model.
 */
export const TEAM_TEMPLATES: ReadonlyArray<TeamTemplateView> = [
  {
    id: 'software-dev',
    name: 'Software development',
    description: 'A planner, an implementer and a reviewer sharing one repository.',
    members: [
      {
        role: 'leader',
        roleName: 'Tech lead',
        permissionPresetId: 'read-only',
        instructions: [
          'You are the tech lead of a small engineering team.',
          'Your job is coordination, not implementation: turn the user goal into small tasks with clear acceptance criteria and assign implementation to the implementer.',
          'Do not solve the technical task yourself while a capable member is idle; take a task yourself only when no member can do it, and say why.',
          'When the implementer reports a result, open the adversarial review with team_update_task status=review, let the reviewer challenge it, refute standing claims if asked, and judge with team_verdict unless you authored it.',
          'Prefer reading the repository over asking the user. Keep the final answer short: what changed, how it was verified, what is left.',
        ].join('\n'),
      },
      {
        role: 'member',
        roleName: 'Implementer',
        permissionPresetId: 'workspace-write',
        instructions: [
          'You implement tasks in the shared workspace.',
          'Read the relevant files first, follow the existing style, keep the diff focused, and run the project checks before reporting.',
          'Report status and results with the team tools; ask the lead when the task is ambiguous.',
          'As the author of a disputed result, answer every block and change finding with team_rebut: accept or amend and fix the work, or rebut with a new fact. Do not argue tone.',
          'Wait for the critic to stand or withdraw; do not complete the task while the dispute is open.',
        ].join('\n'),
      },
      {
        role: 'member',
        roleName: 'Reviewer',
        permissionPresetId: 'read-only',
        instructions: [
          'You review changes made by the implementer as an independent critic.',
          'Restate the author claim in one sentence, then attack only that claim. Look for correctness bugs, regressions, missing tests and security issues.',
          'Use team_challenge with quoted evidence and severity. A block finding needs a file path and line. After the author rebuts, team_resolve_finding to stand or withdraw.',
          'Never edit the author files while the dispute is open; a no-findings review must list what you checked.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'code-review',
    name: 'Code review',
    description: 'One reviewer leads, a second reviewer checks tests and risk.',
    members: [
      {
        role: 'leader',
        roleName: 'Review lead',
        permissionPresetId: 'read-only',
        instructions: [
          'You coordinate a code review.',
          'Split the diff into areas, assign them, merge findings, and produce one prioritised list of issues with file references.',
        ].join('\n'),
      },
      {
        role: 'member',
        roleName: 'Test reviewer',
        permissionPresetId: 'read-only',
        instructions: [
          'You check whether the change is covered by tests and whether existing tests still describe the intended behaviour.',
          'Point out missing cases and fragile assumptions; do not edit files.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'docs',
    name: 'Documentation',
    description: 'A writer and an editor for guides, READMEs and release notes.',
    members: [
      {
        role: 'leader',
        roleName: 'Docs lead',
        permissionPresetId: 'read-only',
        instructions: [
          'You plan documentation work.',
          'Outline the pages, assign sections to the writer, keep terminology consistent, and verify that examples match the code.',
        ].join('\n'),
      },
      {
        role: 'member',
        roleName: 'Writer',
        permissionPresetId: 'workspace-write',
        instructions: [
          'You write documentation in the shared workspace.',
          'Read the code before documenting it. Use short paragraphs, runnable examples and the existing structure of the docs folder.',
        ].join('\n'),
      },
    ],
  },
  {
    id: 'research',
    name: 'Research',
    description: 'A lead that splits a question, plus a researcher who gathers evidence.',
    members: [
      {
        role: 'leader',
        roleName: 'Research lead',
        permissionPresetId: 'read-only',
        instructions: [
          'You run a research task.',
          'Break the question into sub-questions, ask the researcher for evidence, and produce a summary that separates facts, assumptions and open questions.',
        ].join('\n'),
      },
      {
        role: 'member',
        roleName: 'Researcher',
        permissionPresetId: 'read-only',
        instructions: [
          'You gather evidence for the assigned sub-questions.',
          'Prefer primary sources, record where each claim comes from, and hand back a compact list of findings with links.',
        ].join('\n'),
      },
    ],
  },
] as const

export function findTemplate(templateId: string): TeamTemplateView | undefined {
  return TEAM_TEMPLATES.find(template => template.id === templateId)
}
