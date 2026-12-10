import { useCallback, useEffect, useRef, useState } from 'react'
import {
  IconBranchOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenRegular,
  IconRefreshOutlineRegular,
  IconRightUpOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  TeamView,
  WorkspaceEntryView,
  WorkspaceFileView,
  WorkspaceGitChangeView,
  WorkspaceGitDiffView,
  WorkspaceGitStatusView,
} from '../../transport/contracts.js'
import { callHive, subscribeHiveWorkspace } from '../api.js'
import { AnimatedModal } from '../shared.js'
import css from './WorkspacePanel.module.css'
import { t } from '../i18n/index.js'

export function WorkspacePanel({
  team,
  refreshSignal,
  onCollapse,
}: {
  team: TeamView
  refreshSignal: number
  onCollapse: () => void
}): JSX.Element {
  const [activeTab, setActiveTab] = useState<'files' | 'changes'>('files')
  const [entries, setEntries] = useState<WorkspaceEntryView[]>([])
  const [gitStatus, setGitStatus] = useState<WorkspaceGitStatusView>()
  const [diffTarget, setDiffTarget] = useState<WorkspaceDiffTarget>()
  const [fileError, setFileError] = useState<string>()
  const [gitError, setGitError] = useState<string>()
  const [fileRefreshing, setFileRefreshing] = useState(false)
  const [gitRefreshing, setGitRefreshing] = useState(false)
  const [treeRefreshToken, setTreeRefreshToken] = useState(0)
  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<WorkspaceEntryView[] | undefined>()
  const [searching, setSearching] = useState(false)
  const [preview, setPreview] = useState<{ path: string; view: WorkspaceFileView } | undefined>()
  const [previewLoading, setPreviewLoading] = useState<string>()
  const fileLoadGeneration = useRef(0)
  const gitLoadGeneration = useRef(0)

  const loadFiles = useCallback(async (): Promise<void> => {
    const generation = ++fileLoadGeneration.current
    setFileRefreshing(true)
    try {
      const next = await callHive('team.workspace.list', { teamId: team.id })
      if (generation !== fileLoadGeneration.current) return
      setEntries(next)
      setTreeRefreshToken(current => current + 1)
      setFileError(undefined)
    } catch (cause) {
      if (generation !== fileLoadGeneration.current) return
      setFileError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (generation === fileLoadGeneration.current) setFileRefreshing(false)
    }
  }, [team.id])

  const loadChanges = useCallback(async (): Promise<void> => {
    const generation = ++gitLoadGeneration.current
    setGitRefreshing(true)
    try {
      const next = await callHive('team.workspace.changes', { teamId: team.id })
      if (generation !== gitLoadGeneration.current) return
      setGitStatus(next)
      setGitError(undefined)
    } catch (cause) {
      if (generation !== gitLoadGeneration.current) return
      setGitError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (generation === gitLoadGeneration.current) setGitRefreshing(false)
    }
  }, [team.id])

  const load = useCallback(async (): Promise<void> => {
    await Promise.allSettled([loadFiles(), loadChanges()])
  }, [loadChanges, loadFiles])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    if (refreshSignal === 0) return
    const timer = setTimeout(() => { void load() }, 600)
    return () => { clearTimeout(timer) }
  }, [load, refreshSignal])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeHiveWorkspace(team.id, () => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => { void load() }, 250)
    }, () => {})
    return () => {
      if (timer !== undefined) clearTimeout(timer)
      unsubscribe()
    }
  }, [load, team.id])

  useEffect(() => {
    const trimmed = query.trim()
    if (trimmed.length === 0) {
      setSearchResults(undefined)
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = window.setTimeout(() => {
      void callHive('team.workspace.search', { teamId: team.id, query: trimmed, limit: 60 })
        .then(results => { setSearchResults(results) })
        .catch(() => { setSearchResults([]) })
        .finally(() => { setSearching(false) })
    }, 150)
    return () => { window.clearTimeout(timer) }
  }, [query, team.id])

  async function openFile(path: string): Promise<void> {
    setPreviewLoading(path)
    try {
      const view = await callHive('team.workspace.read', { teamId: team.id, path })
      setPreview({ path, view })
    } catch (cause) {
      setFileError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPreviewLoading(undefined)
    }
  }

  const refreshing = fileRefreshing || gitRefreshing
  return (
    <>
      <aside className={css.workspacePanel}>
        <div className={css.workspaceHeader}>
          <div><strong>Workspace</strong><span>{team.workspacePath}</span></div>
          <div className={css.workspaceHeaderActions}>
            <Tooltip label={refreshing ? t('刷新中…') : t('刷新 Workspace')} side="bottom" delayMs={400}>
              <button
                type="button"
                className={`${css.workspaceRefreshButton} ${refreshing ? css.workspaceRefreshButtonBusy : ''}`}
                disabled={refreshing}
                aria-label={refreshing ? t('正在刷新 Workspace') : t('刷新 Workspace')}
                onClick={() => { void load() }}
              >
                <IconRefreshOutlineRegular size={16} />
              </button>
            </Tooltip>
            <Tooltip label={t('收起 Workspace')} side="bottom" delayMs={400}>
              <button
                type="button"
                className={css.workspaceRefreshButton}
                aria-label={t('收起 Workspace')}
                onClick={onCollapse}
              >
                <IconChevronRightOutlineRegular size={14} />
              </button>
            </Tooltip>
          </div>
        </div>
        <div className={css.workspaceTabs} role="tablist" aria-label={t('Workspace 视图')}>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'files'}
            className={activeTab === 'files' ? css.workspaceTabActive : ''}
            onClick={() => { setActiveTab('files') }}
          >{t('文件')}</button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'changes'}
            className={activeTab === 'changes' ? css.workspaceTabActive : ''}
            onClick={() => { setActiveTab('changes') }}
          >
            {t('变更')}
            {gitStatus?.state === 'repository' && gitStatus.changes.length > 0
              ? <span>{gitStatus.changes.length}</span>
              : null}
          </button>
        </div>
        <div className={css.workspaceContent}>
          {activeTab === 'files' ? (
            <div className={css.fileTree}>
              <input
                type="search"
                value={query}
                className={css.fileSearch}
                placeholder={t('Search files')}
                aria-label={t('Search files')}
                onChange={event => { setQuery(event.target.value) }}
              />
              {searchResults !== undefined
                ? (
                    <div className={css.searchResults}>
                      {searchResults.map(result => (
                        <button
                          key={result.path}
                          type="button"
                          className={css.searchResultRow}
                          onClick={() => { void openFile(result.path) }}
                          title={result.path}
                        >
                          <span className={css.fileKindIcon}>{result.kind === 'directory' ? '▸' : '·'}</span>
                          <span>{result.path}</span>
                          {previewLoading === result.path && <span className={css.fileEmpty}>{t('Loading…')}</span>}
                        </button>
                      ))}
                      {searchResults.length === 0 && (
                        <span className={css.fileEmpty}>{searching ? t('正在搜索…') : t('没有匹配的 Workspace 文件')}</span>
                      )}
                    </div>
                  )
                : entries.map(entry => (
                    <WorkspaceTreeRow
                      key={entry.path}
                      teamId={team.id}
                      entry={entry}
                      depth={0}
                      refreshToken={treeRefreshToken}
                      onOpenFile={path => { void openFile(path) }}
                    />
                  ))}
              {searchResults === undefined && entries.length === 0 && !fileError && (
                <span className={css.fileEmpty}>{fileRefreshing ? t('正在读取目录…') : t('目录为空')}</span>
              )}
              {fileError && <span className={css.fileError}>{fileError}</span>}
            </div>
          ) : (
            <WorkspaceChanges
              status={gitStatus}
              error={gitError}
              refreshing={gitRefreshing}
              onOpenDiff={setDiffTarget}
            />
          )}
        </div>
      </aside>
      <WorkspaceDiffDialog
        teamId={team.id}
        target={diffTarget}
        onClose={() => { setDiffTarget(undefined) }}
      />
      <AnimatedModal
        open={preview !== undefined}
        onClose={() => { setPreview(undefined) }}
        title={preview?.path ?? t('文件变更')}
        closeLabel={t('Close preview')}
        className={css.previewDialog ?? ''}
      >
        {preview !== undefined && (
          <div className={css.previewShell}>
            <div className={css.previewMeta}>
              <span>
                {preview.view.kind === 'missing'
                  ? t('File not found')
                  : `${formatBytes(preview.view.bytes)}${preview.view.truncated ? ` · ${t('preview truncated')}` : ''}`}
              </span>
              <button
                type="button"
                className={css.previewButton}
                onClick={() => { void navigator.clipboard?.writeText(preview.path) }}
              >
                {t('Copy path')}
              </button>
            </div>
            <div className={css.previewBody}>
              {preview.view.kind === 'binary' && (
                <p className={css.previewHint}>{t('Binary files cannot be shown as text.')}</p>
              )}
              {preview.view.kind === 'missing' && (
                <p className={css.previewHint}>{t('This file no longer exists.')}</p>
              )}
              {preview.view.kind === 'text' && (
                <pre className={css.previewCode}>{preview.view.content}</pre>
              )}
            </div>
          </div>
        )}
      </AnimatedModal>
    </>
  )
}

interface WorkspaceDiffTarget {
  change: WorkspaceGitChangeView
  scope: 'staged' | 'unstaged'
}

function WorkspaceChanges({
  status,
  error,
  refreshing,
  onOpenDiff,
}: {
  status: WorkspaceGitStatusView | undefined
  error: string | undefined
  refreshing: boolean
  onOpenDiff: (target: WorkspaceDiffTarget) => void
}): JSX.Element {
  if (error !== undefined) return <span className={css.fileError}>{error}</span>
  if (status === undefined) return <span className={css.fileEmpty}>{refreshing ? t('正在读取 Git 状态…') : t('暂无状态')}</span>
  if (status.state === 'not-repository') {
    return (
      <div className={css.workspaceGitEmpty}>
        <span><IconBranchOutlineRegular size={20} /></span>
        <strong>{t('当前 Workspace 不是 Git 仓库')}</strong>
        <p>{t('仍可在“文件”中浏览工作区内容。')}</p>
      </div>
    )
  }
  if (status.changes.length === 0) {
    return (
      <div className={css.workspaceGitEmpty}>
        <span><IconBranchOutlineRegular size={20} /></span>
        <strong>{t('没有未提交变更')}</strong>
        <p>{t('Workspace 当前处于干净状态。')}</p>
      </div>
    )
  }

  const conflicted = status.changes.filter(change => change.kind === 'unmerged')
  const staged = status.changes.filter(change => change.staged && change.kind !== 'unmerged')
  const modified = status.changes.filter(change => change.unstaged && !['unmerged', 'untracked'].includes(change.kind))
  const untracked = status.changes.filter(change => change.kind === 'untracked')
  return (
    <div className={css.workspaceChanges}>
      <WorkspaceChangeGroup title={t('冲突')} changes={conflicted} scope="unstaged" onOpenDiff={onOpenDiff} />
      <WorkspaceChangeGroup title={t('已暂存')} changes={staged} scope="staged" onOpenDiff={onOpenDiff} />
      <WorkspaceChangeGroup title={t('已修改')} changes={modified} scope="unstaged" onOpenDiff={onOpenDiff} />
      <WorkspaceChangeGroup title={t('未跟踪')} changes={untracked} scope="unstaged" onOpenDiff={onOpenDiff} />
      {status.truncated && <span className={css.workspaceChangesTruncated}>{t('变更过多，仅显示前 2000 项。')}</span>}
    </div>
  )
}

function WorkspaceChangeGroup({
  title,
  changes,
  scope,
  onOpenDiff,
}: {
  title: string
  changes: WorkspaceGitChangeView[]
  scope: 'staged' | 'unstaged'
  onOpenDiff: (target: WorkspaceDiffTarget) => void
}): JSX.Element | null {
  if (changes.length === 0) return null
  return (
    <section className={css.workspaceChangeGroup}>
      <header><strong>{title}</strong><span>{changes.length}</span></header>
      {changes.map(change => (
        <button
          type="button"
          className={css.workspaceChangeRow}
          key={`${title}:${change.path}`}
          title={t('Preview {path}', { path: change.path })}
          onClick={() => { onOpenDiff({ change, scope }) }}
        >
          <span className={`${css.workspaceChangeCode} ${workspaceChangeTone(change)}`}>
            {workspaceChangeCode(change)}
          </span>
          <span className={css.workspaceChangePath}>
            {change.originalPath === undefined ? change.path : `${change.originalPath} → ${change.path}`}
          </span>
        </button>
      ))}
    </section>
  )
}

function WorkspaceDiffDialog({
  teamId,
  target,
  onClose,
}: {
  teamId: string
  target: WorkspaceDiffTarget | undefined
  onClose: () => void
}): JSX.Element {
  const [diff, setDiff] = useState<WorkspaceGitDiffView>()
  const [layout, setLayout] = useState<'unified' | 'split'>('unified')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const themeType = useHarnessThemeType()

  useEffect(() => {
    if (target === undefined) {
      setDiff(undefined)
      setError(undefined)
      return
    }
    let active = true
    setLoading(true)
    setDiff(undefined)
    setError(undefined)
    void callHive('team.workspace.diff', {
      teamId,
      path: target.change.path,
      scope: target.scope,
      layout,
      theme: themeType,
    }).then(next => {
      if (active) setDiff(next)
    }).catch(cause => {
      if (active) setError(cause instanceof Error ? cause.message : String(cause))
    }).finally(() => {
      if (active) setLoading(false)
    })
    return () => { active = false }
  }, [layout, target, teamId, themeType])

  const scopeLabel = target?.scope === 'staged' ? t('已暂存') : t('工作区')
  const hasTextPatch = diff !== undefined && !diff.binary && diff.html.length > 0
  return (
    <AnimatedModal
      open={target !== undefined}
      onClose={onClose}
      title={target?.change.path ?? t('文件变更')}
      className={css.workspaceDiffDialog ?? ''}
      headless
    >
      <div className={css.workspaceDiffShell}>
        <header className={css.workspaceDiffHeader}>
          <div className={css.workspaceDiffHeading}>
            <div className={css.workspaceDiffTitleRow}>
              <h2>{target?.change.path ?? t('文件变更')}</h2>
              <span>{workspaceChangeLabel(target?.change.kind)}</span>
            </div>
            <p>{t('{scope} changes · read-only preview', { scope: scopeLabel })}</p>
          </div>
          <div className={css.workspaceDiffHeaderActions}>
            <div className={css.workspaceDiffLayout} role="group" aria-label={t('Diff 布局')}>
              <button
                type="button"
                className={layout === 'unified' ? css.workspaceDiffLayoutActive : ''}
                onClick={() => { setLayout('unified') }}
              >{t('统一')}</button>
              <button
                type="button"
                className={layout === 'split' ? css.workspaceDiffLayoutActive : ''}
                onClick={() => { setLayout('split') }}
              >{t('分栏')}</button>
            </div>
            <button type="button" className={css.workspaceDiffClose} aria-label={t('关闭变更预览')} onClick={onClose}>
              <IconCloseOutlineRegular size={16} />
            </button>
          </div>
        </header>
        <div className={css.workspaceDiffBody}>
          {loading && <div className={css.workspaceDiffState}>{t('正在读取文件变更…')}</div>}
          {error && <div role="alert" className={css.workspaceDiffError}>{error}</div>}
          {diff?.binary && <div className={css.workspaceDiffState}>{t('二进制文件无法显示文本 Diff。')}</div>}
          {diff !== undefined && !diff.binary && !hasTextPatch && (
            <div className={css.workspaceDiffState}>{t('这个文件只有元数据变化，没有可显示的文本差异。')}</div>
          )}
          {hasTextPatch && diff !== undefined && <WorkspaceDiffHtml html={diff.html} />}
        </div>
      </div>
    </AnimatedModal>
  )
}

function WorkspaceDiffHtml({ html }: { html: string }): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const host = hostRef.current
    if (host === null) return
    const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' })
    root.innerHTML = html
    return () => { root.replaceChildren() }
  }, [html])
  return <div ref={hostRef} className={css.workspaceDiffVirtualizer} />
}

function useHarnessThemeType(): 'light' | 'dark' {
  const readTheme = (): 'light' | 'dark' => (
    typeof document !== 'undefined' && document.body.hasAttribute('data-ds-dark-theme') ? 'dark' : 'light'
  )
  const [themeType, setThemeType] = useState<'light' | 'dark'>(readTheme)
  useEffect(() => {
    const observer = new MutationObserver(() => { setThemeType(readTheme()) })
    observer.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
    return () => { observer.disconnect() }
  }, [])
  return themeType
}

function workspaceChangeLabel(kind: WorkspaceGitChangeView['kind'] | undefined): string {
  if (kind === 'added') return t('新增文件')
  if (kind === 'deleted') return t('删除文件')
  if (kind === 'renamed') return t('重命名')
  if (kind === 'copied') return t('复制文件')
  if (kind === 'unmerged') return t('冲突文件')
  if (kind === 'untracked') return t('未跟踪文件')
  if (kind === 'type-changed') return t('类型变化')
  return t('修改文件')
}

function workspaceChangeCode(change: WorkspaceGitChangeView): string {
  if (change.kind === 'untracked') return 'U'
  if (change.kind === 'unmerged') return '!'
  if (change.kind === 'added') return 'A'
  if (change.kind === 'deleted') return 'D'
  if (change.kind === 'renamed') return 'R'
  if (change.kind === 'copied') return 'C'
  if (change.kind === 'type-changed') return 'T'
  return 'M'
}

function workspaceChangeTone(change: WorkspaceGitChangeView): string {
  if (change.kind === 'added' || change.kind === 'untracked') return css.workspaceChangeAdded!
  if (change.kind === 'deleted' || change.kind === 'unmerged') return css.workspaceChangeDeleted!
  if (change.kind === 'renamed' || change.kind === 'copied') return css.workspaceChangeRenamed!
  return css.workspaceChangeModified!
}

function WorkspaceTreeRow({
  teamId,
  entry,
  depth,
  refreshToken,
  onOpenFile,
}: {
  teamId: string
  entry: WorkspaceEntryView
  depth: number
  refreshToken: number
  onOpenFile: (path: string) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const [children, setChildren] = useState<WorkspaceEntryView[]>()
  useEffect(() => {
    if (!open || entry.kind !== 'directory') return
    let active = true
    void callHive('team.workspace.list', { teamId, path: entry.path })
      .then(next => { if (active) setChildren(next) })
      .catch(() => { if (active) setChildren([]) })
    return () => { active = false }
  }, [entry.kind, entry.path, open, refreshToken, teamId])

  function toggle(): void {
    if (entry.kind === 'directory') setOpen(current => !current)
    else if (entry.kind === 'file') onOpenFile(entry.path)
  }

  return (
    <div>
      <button type="button" className={css.fileRow} style={{ paddingLeft: 8 + depth * 14 }} onClick={toggle}>
        <span className={`${css.fileDisclosure} ${open ? css.fileDisclosureOpen : ''}`}>
          {entry.kind === 'directory'
            ? <IconChevronRightOutlineRegular size={12} />
            : entry.kind === 'symlink'
              ? <IconRightUpOutlineRegular size={12} />
              : null}
        </span>
        <span className={css.fileKindIcon}>
          {entry.kind === 'directory'
            ? open ? <IconFolderOpenRegular size={16} /> : <IconFolderCloseRegular size={16} />
            : <FileOutlineIcon size={16} />}
        </span>
        <span>{entry.name}</span>
      </button>
      {open && children?.map(child => (
        <WorkspaceTreeRow
          key={child.path}
          teamId={teamId}
          entry={child}
          depth={depth + 1}
          refreshToken={refreshToken}
          onOpenFile={onOpenFile}
        />
      ))}
    </div>
  )
}

function FileOutlineIcon({ size }: { size: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M4 1.75h4.5L12 5.25v9H4v-12.5Z"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M8.5 1.75v3.5H12" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
    </svg>
  )
}


function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
