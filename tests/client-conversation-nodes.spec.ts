import { describe, expect, it } from 'vitest'
import { mergeConversationDelta, mergeConversationNodes } from '../src/client/conversation-nodes.js'
import type { ConversationNode, MemberConversationView } from '../src/transport/contracts.js'

function userNode(id: string, text: string): ConversationNode {
  return {
    id,
    kind: 'user',
    seq: 1,
    time: 1,
    text,
  }
}

describe('mergeConversationNodes', () => {
  it('removes an optimistic message after the committed message with the same id arrives', () => {
    const committed = userNode('message-1', '重新获取团队成员')
    const pending = userNode('message-1', '重新获取团队成员')

    expect(mergeConversationNodes([committed], [pending])).toEqual([committed])
  })

  it('keeps an optimistic message until its committed message arrives', () => {
    const pending = userNode('pending:1', '重新获取团队成员')

    expect(mergeConversationNodes([], [pending])).toEqual([pending])
  })
})


describe('mergeConversationDelta', () => {
  it('replaces a streaming node in place and appends new nodes', () => {
    const base: MemberConversationView = {
      slotId: 'slot-1',
      sessionId: 'session-1',
      throughSeq: 4,
      status: 'running',
      pendingInteractions: [],
      nodes: [
        { id: 'message-1', kind: 'user', seq: 1, time: 1, text: 'hello' },
        { id: 'stream:1:1', kind: 'assistant', seq: 5, time: 2, text: 'partial', streaming: true },
      ],
    }
    const delta: MemberConversationView = {
      ...base,
      throughSeq: 6,
      incremental: true,
      nodes: [
        { id: 'stream:1:1', kind: 'assistant', seq: 5, time: 2, text: 'partial answer', streaming: true },
        { id: 'message-2', kind: 'user', seq: 6, time: 3, text: 'next' },
      ],
    }

    const merged = mergeConversationDelta(base, delta)

    expect(merged.nodes.map(node => node.id)).toEqual(['message-1', 'stream:1:1', 'message-2'])
    const updated = merged.nodes[1]
    expect(updated?.kind).toBe('assistant')
    expect(updated !== undefined && 'text' in updated ? updated.text : undefined).toBe('partial answer')
    expect(merged.incremental).toBe(false)
    expect(merged.throughSeq).toBe(6)
  })
})
