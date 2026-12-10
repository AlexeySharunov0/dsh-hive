export function initialVisibleMemberSlots(memberIds: readonly string[]): string[] {
  return [...memberIds]
}

export function reconcileVisibleMemberSlots(
  current: readonly string[],
  previousMemberIds: readonly string[],
  memberIds: readonly string[],
): string[] {
  const available = new Set(memberIds)
  const previous = new Set(previousMemberIds)
  const valid = current.filter(slotId => available.has(slotId))
  const added = memberIds.filter(slotId => !previous.has(slotId))
  const next = [...new Set([...valid, ...added])]
  return next.length > 0 ? next : [...memberIds]
}

export function toggleVisibleMemberSlot(current: readonly string[], slotId: string): string[] {
  if (!current.includes(slotId)) return [...current, slotId]
  return current.length === 1 ? [...current] : current.filter(value => value !== slotId)
}


const STORAGE_PREFIX = 'dsh-hive:visible-slots:'

export function loadVisibleMemberSlots(teamId: string, memberIds: readonly string[]): string[] {
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${teamId}`)
    if (raw === null) return initialVisibleMemberSlots(memberIds)
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return initialVisibleMemberSlots(memberIds)
    const available = new Set(memberIds)
    const restored = parsed.filter((value): value is string => typeof value === 'string' && available.has(value))
    return restored.length > 0 ? restored : initialVisibleMemberSlots(memberIds)
  } catch {
    return initialVisibleMemberSlots(memberIds)
  }
}

export function saveVisibleMemberSlots(teamId: string, visible: readonly string[]): void {
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${teamId}`, JSON.stringify(visible))
  } catch {
    // Layout persistence is a convenience; ignore storage failures.
  }
}
