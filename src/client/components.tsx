import { useCallback, useEffect, useState } from 'react'
import {
  Button, IconAgentPresetOutlineRegular, IconChevronLeftOutlineMedium, IconChevronRightOutlineMedium, IconCloseOutlineRegular, IconPlusOutlineRegular, Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type { SettingsSectionOwnerProps } from '@deepseek-ai/dsh-client-ui-settings/client'
import { AssistantPanel } from './assistants/AssistantPanel.js'
import {
  callHive,
  subscribeHive,
} from './api.js'
import { closeHive, openTeam, openTeamCreator, openTeams, useHiveUi } from './store.js'
import { desktopNotificationsEnabled, setDesktopNotifications } from './sidebar.js'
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
import { t } from './i18n/index.js'

export type { WorkspaceChoice } from './types.js'

const NAVIGATOR_KEY = 'dsh-hive:team-list'

function readNavigatorOpen(): boolean {
  try {
    return window.localStorage.getItem(NAVIGATOR_KEY) !== 'closed'
  } catch {
    return true
  }
}

function storeNavigatorOpen(open: boolean): void {
  try {
    window.localStorage.setItem(NAVIGATOR_KEY, open ? 'open' : 'closed')
  } catch {
    // The toggle still applies for the current session.
  }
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
  const { catalog, assistants, loading, error, load } = useHiveData(false)
  return (
    <section className={css.settingsSection}>
      <div className={css.settingsHeading}>
        <div>
          <h1 className={css.settingsTitle}>{t('Agent 团队')}</h1>
          <p className={css.settingsDescription}>{t('管理可在不同团队间复用的助手、模型和权限配置。')}</p>
        </div>
        <div className={css.settingsHeaderActions}>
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

export function HiveOverlay({
  pickWorkspace,
  openSession,
}: {
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  openSession: (sessionId: string) => void
}): JSX.Element | null {
  const [navigatorOpen, setNavigatorOpen] = useState(readNavigatorOpen)
  const desktopChrome = typeof navigator !== 'undefined'
    && /Electron|DeepSeek Harness/i.test(navigator.userAgent)
  const macChrome = desktopChrome && typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent)
  const { visible, createTeamRequest, selectedTeamId } = useHiveUi()
  useEffect(() => {
    // While the overlay is closed, approvals and questions belong to the native chat.
    void callHive('team.ui.setVisible', { visible }).catch(() => {})
  }, [visible])
  const { catalog, assistants, teams, error, load } = useHiveData(true)
  const selectedTeam = teams.find(team => team.id === selectedTeamId)
  const headerTitle = selectedTeam?.name ?? t('Agent 团队')
  const headerSubtitle = selectedTeam === undefined
    ? t('多个平级 Agent，共享一个 Workspace')
    : t('{count} members · {path}', { count: Object.keys(selectedTeam.members).length, path: selectedTeam.workspacePath })

  if (!visible) return null

  return (
    <section
      className={`${css.fullscreenWorkbench} ${navigatorOpen ? '' : css.fullscreenWorkbenchWide} ${desktopChrome ? css.desktopChrome : ''} ${macChrome ? css.macChrome : ''}`}
      aria-label={t('Agent 团队工作台')}
    >
      {navigatorOpen && <aside className={css.teamNavigator} aria-label={t('团队列表')}>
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
        <button
          type="button"
          className={css.navigatorCollapse}
          onClick={() => {
            setNavigatorOpen(false)
            storeNavigatorOpen(false)
          }}
          aria-label={t('Hide the team list')}
          title={t('Hide the team list')}
        >
          <IconChevronLeftOutlineMedium size={16} />
        </button>
      </aside>}

      <div className={css.fullscreenWorkbenchMain}>
        {!navigatorOpen && (
          <button
            type="button"
            className={css.navigatorExpand}
            onClick={() => {
              setNavigatorOpen(true)
              storeNavigatorOpen(true)
            }}
            aria-label={t('Show the team list')}
            title={t('Show the team list')}
          >
            <IconChevronRightOutlineMedium size={16} />
          </button>
        )}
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
            openSession={openSession}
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
