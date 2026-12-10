import { describe, expect, expectTypeOf, it } from 'vitest'
import {
  HIVE_METHODS,
  type HivePayload,
  type HiveResult,
  type WorkspaceEntryView,
  type WorkspaceGitDiffView,
} from '../src/transport/contracts.js'

describe('Hive transport contracts', () => {
  it('keeps API method names unique', () => {
    expect(new Set(HIVE_METHODS).size).toBe(HIVE_METHODS.length)
  })

  it('associates Workspace methods with their payload and result types', () => {
    expectTypeOf<HivePayload<'team.workspace.diff'>>().toEqualTypeOf<{
      teamId: string
      path: string
      scope: 'staged' | 'unstaged'
      layout: 'unified' | 'split'
      theme: 'light' | 'dark'
    }>()
    expectTypeOf<HiveResult<'team.workspace.diff'>>().toEqualTypeOf<WorkspaceGitDiffView>()
    expectTypeOf<HiveResult<'team.workspace.list'>>().toEqualTypeOf<WorkspaceEntryView[]>()
  })
})
