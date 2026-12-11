import type { TeamDispute } from './types.js'

export const DISPUTE_LENSES = ['correctness', 'tests', 'security'] as const
export type DisputeLens = (typeof DISPUTE_LENSES)[number]
export type DisputeTurn = 'critic' | 'author' | 'refuter' | 'judge' | 'user' | 'none'

const BLOCK_EVIDENCE = /[\w./\\-]+\.\w+:\d+/

export function assignCriticLenses(criticSlotIds: readonly string[]): Record<string, DisputeLens> {
  return Object.fromEntries(criticSlotIds.map((slotId, index) => [
    slotId,
    DISPUTE_LENSES[index % DISPUTE_LENSES.length]!,
  ]))
}

export function blockEvidenceOk(evidence: string): boolean {
  return BLOCK_EVIDENCE.test(evidence)
}

export function lensBrief(lens: DisputeLens): string {
  switch (lens) {
    case 'correctness':
      return 'Lens: correctness. Attack wrong behaviour, broken contracts and edge cases. A block finding needs a file path and line, for example src/app.ts:42.'
    case 'tests':
      return 'Lens: tests. Attack missing, weak or unrun tests. A block finding needs a file path and line of the test or the untested code.'
    case 'security':
      return 'Lens: security. Attack injection, secrets, authz and unsafe defaults. A block finding needs a file path and line.'
  }
}

export function currentRoundClaims(dispute: TeamDispute): TeamDispute['claims'] {
  return dispute.claims.filter(claim => claim.round === dispute.round)
}

function isActionable(claim: TeamDispute['claims'][number]): boolean {
  return claim.severity === 'block' || claim.severity === 'change'
}

function authorKept(claim: TeamDispute['claims'][number]): boolean {
  return claim.decision !== 'accept' && claim.decision !== 'amend'
}

export function claimsNeedingStance(dispute: TeamDispute): TeamDispute['claims'] {
  return currentRoundClaims(dispute).filter(claim =>
    isActionable(claim)
    && authorKept(claim)
    && claim.decision === 'rebut'
    && claim.stance === undefined)
}

export function claimsNeedingRefutation(dispute: TeamDispute): TeamDispute['claims'] {
  return currentRoundClaims(dispute).filter(claim =>
    isActionable(claim)
    && authorKept(claim)
    && claim.stance === 'stand'
    && (claim.refutation === undefined || claim.refutation === 'void'))
}

export function liveStandingBlocks(dispute: TeamDispute): TeamDispute['claims'] {
  return currentRoundClaims(dispute).filter(claim =>
    claim.severity === 'block'
    && authorKept(claim)
    && claim.stance !== 'withdraw'
    && claim.refutation !== 'refuted')
}

export function appointedRefuter(
  dispute: TeamDispute,
  claim: TeamDispute['claims'][number],
): string | undefined {
  const otherCritic = dispute.criticSlotIds.find(slotId =>
    slotId !== claim.criticSlotId && slotId !== dispute.authorSlotId)
  if (otherCritic !== undefined) return otherCritic
  if (
    dispute.judgeSlotId !== undefined
    && dispute.judgeSlotId !== claim.criticSlotId
    && dispute.judgeSlotId !== dispute.authorSlotId
  ) {
    return dispute.judgeSlotId
  }
  return undefined
}

export function whoseTurn(dispute: TeamDispute): DisputeTurn {
  switch (dispute.status) {
    case 'open': return 'critic'
    case 'challenged': return 'author'
    case 'escalated': return 'user'
    case 'verdict':
    case 'withdrawn':
      return 'none'
    case 'rebutted':
      if (claimsNeedingStance(dispute).length > 0) return 'critic'
      if (claimsNeedingRefutation(dispute).length > 0) return 'refuter'
      return 'judge'
  }
}

export function whoseTurnSlotIds(dispute: TeamDispute): string[] {
  switch (whoseTurn(dispute)) {
    case 'critic':
      return dispute.status === 'open'
        ? dispute.criticSlotIds.filter(slotId => !dispute.submittedCriticIds.includes(slotId))
        : unique(claimsNeedingStance(dispute).map(claim => claim.criticSlotId))
    case 'author':
      return [dispute.authorSlotId]
    case 'refuter':
      return unique(claimsNeedingRefutation(dispute)
        .map(claim => appointedRefuter(dispute, claim))
        .filter((slotId): slotId is string => slotId !== undefined))
    case 'judge':
      return dispute.judgeSlotId === undefined ? [] : [dispute.judgeSlotId]
    case 'user':
    case 'none':
      return []
  }
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)]
}
