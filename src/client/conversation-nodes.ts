import type { ConversationNode, MemberConversationView } from '../transport/contracts.js'

export function mergeConversationNodes(
  committed: readonly ConversationNode[],
  pending: readonly ConversationNode[],
): ConversationNode[] {
  const committedIds = new Set(committed.map(node => node.id))
  return [...committed, ...pending.filter(node => !committedIds.has(node.id))]
}


/**
 * Merge a delta push into the last full conversation. Nodes are replaced by id
 * so a streaming node keeps its position while its text grows.
 */
export function mergeConversationDelta(
  base: MemberConversationView,
  delta: MemberConversationView,
): MemberConversationView {
  const byId = new Map(base.nodes.map(node => [node.id, node]))
  for (const node of delta.nodes) byId.set(node.id, node)
  return {
    ...delta,
    nodes: [...byId.values()].sort((left, right) => left.seq - right.seq),
    incremental: false,
  }
}
