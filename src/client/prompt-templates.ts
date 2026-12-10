export interface PromptTemplate {
  id: string
  label: string
  prompt: string
}

/**
 * Starting points for the composer. Each one asks for the missing detail with a
 * `<placeholder>` so the user edits instead of rewriting the whole request.
 */
export const PROMPT_TEMPLATES: ReadonlyArray<PromptTemplate> = [
  {
    id: 'feature',
    label: 'Feature',
    prompt: 'Implement: <describe the feature>. Read the related files and existing tests first, keep the change focused, then run the checks and report what changed.',
  },
  {
    id: 'bug',
    label: 'Bug fix',
    prompt: 'Fix: <symptom and reproduction steps>. Find the root cause before editing, add a regression test, and report the cause and the fix.',
  },
  {
    id: 'refactor',
    label: 'Refactor',
    prompt: 'Refactor <area> without changing behaviour. Keep the diff small, explain the reasoning, and run the tests.',
  },
  {
    id: 'review',
    label: 'Review',
    prompt: 'Review the current changes for correctness, regressions, missing tests and security. Report concrete findings with file references.',
  },
  {
    id: 'docs',
    label: 'Documentation',
    prompt: 'Update the documentation for <area>. Read the code first, then adjust the text and examples.',
  },
]
