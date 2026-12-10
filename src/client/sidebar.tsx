import { useEffect, useRef, useState } from 'react'
import { IconAgentPresetOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives'
import type { TeamView } from '../transport/contracts.js'
import { callHive, subscribeHive } from './api.js'
import { t } from './i18n/index.js'
import css from './Hive.module.css'
import { closeHive, openTeams, useHiveUi } from './store.js'

/**
 * Hive lives in the native sidebar footer, next to Settings, so it never covers
 * the session list. The rail shows the icon only; the wide sidebar shows a full
 * row, matching the other footer actions.
 */
export function HiveSidebarAction({ wide }: { wide: boolean }): JSX.Element {
  const { visible } = useHiveUi()
  const teams = useTeams(visible)
  const waiting = countWaiting(teams)
  useWaitingTitle(waiting, visible)
  useDesktopNotifications(teams, waiting)

  const label = t('Hive')
  const badge = waiting > 0
    ? <span className={css.sidebarActionBadge} aria-hidden="true">{waiting}</span>
    : null

  return (
    <Tooltip label={waiting > 0 ? t('{count} members are waiting for you', { count: waiting }) : label} side="top" delayMs={400}>
      <button
        type="button"
        className={`${css.sidebarAction} ${wide ? css.sidebarActionWide : css.sidebarActionRail} ${visible ? css.sidebarActionActive : ''}`}
        aria-label={label}
        aria-pressed={visible}
        onClick={() => { visible ? closeHive() : openTeams() }}
      >
        <span className={css.sidebarActionIcon}>
          <IconAgentPresetOutlineRegular size={wide ? 16 : 18} />
          {!wide && waiting > 0 && <span className={css.sidebarActionDot} aria-hidden="true" />}
        </span>
        {wide && (
          <>
            <span className={css.sidebarActionLabel}>{label}</span>
            {badge}
          </>
        )}
      </button>
    </Tooltip>
  )
}

function useTeams(active: boolean): TeamView[] {
  const [teams, setTeams] = useState<TeamView[]>([])
  useEffect(() => {
    let current = true
    const load = async (): Promise<void> => {
      try {
        const page = await callHive('team.list')
        if (current) setTeams(page.items)
      } catch {
        // The footer badge is optional; the workbench reports real errors.
      }
    }
    void load()
    // Keep the badge fresh while only the sidebar is visible.
    const unsubscribe = active ? () => {} : subscribeHive(() => { void load() }, () => {})
    return () => {
      current = false
      unsubscribe()
    }
  }, [active])
  return teams
}

function countWaiting(teams: TeamView[]): number {
  let total = 0
  for (const team of teams) {
    for (const member of Object.values(team.members)) {
      if (member.lastRuntimeState === 'waiting_approval') total += 1
    }
    for (const task of Object.values(team.tasks)) {
      if (task.approval === 'pending') total += 1
    }
  }
  return total
}

const NOTIFY_KEY = 'dsh-hive:desktop-notifications'

export function desktopNotificationsEnabled(): boolean {
  try {
    return window.localStorage.getItem(NOTIFY_KEY) === 'on'
  } catch {
    return false
  }
}

export function setDesktopNotifications(enabled: boolean): void {
  try {
    window.localStorage.setItem(NOTIFY_KEY, enabled ? 'on' : 'off')
  } catch {
    // Notification preference is a convenience; ignore storage failures.
  }
  if (enabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
    void Notification.requestPermission()
  }
}

const baseTitle = typeof document === 'undefined' ? '' : document.title

function useWaitingTitle(waiting: number, visible: boolean): void {
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.title = waiting > 0 && !visible ? `(${waiting}) ${baseTitle}` : baseTitle
    return () => { document.title = baseTitle }
  }, [visible, waiting])
}

function useDesktopNotifications(teams: TeamView[], waiting: number): void {
  const previous = useRef(waiting)
  useEffect(() => {
    const grew = waiting > previous.current
    previous.current = waiting
    if (!grew || waiting === 0) return
    if (!desktopNotificationsEnabled()) return
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
    const team = teams.find(item => Object.values(item.members).some(member => member.lastRuntimeState === 'waiting_approval')
      || Object.values(item.tasks).some(task => task.approval === 'pending'))
    new Notification(t('Hive needs you'), {
      body: team === undefined
        ? t('A member is waiting for your answer.')
        : t('"{name}" is waiting for your answer.', { name: team.name }),
    })
  }, [teams, waiting])
}
