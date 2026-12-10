import { useCallback, useEffect, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconCloseOutlineRegular, IconPlusOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { AssistantPanel } from './assistants/AssistantPanel.js'
import {
  callHive,
  subscribeHive,
} from './api.js'
import { closeHive, openTeam, openTeamCreator, openTeams, useHiveUi } from './store.js'
import { isTeamExecuting } from './team-status.js'
import { TeamPanel } from './teams/TeamPanel.js'
import type { WorkspaceChoice } from './types.js'
import css from './Hive.module.css'
import type {
  AssistantView,
  CatalogView,
  HealthReportView,
  TeamView,
} from '../transport/contracts.js'
import { t, useLocale } from './i18n/index.js'
import { LocaleSelect } from './i18n/LocaleSelect.js'

export type { WorkspaceChoice } from './types.js'

const floatingLauncherStorageKey = 'dsh-hive:floating-launcher-position'
const floatingLauncherMargin = 8
const floatingLauncherWidth = 42
const floatingLauncherExpandedWidth = 90
const floatingLauncherHeight = 42
const floatingLauncherDockThreshold = 8

type FloatingLauncherSide = 'left' | 'right'

interface FloatingLauncherPosition {
  x: number
  y: number
}

interface FloatingLauncherPlacement {
  position: FloatingLauncherPosition
  side: FloatingLauncherSide
}

function defaultFloatingLauncherPlacement(): FloatingLauncherPlacement {
  return {
    position: {
      x: 16,
      y: Math.round(window.innerHeight * 0.62),
    },
    side: 'left',
  }
}

function clampFloatingLauncherPosition(position: FloatingLauncherPosition): FloatingLauncherPosition {
  return {
    x: Math.min(
      Math.max(floatingLauncherMargin, position.x),
      Math.max(floatingLauncherMargin, window.innerWidth - floatingLauncherWidth - floatingLauncherMargin),
    ),
    y: Math.min(
      Math.max(floatingLauncherMargin, position.y),
      Math.max(floatingLauncherMargin, window.innerHeight - floatingLauncherHeight - floatingLauncherMargin),
    ),
  }
}

function clampFloatingLauncherDragPosition(position: FloatingLauncherPosition): FloatingLauncherPosition {
  return {
    x: Math.min(
      Math.max(floatingLauncherMargin, position.x),
      Math.max(floatingLauncherMargin, window.innerWidth - floatingLauncherExpandedWidth - floatingLauncherMargin),
    ),
    y: Math.min(
      Math.max(floatingLauncherMargin, position.y),
      Math.max(floatingLauncherMargin, window.innerHeight - floatingLauncherHeight - floatingLauncherMargin),
    ),
  }
}

function floatingLauncherSide(position: FloatingLauncherPosition): FloatingLauncherSide {
  return position.x + floatingLauncherWidth / 2 > window.innerWidth / 2 ? 'right' : 'left'
}

function isFloatingLauncherDocked(position: FloatingLauncherPosition): boolean {
  const maxX = Math.max(
    floatingLauncherMargin,
    window.innerWidth - floatingLauncherWidth - floatingLauncherMargin,
  )
  return position.x <= floatingLauncherMargin + floatingLauncherDockThreshold
    || position.x >= maxX - floatingLauncherDockThreshold
}

function readFloatingLauncherPlacement(): FloatingLauncherPlacement | undefined {
  try {
    const stored = window.localStorage.getItem(floatingLauncherStorageKey)
    if (stored === null) return undefined
    const parsed = JSON.parse(stored) as Partial<FloatingLauncherPosition> & { side?: unknown }
    if (!Number.isFinite(parsed.x) || !Number.isFinite(parsed.y)) return undefined
    const position = { x: parsed.x as number, y: parsed.y as number }
    return {
      position,
      side: parsed.side === 'left' || parsed.side === 'right'
        ? parsed.side
        : floatingLauncherSide(position),
    }
  } catch {
    return undefined
  }
}

function storeFloatingLauncherPlacement(placement: FloatingLauncherPlacement): void {
  try {
    window.localStorage.setItem(floatingLauncherStorageKey, JSON.stringify({
      ...placement.position,
      side: placement.side,
    }))
  } catch {
    // Storage can be unavailable in restricted WebViews; dragging still works for the current session.
  }
}

function FloatingTeamLauncher({ hasExecutingTeam, waiting }: { hasExecutingTeam: boolean; waiting: number }): JSX.Element {
  const [placement, setPlacement] = useState<FloatingLauncherPlacement>()
  const [dragPosition, setDragPosition] = useState<FloatingLauncherPosition>()
  const [dragging, setDragging] = useState(false)
  const [dockSettled, setDockSettled] = useState(false)
  const [tooltipSuppressed, setTooltipSuppressed] = useState(false)
  const dragRef = useRef<{
    pointerId: number
    pointerX: number
    pointerY: number
    startX: number
    startY: number
    position: FloatingLauncherPosition
    moved: boolean
  }>()
  const suppressClickRef = useRef(false)

  useEffect(() => {
    const stored = readFloatingLauncherPlacement() ?? defaultFloatingLauncherPlacement()
    const initialPosition = clampFloatingLauncherPosition(stored.position)
    setPlacement({
      position: initialPosition,
      side: isFloatingLauncherDocked(initialPosition)
        ? floatingLauncherSide(initialPosition)
        : stored.side,
    })
    const handleResize = (): void => {
      setPlacement(current => {
        const fallback = current ?? defaultFloatingLauncherPlacement()
        const position = clampFloatingLauncherPosition(fallback.position)
        return {
          position,
          side: isFloatingLauncherDocked(position)
            ? floatingLauncherSide(position)
            : fallback.side,
        }
      })
    }
    window.addEventListener('resize', handleResize)
    return () => { window.removeEventListener('resize', handleResize) }
  }, [])

  const finishDrag = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const drag = dragRef.current
    if (drag === undefined || drag.pointerId !== event.pointerId) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId)
    }
    if (drag.moved) {
      const maxDragX = Math.max(
        floatingLauncherMargin,
        window.innerWidth - floatingLauncherExpandedWidth - floatingLauncherMargin,
      )
      const dockedLeft = drag.position.x <= floatingLauncherMargin + floatingLauncherDockThreshold
      const dockedRight = drag.position.x >= maxDragX - floatingLauncherDockThreshold
      const docked = dockedLeft || dockedRight
      const side: FloatingLauncherSide = dockedLeft
        ? 'left'
        : dockedRight
          ? 'right'
          : drag.position.x + floatingLauncherExpandedWidth / 2 > window.innerWidth / 2
            ? 'right'
            : 'left'
      const collapsedX = dockedLeft
        ? floatingLauncherMargin
        : dockedRight
          ? Math.max(
              floatingLauncherMargin,
              window.innerWidth - floatingLauncherWidth - floatingLauncherMargin,
            )
          : side === 'right'
            ? drag.position.x + floatingLauncherExpandedWidth - floatingLauncherWidth
            : drag.position.x
      const nextPlacement: FloatingLauncherPlacement = {
        position: clampFloatingLauncherPosition({ x: collapsedX, y: drag.position.y }),
        side,
      }
      setPlacement(nextPlacement)
      storeFloatingLauncherPlacement(nextPlacement)
      setDockSettled(docked)
    }
    suppressClickRef.current = drag.moved
    dragRef.current = undefined
    setDragPosition(undefined)
    setDragging(false)
  }

  const style: CSSProperties | undefined = dragPosition !== undefined
    ? { left: dragPosition.x, right: 'auto', top: dragPosition.y }
    : placement === undefined
    ? undefined
    : placement.side === 'right'
      ? {
          left: 'auto',
          right: Math.max(floatingLauncherMargin, window.innerWidth - placement.position.x - floatingLauncherWidth),
          top: placement.position.y,
        }
      : { left: placement.position.x, top: placement.position.y }

  return (
    <Tooltip
      label={t('打开团队工作台')}
      delayMs={400}
      disabled={dragging || tooltipSuppressed}
    >
      <button
        type="button"
        className={`${css.floatingTeamLauncher} ${dragging ? css.floatingTeamLauncherDragging : ''} ${dockSettled ? css.floatingTeamLauncherSettled : ''}`}
        style={style}
        onClick={() => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            return
          }
          openTeams()
        }}
        onPointerDown={event => {
          if (event.button !== 0) return
          setTooltipSuppressed(true)
          const currentPlacement = placement ?? defaultFloatingLauncherPlacement()
          const current = clampFloatingLauncherPosition(currentPlacement.position)
          const currentDragPosition = clampFloatingLauncherDragPosition({
            x: currentPlacement.side === 'right'
              ? current.x - (floatingLauncherExpandedWidth - floatingLauncherWidth)
              : current.x,
            y: current.y,
          })
          dragRef.current = {
            pointerId: event.pointerId,
            pointerX: event.clientX,
            pointerY: event.clientY,
            startX: currentDragPosition.x,
            startY: currentDragPosition.y,
            position: currentDragPosition,
            moved: false,
          }
          suppressClickRef.current = false
          setDockSettled(false)
          setDragPosition(currentDragPosition)
          event.currentTarget.setPointerCapture(event.pointerId)
          setDragging(true)
        }}
        onPointerMove={event => {
          const drag = dragRef.current
          if (drag === undefined || drag.pointerId !== event.pointerId) return
          const deltaX = event.clientX - drag.pointerX
          const deltaY = event.clientY - drag.pointerY
          if (!drag.moved && Math.hypot(deltaX, deltaY) < 4) return
          drag.moved = true
          drag.position = clampFloatingLauncherDragPosition({
            x: drag.startX + deltaX,
            y: drag.startY + deltaY,
          })
          setDragPosition(drag.position)
        }}
        onPointerUp={finishDrag}
        onPointerCancel={event => {
          finishDrag(event)
          suppressClickRef.current = false
          setDockSettled(false)
          setDragPosition(undefined)
        }}
        onPointerLeave={() => {
          if (!dragging) setDockSettled(false)
        }}
        onMouseLeave={() => {
          setTooltipSuppressed(false)
        }}
        aria-label={waiting > 0 ? t('{count} members are waiting for you', { count: waiting }) : hasExecutingTeam ? t('打开团队工作台，有团队正在执行任务') : t('打开团队工作台')}
      >
        <span className={css.floatingTeamLauncherIcon}>
          <IconAgentPresetOutlineRegular size={18} />
          {waiting > 0
            ? <span className={css.floatingTeamLauncherWaiting} aria-hidden="true">{waiting}</span>
            : hasExecutingTeam ? <span className={css.floatingTeamLauncherState} aria-hidden="true" /> : null}
        </span>
        <span className={css.floatingTeamLauncherLabel}>{t('团队')}</span>
      </button>
    </Tooltip>
  )
}

function useHiveData(includeTeams: boolean, active = true): {
  catalog: CatalogView | undefined
  assistants: AssistantView[]
  teams: TeamView[]
  loading: boolean
  error: string | undefined
  load: () => Promise<void>
} {
  const [catalog, setCatalog] = useState<CatalogView>()
  const [assistants, setAssistants] = useState<AssistantView[]>([])
  const [teams, setTeams] = useState<TeamView[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()

  const load = useCallback(async () => {
    setLoading(true)
    setError(undefined)
    try {
      void callHive('catalog.get')
        .then(value => { setCatalog(value) })
        .catch(cause => {
          const message = cause instanceof Error ? cause.message : String(cause)
          setError(current => current === undefined ? message : `${current}；${message}`)
        })
      const coreRequests = [
        callHive('assistant.list').then(value => { setAssistants(value.items) }),
        includeTeams
          ? callHive('team.list').then(value => { setTeams(value.items) })
          : Promise.resolve().then(() => { setTeams([]) }),
      ]
      const results = await Promise.allSettled(coreRequests)
      const failures = results
        .filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        .map(result => result.reason instanceof Error ? result.reason.message : String(result.reason))
      if (failures.length > 0) setError(failures.join('；'))
    } finally {
      setLoading(false)
    }
  }, [includeTeams])

  useEffect(() => {
    if (!active) return
    void load()
    return subscribeHive(() => { void load() }, () => { setError(t('事件连接已断开，正在等待重连')) })
  }, [active, load])

  return { catalog, assistants, teams, loading, error, load }
}

export function HiveSettingsSection(_props: SettingsSectionOwnerProps): JSX.Element {
  useLocale()
  const { catalog, assistants, loading, error, load } = useHiveData(false)
  return (
    <section className={css.settingsSection}>
      <div className={css.settingsHeading}>
        <div>
          <h1 className={css.settingsTitle}>{t('Agent 团队')}</h1>
          <p className={css.settingsDescription}>{t('管理可在不同团队间复用的助手、模型和权限配置。')}</p>
        </div>
        <div className={css.settingsHeaderActions}>
          <LocaleSelect className={css.localeSelect ?? ''} />
          <Button variant="ghost" size="sm" onClick={() => { void load() }} disabled={loading}>
            {loading ? t('刷新中…') : t('刷新')}
          </Button>
          <Button variant="primary" size="sm" onClick={openTeams}>
            {t('Open workbench')}
          </Button>
        </div>
      </div>
      {error && <div role="alert" className={css.error}>{error}</div>}
      <NotificationToggle />
      <HealthSummary />
      <AssistantPanel catalog={catalog} assistants={assistants} onChanged={load} />
    </section>
  )
}

export function HiveOverlay({ pickWorkspace }: { pickWorkspace: () => Promise<WorkspaceChoice | null> }): JSX.Element | null {
  // Re-render the whole shell when the interface language changes.
  useLocale()
  const { visible, createTeamRequest, selectedTeamId } = useHiveUi()
  const { catalog, assistants, teams, error, load } = useHiveData(true)
  const selectedTeam = teams.find(team => team.id === selectedTeamId)
  const hasExecutingTeam = teams.some(isTeamExecuting)
  const waiting = countWaiting(teams)
  useWaitingTitle(waiting, visible)
  useDesktopNotifications(teams, waiting)
  const headerTitle = selectedTeam?.name ?? t('Agent 团队')
  const headerSubtitle = selectedTeam === undefined
    ? t('多个平级 Agent，共享一个 Workspace')
    : t('{count} members · {path}', { count: Object.keys(selectedTeam.members).length, path: selectedTeam.workspacePath })

  if (!visible) return <FloatingTeamLauncher hasExecutingTeam={hasExecutingTeam} waiting={waiting} />

  return (
    <section className={css.fullscreenWorkbench} aria-label={t('Agent 团队工作台')}>
      <aside className={css.teamNavigator} aria-label={t('团队列表')}>
        <div className={css.teamNavigatorHeader}>
          <button
            type="button"
            className={css.teamNavigatorTitle}
            onClick={openTeams}
            aria-label={t('查看全部团队')}
            aria-current={selectedTeamId === undefined ? 'page' : undefined}
          >
            <IconAgentPresetOutlineRegular size={18} />
            <span>{t('团队')}</span>
          </button>
          <Tooltip label={t('组建团队')} delayMs={400}>
            <button type="button" className={css.teamNavigatorAdd} onClick={openTeamCreator} aria-label={t('组建团队')}>
              <IconPlusOutlineRegular size={16} />
            </button>
          </Tooltip>
        </div>
        <div className={css.teamNavigatorList}>
          {teams.length === 0
            ? <div className={css.teamNavigatorEmpty}>{t('还没有团队')}</div>
            : teams.map(team => {
              const isSelected = team.id === selectedTeamId
              const executing = isTeamExecuting(team)
              return (
                <button
                  key={team.id}
                  type="button"
                  className={`${css.teamNavigatorItem} ${isSelected ? css.teamNavigatorItemActive : ''}`}
                  onClick={() => { openTeam(team.id) }}
                  aria-current={isSelected ? 'page' : undefined}
                >
                  <span className={css.teamNavigatorItemTop}>
                    <strong>{team.name}</strong>
                    {executing && <span className={`${css.badge} ${css.badgeSuccess}`}>{t('任务执行中')}</span>}
                  </span>
                </button>
              )
            })}
        </div>
        <div className={css.teamNavigatorFooter}>
          <span>{t('{count} teams', { count: teams.length })}</span>
        </div>
      </aside>

      <div className={css.fullscreenWorkbenchMain}>
        <header className={css.shellHeader}>
          <div className={css.headerCopy}>
            <div className={css.shellTitleRow}>
              <h1 className={css.title} title={headerTitle}>{headerTitle}</h1>
              {selectedTeam !== undefined && isTeamExecuting(selectedTeam) && (
                <span className={`${css.badge} ${css.badgeSuccess ?? ''}`}>{t('任务执行中')}</span>
              )}
            </div>
            <p className={css.subtitle} title={headerSubtitle}>{headerSubtitle}</p>
          </div>
          <div className={css.shellHeaderActions}>
            <LocaleSelect className={css.localeSelect ?? ''} />
            <button type="button" className={css.iconButton} onClick={closeHive} aria-label={t('关闭工作台')}>
              <IconCloseOutlineRegular size={16} />
            </button>
          </div>
        </header>
        {error && <div role="alert" className={css.error}>{error}</div>}
        <main className={`${css.content} ${selectedTeam === undefined ? '' : css.workbenchContent ?? ''}`}>
          <TeamPanel
            catalog={catalog}
            assistants={assistants}
            teams={teams}
            createRequest={createTeamRequest}
            selectedTeamId={selectedTeamId}
            pickWorkspace={pickWorkspace}
            onChanged={load}
          />
        </main>
      </div>
    </section>
  )
}


function NotificationToggle(): JSX.Element {
  const [enabled, setEnabled] = useState(() => desktopNotificationsEnabled())
  return (
    <label className={css.notifyToggle}>
      <input
        type="checkbox"
        checked={enabled}
        onChange={event => {
          setEnabled(event.target.checked)
          setDesktopNotifications(event.target.checked)
        }}
      />
      <span>
        <strong>{t('Notify me when a member needs an answer')}</strong>
        <small>{t('Uses desktop notifications; the browser asks for permission once.')}</small>
      </span>
    </label>
  )
}

function HealthSummary(): JSX.Element {
  const [report, setReport] = useState<HealthReportView>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [copied, setCopied] = useState(false)

  const run = useCallback(async () => {
    setLoading(true)
    try {
      const next = await callHive('system.health', {})
      setReport(next)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void run() }, [run])

  async function copy(): Promise<void> {
    if (report === undefined) return
    await navigator.clipboard?.writeText(JSON.stringify(report, null, 2))
    setCopied(true)
    window.setTimeout(() => { setCopied(false) }, 1500)
  }

  return (
    <section className={css.healthBlock}>
      <div className={css.healthHeader}>
        <div>
          <strong>{t('Health check')}</strong>
          <small>{report === undefined
            ? t('Checking what the plugin can reach.')
            : t('plugin {version} · node {node}', { version: report.pluginVersion, node: report.nodeVersion })}</small>
        </div>
        <div className={css.healthActions}>
          <Button variant="ghost" size="sm" onClick={() => { void run() }} disabled={loading}>
            {loading ? t('Checking…') : t('Run checks')}
          </Button>
          <Button variant="outline" size="sm" onClick={() => { void copy() }} disabled={report === undefined}>
            {copied ? t('已复制') : t('Copy report')}
          </Button>
        </div>
      </div>
      {error && <div role="alert" className={css.error}>{error}</div>}
      <ul className={css.healthList}>
        {(report?.checks ?? []).map(check => (
          <li key={check.id} className={css.healthRow}>
            <span className={`${css.healthDot} ${check.status === 'ok' ? css.healthOk : check.status === 'warn' ? css.healthWarn : css.healthError}`} />
            <strong>{check.id}</strong>
            <span>{check.detail}</span>
          </li>
        ))}
      </ul>
      {report !== undefined && (
        <p className={css.healthCounts}>
          {t('{teams} teams · {members} members · {messages} messages · {watchers} watchers', {
            teams: report.counts.teams,
            members: report.counts.members,
            messages: report.counts.messages,
            watchers: report.watchers,
          })}
        </p>
      )}
    </section>
  )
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

const baseTitle = typeof document === 'undefined' ? '' : document.title

function useWaitingTitle(waiting: number, visible: boolean): void {
  useEffect(() => {
    if (typeof document === 'undefined') return
    document.title = waiting > 0 && !visible ? `(${waiting}) ${baseTitle}` : baseTitle
    return () => { document.title = baseTitle }
  }, [visible, waiting])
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
