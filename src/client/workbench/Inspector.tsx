import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  HealthReportView,
  TeamTaskView,
  TeamView,
  TeamWorkbenchView,
} from '../../transport/contracts.js'
import { callHive } from '../api.js'
import { t } from '../i18n/index.js'
import { taskStatusLabel } from '../labels.js'
import css from './Inspector.module.css'

export type InspectorTab = 'tasks' | 'timeline' | 'usage' | 'memory' | 'health'

const TAB_ORDER: ReadonlyArray<{ id: InspectorTab; label: string }> = [
  { id: 'tasks', label: 'Tasks' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'usage', label: 'Usage' },
  { id: 'memory', label: 'Memory' },
  { id: 'health', label: 'Health' },
]

const INSPECTOR_HEIGHT_KEY = 'dsh-hive:inspector-height'
const INSPECTOR_DEFAULT_HEIGHT = 260
const INSPECTOR_MIN_HEIGHT = 132

function readInspectorHeight(): number {
  try {
    const stored = Number(window.localStorage.getItem(INSPECTOR_HEIGHT_KEY))
    return Number.isFinite(stored) && stored >= INSPECTOR_MIN_HEIGHT
      ? stored
      : INSPECTOR_DEFAULT_HEIGHT
  } catch {
    return INSPECTOR_DEFAULT_HEIGHT
  }
}

function maxInspectorHeight(): number {
  return Math.max(INSPECTOR_MIN_HEIGHT, Math.min(720, window.innerHeight * 0.72))
}

function clampInspectorHeight(value: number): number {
  return Math.min(Math.max(value, INSPECTOR_MIN_HEIGHT), maxInspectorHeight())
}

export function WorkbenchInspector({
  team,
  snapshot,
  onReload,
}: {
  team: TeamView
  snapshot: TeamWorkbenchView | undefined
  onReload: () => Promise<void>
}): JSX.Element {
  const [tab, setTab] = useState<InspectorTab>('tasks')
  const [collapsed, setCollapsed] = useState(false)
  const [height, setHeight] = useState(readInspectorHeight)
  const waiting = snapshot?.tasks.filter(task => task.approval === 'pending').length ?? 0
  const blocked = snapshot?.tasks.filter(task => task.status === 'blocked' && task.approval !== 'pending').length ?? 0

  function startResize(event: React.PointerEvent<HTMLDivElement>): void {
    if (collapsed) return
    event.preventDefault()
    const startY = event.clientY
    const startHeight = height
    document.body.style.userSelect = 'none'
    document.body.style.cursor = 'row-resize'
    const move = (pointer: PointerEvent): void => {
      setHeight(clampInspectorHeight(startHeight - (pointer.clientY - startY)))
    }
    const stop = (): void => {
      document.body.style.userSelect = ''
      document.body.style.cursor = ''
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', stop)
      setHeight(current => {
        const next = clampInspectorHeight(current)
        try {
          window.localStorage.setItem(INSPECTOR_HEIGHT_KEY, String(next))
        } catch {
          // Height still applies for this session.
        }
        return next
      })
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', stop)
  }

  return (
    <section
      className={`${css.inspector} ${collapsed ? css.inspectorCollapsed : ''}`}
      style={collapsed ? undefined : { height: `${height}px` }}
      aria-label={t('Team inspector')}
    >
      <div
        className={css.resizeHandle}
        role="separator"
        aria-orientation="horizontal"
        aria-label={t('Drag to resize the inspector')}
        title={t('Drag to resize the inspector')}
        onPointerDown={startResize}
      />
      <header className={css.inspectorHeader}>
        <div className={css.tabs} role="tablist" aria-label={t('Team inspector')}>
          {TAB_ORDER.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              className={`${css.tab} ${tab === item.id ? css.tabActive : ''}`}
              onClick={() => { setTab(item.id); setCollapsed(false) }}
            >
              {t(tabLabel(item.id))}
              {item.id === 'tasks' && waiting > 0 && <span className={css.tabBadge}>{waiting}</span>}
              {item.id === 'tasks' && waiting === 0 && blocked > 0 && <span className={css.tabDot} />}
            </button>
          ))}
        </div>
        <button
          type="button"
          className={css.collapseButton}
          aria-label={collapsed ? t('Expand inspector') : t('Collapse inspector')}
          onClick={() => { setCollapsed(value => !value) }}
        >
          {collapsed ? '▴' : '▾'}
        </button>
      </header>
      {!collapsed && (
        <div className={css.inspectorBody}>
          {tab === 'tasks' && <TasksPanel team={team} snapshot={snapshot} onReload={onReload} />}
          {tab === 'timeline' && <TimelinePanel snapshot={snapshot} />}
          {tab === 'usage' && <UsagePanel snapshot={snapshot} team={team} />}
          {tab === 'memory' && <MemoryPanel team={team} snapshot={snapshot} onReload={onReload} />}
          {tab === 'health' && <HealthPanel team={team} />}
        </div>
      )}
    </section>
  )
}

function tabLabel(tab: InspectorTab): string {
  switch (tab) {
    case 'tasks': return 'Tasks'
    case 'timeline': return 'Timeline'
    case 'usage': return 'Usage'
    case 'memory': return 'Memory'
    case 'health': return 'Health'
  }
}

function TasksPanel({
  team,
  snapshot,
  onReload,
}: {
  team: TeamView
  snapshot: TeamWorkbenchView | undefined
  onReload: () => Promise<void>
}): JSX.Element {
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState<string>()
  const [error, setError] = useState<string>()
  const tasks = snapshot?.tasks ?? []
  const active = tasks.filter(task => ['pending', 'assigned', 'running', 'review'].includes(task.status))
  const waiting = tasks.filter(task => task.approval === 'pending')
  const blocked = tasks.filter(task => task.status === 'blocked' && task.approval !== 'pending')
  const done = tasks.filter(task => ['completed', 'failed', 'cancelled'].includes(task.status))

  async function cancelTask(task: TeamTaskView): Promise<void> {
    setBusy(task.id)
    try {
      await callHive('team.task.cancel', { teamId: team.id, taskId: task.id })
      setError(undefined)
      await onReload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(undefined)
    }
  }

  async function decide(task: TeamTaskView, decision: 'approve' | 'reject'): Promise<void> {
    setBusy(task.id)
    try {
      await callHive('team.task.decide', { teamId: team.id, taskId: task.id, decision })
      setError(undefined)
      await onReload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(undefined)
    }
  }

  return (
    <div className={css.panel}>
      <div className={css.panelToolbar}>
        <span className={css.panelHint}>
          {t('{active} active · {waiting} waiting · {done} done', {
            active: active.length + blocked.length,
            waiting: waiting.length,
            done: done.length,
          })}
        </span>
        <Button variant="outline" size="sm" onClick={() => { setCreating(value => !value) }}>
          <IconPlusOutlineRegular size={14} />
          {t('New task')}
        </Button>
      </div>
      {error && <div role="alert" className={css.error}>{error}</div>}
      {creating && (
        <TaskForm
          team={team}
          tasks={tasks}
          onCancel={() => { setCreating(false) }}
          onCreated={async () => { setCreating(false); await onReload() }}
        />
      )}
      <div className={css.taskGroups}>
        {waiting.length > 0 && (
          <TaskGroup title={t('Waiting for approval')} tone="warning" tasks={waiting} team={team} {...(busy === undefined ? {} : { busy })} onDecide={decide} />
        )}
        {blocked.length > 0 && (
          <TaskGroup title={t('Blocked')} tone="muted" tasks={blocked} team={team} {...(busy === undefined ? {} : { busy })} onCancel={cancelTask} />
        )}
        {active.length > 0 && (
          <TaskGroup title={t('In progress')} tone="active" tasks={active} team={team} {...(busy === undefined ? {} : { busy })} onCancel={cancelTask} />
        )}
        {done.length > 0 && (
          <TaskGroup title={t('Finished')} tone="muted" tasks={done} team={team} />
        )}
        {tasks.length === 0 && !creating && (
          <p className={css.empty}>{t('No tasks yet. The Leader creates them, or add one yourself.')}</p>
        )}
      </div>
    </div>
  )
}

function TaskGroup({
  title,
  tone,
  tasks,
  team,
  busy,
  onDecide,
  onCancel,
}: {
  title: string
  tone: 'warning' | 'active' | 'muted'
  tasks: TeamTaskView[]
  team: TeamView
  busy?: string
  onDecide?: (task: TeamTaskView, decision: 'approve' | 'reject') => Promise<void>
  onCancel?: (task: TeamTaskView) => Promise<void>
}): JSX.Element {
  return (
    <section className={css.taskGroup}>
      <h4 className={`${css.groupTitle} ${tone === 'warning' ? css.groupWarning : ''}`}>
        {title}
        <span className={css.groupCount}>{tasks.length}</span>
      </h4>
      <ul className={css.taskList}>
        {tasks.map(task => (
          <li key={task.id} className={css.taskRow}>
            <div className={css.taskMain}>
              <span className={css.taskTitle} title={task.description || task.title}>{task.title}</span>
              <span className={css.taskMeta}>
                {ownerName(team, task.ownerSlotId) ?? t('Unassigned')}
                <span className={css.dot}>·</span>
                {taskStatusLabel(task.status)}
                {task.blockedBy.length > 0 && (
                  <>
                    <span className={css.dot}>·</span>
                    {t('blocked by {count}', { count: task.blockedBy.length })}
                  </>
                )}
              </span>
            </div>
            {task.approval === 'pending' && onDecide !== undefined && (
              <div className={css.taskActions}>
                <button
                  type="button"
                  className={css.rejectButton}
                  disabled={busy === task.id}
                  onClick={() => { void onDecide(task, 'reject') }}
                >{t('Reject')}</button>
                <button
                  type="button"
                  className={css.approveButton}
                  disabled={busy === task.id}
                  onClick={() => { void onDecide(task, 'approve') }}
                >{t('Approve')}</button>
              </div>
            )}
            {task.approval !== 'pending'
              && onCancel !== undefined
              && task.status !== 'completed'
              && task.status !== 'failed'
              && task.status !== 'cancelled' && (
                <div className={css.taskActions}>
                  <button
                    type="button"
                    className={css.rejectButton}
                    disabled={busy === task.id}
                    onClick={() => { void onCancel(task) }}
                  >{t('取消')}</button>
                </div>
              )}
          </li>
        ))}
      </ul>
    </section>
  )
}

function TaskForm({
  team,
  tasks,
  onCancel,
  onCreated,
}: {
  team: TeamView
  tasks: TeamTaskView[]
  onCancel: () => void
  onCreated: () => Promise<void>
}): JSX.Element {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [ownerSlotId, setOwnerSlotId] = useState('')
  const [dependencies, setDependencies] = useState<string[]>([])
  const [requiresApproval, setRequiresApproval] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  async function submit(): Promise<void> {
    if (title.trim().length === 0 || saving) return
    setSaving(true)
    try {
      await callHive('team.task.create', {
        teamId: team.id,
        title,
        ...(description.trim().length === 0 ? {} : { description }),
        ...(ownerSlotId === '' ? {} : { ownerSlotId }),
        ...(dependencies.length === 0 ? {} : { dependencyIds: dependencies }),
        ...(requiresApproval ? { requiresApproval } : {}),
      })
      await onCreated()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={css.taskForm}>
      <input
        autoFocus
        value={title}
        placeholder={t('Task title')}
        onChange={event => { setTitle(event.target.value) }}
        className={css.input}
      />
      <textarea
        value={description}
        rows={2}
        placeholder={t('What should be done?')}
        onChange={event => { setDescription(event.target.value) }}
        className={css.textarea}
      />
      <div className={css.formRow}>
        <select value={ownerSlotId} onChange={event => { setOwnerSlotId(event.target.value) }} className={css.select}>
          <option value="">{t('Unassigned')}</option>
          {Object.values(team.members).map(member => (
            <option key={member.id} value={member.id}>{member.displayName}</option>
          ))}
        </select>
        <select
          multiple
          value={dependencies}
          onChange={event => {
            setDependencies(Array.from(event.target.selectedOptions, option => option.value))
          }}
          className={css.select}
          aria-label={t('Depends on')}
        >
          {tasks.filter(task => task.status !== 'cancelled').map(task => (
            <option key={task.id} value={task.id}>{task.title}</option>
          ))}
        </select>
        <label className={css.checkbox}>
          <input
            type="checkbox"
            checked={requiresApproval}
            onChange={event => { setRequiresApproval(event.target.checked) }}
          />
          {t('Ask me before it starts')}
        </label>
      </div>
      {error && <div role="alert" className={css.error}>{error}</div>}
      <div className={css.formActions}>
        <Button variant="outline" size="sm" onClick={onCancel} disabled={saving}>{t('Cancel')}</Button>
        <Button variant="primary" size="sm" onClick={() => { void submit() }} disabled={saving || title.trim().length === 0}>
          {saving ? t('Creating…') : t('Create task')}
        </Button>
      </div>
    </div>
  )
}

function TimelinePanel({ snapshot }: { snapshot: TeamWorkbenchView | undefined }): JSX.Element {
  const activities = snapshot?.activities ?? []
  const conflicts = snapshot?.conflicts ?? []
  return (
    <div className={css.panel}>
      {conflicts.length > 0 && (
        <ul className={css.conflictList}>
          {conflicts.map(conflict => (
            <li key={conflict.path} className={css.conflictRow}>
              <strong>{conflict.path}</strong>
              <span>
                {t('{names} edited this file recently', {
                  names: conflict.slotIds.map(id => snapshot?.conversations.find(item => item.slotId === id)?.slotId.slice(0, 6) ?? id.slice(0, 6)).join(', '),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {activities.length === 0
        ? <p className={css.empty}>{t('Nothing has happened yet.')}</p>
        : (
            <ol className={css.timeline}>
              {activities.map(activity => (
                <li key={activity.id} className={css.timelineRow}>
                  <span className={css.timelineTime}>{formatTime(activity.createdAt)}</span>
                  <span className={css.timelineText}>{activity.summary}</span>
                </li>
              ))}
            </ol>
          )}
    </div>
  )
}

function UsagePanel({ snapshot, team }: { snapshot: TeamWorkbenchView | undefined; team: TeamView }): JSX.Element {
  const usage = snapshot?.usage
  const members = Object.values(team.members)
  const totalCacheHit = usage === undefined || usage.total.inputTokens === 0
    ? 0
    : Math.round(usage.total.cacheReadTokens / usage.total.inputTokens * 100)
  return (
    <div className={css.panel}>
      <div className={css.usageHeader}>
        <div>
          <span className={css.usageTotal}>{formatTokens(usage?.total.usedTokens ?? 0)}</span>
          <span className={css.usageLabel}>{t('tokens used by the team')}</span>
        </div>
        <div className={css.usageSide}>
          <span>{t('cache hit {percent}%', { percent: totalCacheHit })}</span>
          <span>{t('{input} in · {output} out', {
            input: formatTokens(usage?.total.inputTokens ?? 0),
            output: formatTokens(usage?.total.outputTokens ?? 0),
          })}</span>
        </div>
      </div>
      <ul className={css.usageList}>
        {members.map(member => {
          const entry = usage?.members.find(item => item.slotId === member.id)
          const used = entry?.usedTokens ?? 0
          const window = entry?.contextWindow
          const percent = window === undefined ? 0 : Math.min(100, Math.round(used / window * 100))
          return (
            <li key={member.id} className={css.usageRow}>
              <span className={css.usageName}>{member.displayName}</span>
              <span className={css.usageBar}>
                <span className={css.usageBarFill} style={{ width: `${Math.max(percent, used > 0 ? 3 : 0)}%` }} />
              </span>
              <span className={css.usageValue}>
                {formatTokens(used)}
                {window === undefined ? '' : ` / ${formatTokens(window)}`}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

function MemoryPanel({
  team,
  snapshot,
  onReload,
}: {
  team: TeamView
  snapshot: TeamWorkbenchView | undefined
  onReload: () => Promise<void>
}): JSX.Element {
  const memory = snapshot?.memory
  const [content, setContent] = useState(memory?.content ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [saved, setSaved] = useState(false)
  useEffect(() => { setContent(memory?.content ?? '') }, [memory?.content])
  const bytes = useMemo(() => new TextEncoder().encode(content).length, [content])
  const limit = memory?.limitBytes ?? 16 * 1024

  async function save(): Promise<void> {
    setSaving(true)
    try {
      await callHive('team.memory.set', { teamId: team.id, content })
      setSaved(true)
      setError(undefined)
      window.setTimeout(() => { setSaved(false) }, 1500)
      await onReload()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className={css.panel}>
      <p className={css.panelHint}>
        {t('Decisions and conventions every member should know. Stored in .dsh-hive/memory.md and added to each member prompt.')}
      </p>
      <textarea
        className={css.memoryEditor}
        value={content}
        rows={6}
        placeholder={t('Example: we use pnpm, tests run with npm test, never touch generated files.')}
        onChange={event => { setContent(event.target.value) }}
      />
      {error && <div role="alert" className={css.error}>{error}</div>}
      <div className={css.formActions}>
        <span className={`${css.panelHint} ${bytes > limit ? css.error : ''}`}>
          {bytes} / {limit} {t('bytes')}
        </span>
        <Button variant="primary" size="sm" onClick={() => { void save() }} disabled={saving || bytes > limit}>
          {saving ? t('Saving…') : saved ? t('Saved') : t('Save memory')}
        </Button>
      </div>
    </div>
  )
}

function HealthPanel({ team }: { team: TeamView }): JSX.Element {
  const [report, setReport] = useState<HealthReportView>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()

  const run = useCallback(async () => {
    setLoading(true)
    try {
      const next = await callHive('system.health', { teamId: team.id })
      setReport(next)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setLoading(false)
    }
  }, [team.id])

  useEffect(() => { void run() }, [run])

  return (
    <div className={css.panel}>
      <div className={css.panelToolbar}>
        <span className={css.panelHint}>
          {report === undefined
            ? t('Run the checks to see what the plugin can reach.')
            : t('plugin {version} · node {node}', { version: report.pluginVersion, node: report.nodeVersion })}
        </span>
        <Button variant="outline" size="sm" onClick={() => { void run() }} disabled={loading}>
          {loading ? t('Checking…') : t('Run checks')}
        </Button>
      </div>
      {error && <div role="alert" className={css.error}>{error}</div>}
      <ul className={css.checkList}>
        {(report?.checks ?? []).map(check => (
          <li key={check.id} className={css.checkRow}>
            <span className={`${css.checkDot} ${check.status === 'ok' ? css.checkOk : check.status === 'warn' ? css.checkWarn : css.checkError}`} />
            <strong>{check.id}</strong>
            <span>{check.detail}</span>
          </li>
        ))}
      </ul>
      {report !== undefined && (
        <p className={css.panelHint}>
          {t('{teams} teams · {members} members · {messages} messages · {watchers} watchers', {
            teams: report.counts.teams,
            members: report.counts.members,
            messages: report.counts.messages,
            watchers: report.watchers,
          })}
        </p>
      )}
    </div>
  )
}

function ownerName(team: TeamView, slotId: string | undefined): string | undefined {
  return slotId === undefined ? undefined : team.members[slotId]?.displayName
}

function formatTokens(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value >= 100_000 ? 0 : 1)}k`
  return `${(value / 1_000_000).toFixed(1)}m`
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}
