import { useSyncExternalStore } from 'react'

export interface HiveUiState {
  visible: boolean
  createTeamRequest: number
  selectedTeamId?: string
}

let state: HiveUiState = {
  visible: false,
  createTeamRequest: 0,
}
const listeners = new Set<() => void>()

export function openTeams(): void {
  update({ visible: true, createTeamRequest: 0 })
}

export function openTeam(teamId: string): void {
  update({ visible: true, createTeamRequest: 0, selectedTeamId: teamId })
}

export function openTeamCreator(): void {
  update({ visible: true, createTeamRequest: state.createTeamRequest + 1 })
}

export function closeHive(): void {
  update({ visible: false, createTeamRequest: 0 })
}

export function useHiveUi(): HiveUiState {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)
}

function getSnapshot(): HiveUiState {
  return state
}

function getServerSnapshot(): HiveUiState {
  return { visible: false, createTeamRequest: 0 }
}

function update(next: HiveUiState): void {
  if (
    state.visible === next.visible
    && state.createTeamRequest === next.createTeamRequest
    && state.selectedTeamId === next.selectedTeamId
  ) return
  state = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
