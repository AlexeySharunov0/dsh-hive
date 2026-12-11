import type { FormEvent } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Button,
  IconChevronLeftOutlineRegular,
  IconCloseOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconPlusOutlineRegular,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import type {
  AssistantView,
  CatalogView,
  TeamExportView,
  TeamView,
  TeamWorkbenchView,
} from '../../transport/contracts.js'
import { callHive, subscribeHiveConversation } from '../api.js'
import { AssistantPanel } from '../assistants/AssistantPanel.js'
import css from '../Hive.module.css'
import { CrownIcon } from '../icons/CrownIcon.js'
import { memberStatusLabel, taskStatusLabel } from '../labels.js'
import {
  loadVisibleMemberSlots,
  reconcileVisibleMemberSlots,
  saveVisibleMemberSlots,
  toggleVisibleMemberSlot,
} from '../member-visibility.js'
import { AnimatedModal, Empty, Field, HiveSelect } from '../shared.js'
import { closeHive, openTeam } from '../store.js'
import { isTeamExecuting } from '../team-status.js'
import type { WorkspaceChoice } from '../types.js'
import { ConversationColumn } from '../workbench/ConversationColumn.js'
import { WorkbenchInspector } from '../workbench/Inspector.js'
import { mergeConversationDelta } from '../conversation-nodes.js'
import { TeamTemplates } from './TeamTemplates.js'
import { WorkspacePanel } from '../workspace/WorkspacePanel.js'
import { t } from '../i18n/index.js'

export function TeamPanel({
  catalog,
  assistants,
  teams,
  createRequest,
  selectedTeamId,
  pickWorkspace,
  openSession,
  onChanged,
}: {
  catalog: CatalogView | undefined
  assistants: AssistantView[]
  teams: TeamView[]
  createRequest: number
  selectedTeamId: string | undefined
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  openSession: (sessionId: string) => void
  onChanged: () => Promise<void>
}): JSX.Element {
  const [creating, setCreating] = useState(false)
  const [createMode, setCreateMode] = useState<'templates' | 'custom'>('templates')
  const [importOpen, setImportOpen] = useState(false)
  const [managingAssistants, setManagingAssistants] = useState(false)
  const [teamQuery, setTeamQuery] = useState('')
  const selectedTeam = teams.find(team => team.id === selectedTeamId)
  const visibleTeams = selectedTeamId === undefined
    ? teams
    : teams.filter(team => team.id === selectedTeamId)

  useEffect(() => {
    if (createRequest > 0) {
      setManagingAssistants(false)
      setCreating(true)
    }
  }, [createRequest])

  useEffect(() => {
    if (selectedTeamId !== undefined) setManagingAssistants(false)
  }, [selectedTeamId])

  return (
    <section className={css.section}>
      {selectedTeam === undefined && <div className={css.sectionHeader}>
        <div>
          <h2 className={css.sectionHeading}>{t('团队')}<span className={css.count}>{teams.length}</span></h2>
          <p className={css.sectionDescription}>{t('Open a team to work, or create one. Assistants share a workspace.')}</p>
        </div>
        <div className={css.sectionHeaderActions}>
          <Button variant="outline" onClick={() => { setManagingAssistants(true) }}>{t('管理助手')}</Button>
          <Button variant="outline" onClick={() => { setImportOpen(true) }}>{t('Import team')}</Button>
          <Button variant="primary" disabled={assistants.length === 0} onClick={() => { setCreating(true) }}>{t('组建团队')}</Button>
        </div>
      </div>}
      {selectedTeam === undefined
        ? (
            <TeamHome
              teams={visibleTeams}
              query={teamQuery}
              onQuery={setTeamQuery}
              onOpen={openTeam}
            />
          )
        : <TeamWorkbench
          team={selectedTeam}
          catalog={catalog}
          openSession={openSession}
          assistants={assistants}
          permissionPresets={catalog?.permissionPresets ?? []}
          pickWorkspace={pickWorkspace}
          onChanged={onChanged}
        />}
      <AnimatedModal
        open={managingAssistants}
        onClose={() => { setManagingAssistants(false) }}
        title={t('管理助手')}
        closeLabel={t('关闭')}
        description={t('创建和维护可在不同团队间复用的助手模板。')}
        className={css.assistantManagementDialog ?? ''}
        contentClassName={css.assistantManagementDialogContent ?? ''}
      >
        <div className={css.assistantManagementBody}>
          <AssistantPanel
            catalog={catalog}
            assistants={assistants}
            onChanged={onChanged}
          />
        </div>
      </AnimatedModal>
      <AnimatedModal
        open={importOpen}
        onClose={() => { setImportOpen(false) }}
        title={t('Import team')}
        closeLabel={t('关闭')}
        description={t('Load a team exported from Hive. Assistants are recreated from the file.')}
        className={css.teamCreateDialog ?? ''}
        contentClassName={css.teamCreateContent ?? ''}
      >
        <ImportTeamForm
          catalog={catalog}
          pickWorkspace={pickWorkspace}
          onCancel={() => { setImportOpen(false) }}
          onImported={async teamId => {
            setImportOpen(false)
            openTeam(teamId)
            await onChanged()
          }}
        />
      </AnimatedModal>
      <AnimatedModal
        open={creating}
        onClose={() => { setCreating(false) }}
        title={t('新建团队')}
        closeLabel={t('关闭')}
        description={t('让多个 AI 助手组队协作。一个团队必须有且只有一个 Leader。')}
        className={css.teamCreateDialog ?? ''}
        contentClassName={css.teamCreateContent ?? ''}
      >
        <div className={css.createModeTabs} role="tablist" aria-label={t('How to start')}>
          <button
            type="button"
            role="tab"
            aria-selected={createMode === 'templates'}
            className={`${css.createModeTab} ${createMode === 'templates' ? css.createModeTabActive : ''}`}
            onClick={() => { setCreateMode('templates') }}
          >
            {t('Templates')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={createMode === 'custom'}
            className={`${css.createModeTab} ${createMode === 'custom' ? css.createModeTabActive : ''}`}
            onClick={() => { setCreateMode('custom') }}
          >
            {t('Build manually')}
          </button>
        </div>
        {createMode === 'templates'
          ? (
              <TeamTemplates
                catalog={catalog}
                pickWorkspace={pickWorkspace}
                onCreated={async teamId => {
                  setCreating(false)
                  openTeam(teamId)
                  await onChanged()
                }}
              />
            )
          : (
              <TeamForm
                catalog={catalog}
                assistants={assistants}
                pickWorkspace={pickWorkspace}
                onCancel={() => { setCreating(false) }}
                onCreated={async teamId => {
                  setCreating(false)
                  openTeam(teamId)
                  await onChanged()
                }}
              />
            )}
      </AnimatedModal>
    </section>
  )
}

function TeamWorkbench({
  team,
  catalog,
  openSession,
  assistants,
  permissionPresets,
  pickWorkspace,
  onChanged,
}: {
  team: TeamView
  catalog: CatalogView | undefined
  openSession: (sessionId: string) => void
  assistants: AssistantView[]
  permissionPresets: CatalogView['permissionPresets']
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onChanged: () => Promise<void>
}): JSX.Element {
  const members = Object.values(team.members)
  const memberIds = members.map(member => member.id)
  const [snapshot, setSnapshot] = useState<TeamWorkbenchView>()
  const [visibleSlots, setVisibleSlots] = useState(() => loadVisibleMemberSlots(team.id, memberIds))
  const [error, setError] = useState<string>()
  const [memberActionError, setMemberActionError] = useState<string>()
  const [memberActionBusy, setMemberActionBusy] = useState(false)
  const [memberToRemove, setMemberToRemove] = useState<TeamView['members'][string]>()
  const [managementOpen, setManagementOpen] = useState(false)
  const [addMemberOpen, setAddMemberOpen] = useState(false)
  const [expandedSlotId, setExpandedSlotId] = useState<string>()
  const [workspaceVisible, setWorkspaceVisible] = useState(false)
  const [workspaceRefreshSignal, setWorkspaceRefreshSignal] = useState(0)
  const refreshTimer = useRef<ReturnType<typeof setTimeout>>()
  const loadGeneration = useRef(0)
  const previousMemberIds = useRef(memberIds)

  const load = useCallback(async () => {
    const generation = ++loadGeneration.current
    try {
      const next = await callHive('team.workbench.get', { id: team.id })
      if (generation !== loadGeneration.current) return
      setSnapshot(next)
      setError(undefined)
    } catch (cause) {
      if (generation !== loadGeneration.current) return
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [team.id])

  useEffect(() => { void load() }, [load, team.revision])
  useEffect(() => subscribeHiveConversation(team.id, conversation => {
    if (conversation !== undefined) {
      loadGeneration.current += 1
      setWorkspaceRefreshSignal(current => current + 1)
      setSnapshot(current => {
        if (current === undefined) return current
        const existing = current.conversations.find(item => item.slotId === conversation.slotId)
        const merged = conversation.incremental === true && existing !== undefined
          ? mergeConversationDelta(existing, conversation)
          : conversation
        const conversations = current.conversations.filter(item => item.slotId !== conversation.slotId)
        return { ...current, conversations: [...conversations, merged] }
      })
      setError(undefined)
      return
    }
    if (refreshTimer.current !== undefined) return
    refreshTimer.current = setTimeout(() => {
      refreshTimer.current = undefined
      void load()
    }, 50)
  }, () => { setError(t('实时连接已断开，正在等待重连')) }, () => {
    setError(undefined)
    void load()
  }), [load, team.id])
  useEffect(() => () => {
    if (refreshTimer.current !== undefined) clearTimeout(refreshTimer.current)
  }, [])
  useEffect(() => {
    setVisibleSlots(current => reconcileVisibleMemberSlots(current, previousMemberIds.current, memberIds))
    previousMemberIds.current = memberIds
  }, [team.members])
  useEffect(() => {
    if (expandedSlotId !== undefined && team.members[expandedSlotId] === undefined) setExpandedSlotId(undefined)
  }, [expandedSlotId, team.members])
  useEffect(() => {
    if (expandedSlotId === undefined) return
    const closeOnEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setExpandedSlotId(undefined)
    }
    window.addEventListener('keydown', closeOnEscape)
    return () => { window.removeEventListener('keydown', closeOnEscape) }
  }, [expandedSlotId])

  function toggleMember(slotId: string): void {
    setVisibleSlots(current => {
      const next = toggleVisibleMemberSlot(current, slotId)
      saveVisibleMemberSlots(team.id, next)
      return next
    })
  }

  async function removeMember(): Promise<void> {
    if (memberToRemove === undefined) return
    setMemberActionBusy(true)
    try {
      await callHive('team.removeMember', {
        teamId: team.id,
        slotId: memberToRemove.id,
      }, team.revision)
      setMemberToRemove(undefined)
      setMemberActionError(undefined)
      await onChanged()
      await load()
    } catch (cause) {
      setMemberActionError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setMemberActionBusy(false)
    }
  }

  const conversations = new Map(snapshot?.conversations.map(item => [item.slotId, item]) ?? [])
  const visibleMembers = visibleSlots.map(slotId => team.members[slotId]).filter((value): value is TeamView['members'][string] => value !== undefined)

  return (
    <div className={css.workbench}>
      <div className={css.workbenchMainPane}>
        <div
          className={css.memberTabsBar}
          title={t('Click a name to jump to that chat. × hides the column — it does not remove the member.')}
        >
        <div className={css.memberTabsScroll} aria-label={t('Open conversations')}>
        {visibleMembers.map(member => {
          const conversation = conversations.get(member.id)
          return (
            <span key={member.id} className={css.memberTabWrap}>
              <button
                type="button"
                className={`${css.memberTab} ${css.memberTabWithActions} ${css.memberTabActive}`}
                onClick={() => {
                  document.getElementById(`hive-member-${member.id}`)?.scrollIntoView({
                    inline: 'nearest',
                    block: 'nearest',
                    behavior: 'smooth',
                  })
                }}
                title={t('Jump to {name}’s conversation', { name: member.displayName })}
              >
                <span className={css.memberAvatar}>{member.displayName.slice(0, 1).toUpperCase()}</span>
                <span className={css.memberTabName}>{member.displayName}</span>
                {member.role === 'leader' && <CrownIcon size={15} className={css.leaderCrown} title="Leader" />}
                <span className={`${css.statusDot} ${
                  conversation?.status === 'running'
                    ? css.statusRunning
                    : conversation?.status === 'waiting_approval' || (conversation?.pendingInteractions.length ?? 0) > 0
                      ? css.statusWaiting
                      : css.statusIdle
                }`} />
              </button>
              <span className={css.memberTabActions}>
                <button
                  type="button"
                  className={css.memberTabRemoveAction}
                  title={t('Hide {name}’s column', { name: member.displayName })}
                  aria-label={t('Hide {name}’s column', { name: member.displayName })}
                  onClick={() => { toggleMember(member.id) }}
                >
                  <IconCloseOutlineRegular size={12} />
                </button>
              </span>
            </span>
          )
        })}
        </div>
        {members.some(member => !visibleSlots.includes(member.id)) && (
          <div className={css.memberTabOverflow}>
            <HiveSelect
              size="sm"
              aria-label={t('Show a hidden member')}
              placeholder={t('Show member')}
              value=""
              onChange={slotId => { if (slotId.length > 0) toggleMember(slotId) }}
              options={members
                .filter(member => !visibleSlots.includes(member.id))
                .map(member => ({ value: member.id, label: member.displayName }))}
            />
          </div>
        )}
        <span className={css.manageButtonWrap}>
          <Button
            variant="outline"
            size="sm"
            className={css.manageButton}
            onClick={() => {
              const leader = team.members[team.leaderSlotId]
              if (leader === undefined) return
              openSession(leader.sessionId)
              closeHive()
            }}
          >
            {t('Open leader chat')}
          </Button>
          {!workspaceVisible && (
            <Button
              variant="ghost"
              size="sm"
              className={css.manageButton}
              onClick={() => { setWorkspaceVisible(true) }}
            >
              <IconChevronLeftOutlineRegular size={14} />
              Workspace
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className={css.manageButton}
            onClick={() => {
              setAddMemberOpen(true)
            }}
          >
            <IconPlusOutlineRegular size={14} />{t('添加助手')}</Button>
          <Button variant="ghost" size="sm" className={css.manageButton} onClick={() => { setManagementOpen(value => !value) }}>
            {managementOpen ? t('收起管理') : t('团队管理')}
          </Button>
        </span>
        </div>
        {snapshot !== undefined
          && snapshot.conversations.every(conversation => conversation.nodes.length === 0)
          && team.members[team.leaderSlotId] !== undefined && (
            <div className={css.workbenchHint}>
              {t('Type the task into the {name} column to start — the leader assigns the work.', {
                name: team.members[team.leaderSlotId]!.displayName,
              })}
            </div>
          )}
        {error && <div role="alert" className={css.workbenchError}>{error}</div>}
        {memberActionError && memberToRemove === undefined && (
          <div role="alert" className={css.workbenchError}>{memberActionError}</div>
        )}
        {expandedSlotId !== undefined && (
          <button
            type="button"
            className={css.conversationFocusBackdrop}
            aria-label={t('关闭放大对话')}
            onClick={() => { setExpandedSlotId(undefined) }}
          />
        )}
        <div className={css.workbenchBody}>
          <div className={css.conversationGrid} style={{ '--member-columns': visibleMembers.length } as React.CSSProperties}>
            {visibleMembers.map(member => (
              <ConversationColumn
                key={member.id}
                team={team}
                member={member}
                conversation={conversations.get(member.id)}
                permissionPresets={permissionPresets}
                onSent={load}
                onTeamChanged={onChanged}
                expanded={expandedSlotId === member.id}
                onExpandedChange={expanded => { setExpandedSlotId(expanded ? member.id : undefined) }}
                onOpenNative={() => {
                  openSession(member.sessionId)
                  closeHive()
                }}
              />
            ))}
          </div>
        </div>
        <WorkbenchInspector team={team} snapshot={snapshot} onReload={load} />
      </div>
      {workspaceVisible && (
        <WorkspacePanel
          team={team}
          refreshSignal={workspaceRefreshSignal}
          onCollapse={() => { setWorkspaceVisible(false) }}
        />
      )}
      <AnimatedModal
        open={managementOpen}
        onClose={() => { setManagementOpen(false) }}
        title={t('团队管理')}
        description={t('管理成员、Leader、上下文和团队生命周期。')}
        closeLabel={t('关闭')}
        className={css.managementDialog ?? ''}
        contentClassName={css.managementDialogContent ?? ''}
      >
        <div className={css.managementDialogBody}>
          <TeamCard
            team={team}
            catalog={catalog}
            assistants={assistants}
            pickWorkspace={pickWorkspace}
            onChanged={async () => { await onChanged(); await load() }}
            onCloned={async teamId => {
              setManagementOpen(false)
              openTeam(teamId)
              await onChanged()
            }}
            compact
          />
        </div>
      </AnimatedModal>
      <AddTeamMemberDialog
        open={addMemberOpen}
        team={team}
        catalog={catalog}
        assistants={assistants}
        onClose={() => { setAddMemberOpen(false) }}
        onChanged={async () => { await onChanged(); await load() }}
      />
      <AnimatedModal
        open={memberToRemove !== undefined}
        onClose={() => {
          if (memberActionBusy) return
          setMemberToRemove(undefined)
          setMemberActionError(undefined)
        }}
        title={t('移出团队成员')}
        closeLabel={t('关闭')}
        description={t('该成员将停止参与当前团队。')}
        className={css.memberRemoveDialog ?? ''}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={memberActionBusy}
              onClick={() => {
                setMemberToRemove(undefined)
                setMemberActionError(undefined)
              }}
            >{t('取消')}</Button>
            <button
              type="button"
              className={`${css.dangerButton} ${css.confirmDangerButton}`}
              disabled={memberActionBusy}
              onClick={() => { void removeMember() }}
            >
              {memberActionBusy ? t('移出中…') : t('确认移出')}
            </button>
          </>
        )}
      >
        <div className={css.memberRemoveConfirm}>
          <div className={css.memberRemoveIcon} aria-hidden="true">−</div>
          <div>
            <strong>{t('Remove "{name}"?', { name: memberToRemove?.displayName ?? '' })}</strong>
            <p>{t('该成员将停止参与团队；若仍有未完成任务，系统会阻止移出。助手模板和 Session 历史都会保留。')}</p>
          </div>
          {memberActionError && <div role="alert" className={css.inlineError}>{memberActionError}</div>}
        </div>
      </AnimatedModal>
    </div>
  )
}


function TeamHome({
  teams,
  query,
  onQuery,
  onOpen,
}: {
  teams: TeamView[]
  query: string
  onQuery: (value: string) => void
  onOpen: (teamId: string) => void
}): JSX.Element {
  const normalized = query.trim().toLocaleLowerCase()
  const filtered = normalized.length === 0
    ? teams
    : teams.filter(team => {
      const haystack = [
        team.name,
        team.workspacePath,
        ...Object.values(team.members).map(member => member.displayName),
      ].join(' ').toLocaleLowerCase()
      return haystack.includes(normalized)
    })
  const ordered = [...filtered].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))

  if (teams.length === 0) {
    return <Empty text={t('还没有团队')} hint={t('先通过右上角“管理助手”创建助手，再选择 Leader 和团队成员。')} />
  }

  return (
    <div className={css.teamHome}>
      <div className={css.teamHomeLead}>
        <p className={css.sectionDescription}>
          {t('Open a team to start. Search when the list grows — recent teams stay on top, and the left rail is the shortcut.')}
        </p>
      </div>
      <input
        type="search"
        value={query}
        onChange={event => { onQuery(event.target.value) }}
        placeholder={t('Search teams')}
        aria-label={t('Search teams')}
        className={css.teamHomeSearch}
      />
      {ordered.length === 0
        ? <Empty text={t('No teams match that search')} />
        : (
            <div className={css.teamHomeList}>
              {ordered.map((team, index) => {
                const members = Object.values(team.members)
                const executing = isTeamExecuting(team)
                return (
                  <button
                    key={team.id}
                    type="button"
                    className={css.teamHomeRow}
                    onClick={() => { onOpen(team.id) }}
                  >
                    <span className={css.teamHomeRowCopy}>
                      <strong>{team.name}</strong>
                      <span>
                        {t('{count} members', { count: members.length })}
                        {' · '}
                        {team.workspacePath || t('No workspace')}
                      </span>
                    </span>
                    <span className={css.teamHomeRowMeta}>
                      {index === 0 && query.trim().length === 0 && (
                        <span className={css.teamHomeContinue}>{t('Continue')}</span>
                      )}
                      {executing && <span className={`${css.badge} ${css.badgeSuccess ?? ''}`}>{t('任务执行中')}</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          )}
    </div>
  )
}

function AddTeamMemberDialog({
  open,
  team,
  catalog,
  assistants,
  onClose,
  onChanged,
}: {
  open: boolean
  team: TeamView
  catalog: CatalogView | undefined
  assistants: AssistantView[]
  onClose: () => void
  onChanged: () => Promise<void>
}): JSX.Element {
  const [selected, setSelected] = useState<string[]>([])
  const [adding, setAdding] = useState(false)
  const [configuringAssistants, setConfiguringAssistants] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (open) return
    setSelected([])
    setError(undefined)
  }, [open])

  function toggle(assistantId: string): void {
    setSelected(current => current.includes(assistantId)
      ? current.filter(value => value !== assistantId)
      : [...current, assistantId])
  }

  async function addSelected(): Promise<void> {
    if (selected.length === 0 || adding) return
    setAdding(true)
    try {
      await callHive('team.addMembers', {
        teamId: team.id,
        assistants: selected.map(assistantId => ({ assistantId })),
      }, team.revision)
      setError(undefined)
      onClose()
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setAdding(false)
    }
  }

  function close(): void {
    if (adding) return
    setConfiguringAssistants(false)
    setError(undefined)
    onClose()
  }

  return (
    <>
      <AnimatedModal
        open={open}
        onClose={close}
        title={t('添加助手')}
        description={t('Pick an assistant for team "{team}". The same assistant can join several times.', { team: team.name })}
        closeLabel={t('关闭')}
        className={css.addMemberDialog ?? ''}
        contentClassName={css.addMemberDialogContent ?? ''}
      >
        <div className={css.addMemberDialogHeader}>
          <strong>{t('助手列表')}</strong>
          <div className={css.addMemberDialogHeaderActions}>
            <span>{t('{count} assistants', { count: assistants.length })}</span>
            <Button
              variant="outline"
              size="sm"
              disabled={adding}
              onClick={() => { setConfiguringAssistants(true) }}
            >{t('助手配置')}</Button>
            <Button
              variant="primary"
              size="sm"
              disabled={adding || selected.length === 0}
              onClick={() => { void addSelected() }}
            >{adding ? t('添加中…') : t('Add {count}', { count: selected.length })}</Button>
          </div>
        </div>
        <div className={css.addMemberMenuList}>
          {assistants.map(assistant => (
            <button
              key={assistant.id}
              type="button"
              aria-pressed={selected.includes(assistant.id)}
              className={`${css.addMemberOption} ${selected.includes(assistant.id) ? css.addMemberOptionSelected : ''}`}
              disabled={adding}
              onClick={() => { toggle(assistant.id) }}
            >
              <span className={css.addMemberCheck}>{selected.includes(assistant.id) ? '✓' : ''}</span>
              <span className={css.addMemberAvatar}>{assistant.name.slice(0, 1).toUpperCase()}</span>
              <span className={css.addMemberCopy}>
                <strong>{assistant.name}</strong>
                <span>{assistant.provider} / {assistant.model}</span>
              </span>
              <span className={css.addMemberOptionAction}>
                {selected.includes(assistant.id) ? t('Selected') : <IconPlusOutlineRegular size={14} />}
              </span>
            </button>
          ))}
          {assistants.length === 0 && <span className={css.addMemberEmpty}>{t('还没有可添加的助手模板')}</span>}
        </div>
        {error && <div role="alert" className={css.inlineError}>{error}</div>}
      </AnimatedModal>
      <AnimatedModal
        open={configuringAssistants}
        onClose={() => { setConfiguringAssistants(false) }}
        title={t('助手配置')}
        closeLabel={t('关闭')}
        description={t('创建和维护可在不同团队间复用的助手模板。')}
        className={css.assistantManagementDialog ?? ''}
        contentClassName={css.assistantManagementDialogContent ?? ''}
      >
        <div className={css.assistantManagementBody}>
          <AssistantPanel
            catalog={catalog}
            assistants={assistants}
            onChanged={onChanged}
          />
        </div>
      </AnimatedModal>
    </>
  )
}

function CloneTeamDialog({
  open,
  team,
  catalog,
  pickWorkspace,
  onClose,
  onCreated,
}: {
  open: boolean
  team: TeamView
  catalog: CatalogView | undefined
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onClose: () => void
  onCreated: (teamId: string) => Promise<void>
}): JSX.Element {
  const catalogWorkspaces = catalog?.workspaces.filter(workspace => workspace.status === 'ok') ?? []
  const [name, setName] = useState(t('{name} copy', { name: team.name }))
  const [workspaceId, setWorkspaceId] = useState(team.workspaceId)
  const [pickedWorkspace, setPickedWorkspace] = useState<WorkspaceChoice>()
  const [saving, setSaving] = useState(false)
  const [pickingWorkspace, setPickingWorkspace] = useState(false)
  const [error, setError] = useState<string>()
  const members = Object.values(team.members)
  const workspaces = useMemo(() => {
    const items = [...catalogWorkspaces]
    const fallback: WorkspaceChoice = pickedWorkspace ?? {
      id: team.workspaceId,
      path: team.workspacePath,
      title: workspaceName(team.workspacePath),
    }
    if (!items.some(workspace => workspace.id === fallback.id)) {
      items.push({ ...fallback, status: 'ok' as const })
    }
    return items
  }, [catalogWorkspaces, pickedWorkspace, team.workspaceId, team.workspacePath])

  useEffect(() => {
    if (!open) return
    setName(t('{name} copy', { name: team.name }))
    setWorkspaceId(team.workspaceId)
    setPickedWorkspace(undefined)
    setSaving(false)
    setPickingWorkspace(false)
    setError(undefined)
  }, [open, team.id, team.name, team.workspaceId])

  async function chooseWorkspace(): Promise<void> {
    setPickingWorkspace(true)
    try {
      const workspace = await pickWorkspace()
      if (workspace === null) return
      setPickedWorkspace(workspace)
      setWorkspaceId(workspace.id)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPickingWorkspace(false)
    }
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!name.trim() || !workspaceId) return
    setSaving(true)
    try {
      const draft = await callHive('team.clone', {
        teamId: team.id,
        name,
        workspaceId,
      })
      await callHive('team.start', { id: draft.id }, draft.revision)
      setError(undefined)
      onClose()
      await onCreated(draft.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  function close(): void {
    if (saving || pickingWorkspace) return
    onClose()
  }

  return (
    <AnimatedModal
      open={open}
      onClose={close}
      title={t('复制团队')}
      closeLabel={t('关闭')}
      description={t('复用当前团队配置，并为每位成员创建全新 Session。')}
      className={css.cloneTeamDialog ?? ''}
      contentClassName={css.cloneTeamDialogContent ?? ''}
    >
      <form className={css.cloneTeamForm} onSubmit={(event) => { void submit(event) }}>
        <div className={css.cloneTeamFields}>
          <Field label={t('团队名称')}>
            <input
              required
              value={name}
              onChange={event => { setName(event.target.value) }}
              placeholder={t('输入团队名称')}
              className={css.input}
              autoFocus
            />
          </Field>
          <Field label="Workspace">
            <div className={css.workspacePickerRow}>
              <HiveSelect
                value={workspaceId}
                onChange={setWorkspaceId}
                placeholder={workspaces.length === 0 ? t('暂无 Workspace') : t('请选择 Workspace')}
                options={workspaces.map(item => ({
                  value: item.id,
                  label: `${item.title} — ${item.path}`,
                }))}
              />
              <Button
                variant="outline"
                type="button"
                disabled={pickingWorkspace || saving}
                onClick={() => { void chooseWorkspace() }}
                className={css.workspacePickButton}
              >
                <IconFolderOpenOutlineRegular size={16} />
                {pickingWorkspace ? t('选择中…') : t('选择文件夹')}
              </Button>
            </div>
          </Field>
        </div>
        <section className={css.cloneTeamMembers} aria-label={t('复制的团队成员')}>
          <div className={css.cloneTeamSectionHeader}>
            <strong>{t('团队成员')}</strong>
            <span>{t('{count} members', { count: members.length })}</span>
          </div>
          <div className={css.cloneTeamMemberGrid}>
            {members.map(member => (
              <div key={member.id} className={`${css.cloneTeamMember} ${member.role === 'leader' ? css.cloneTeamLeader : ''}`}>
                <span className={css.cloneTeamAvatar}>{member.displayName.slice(0, 1).toUpperCase()}</span>
                <span className={css.cloneTeamMemberCopy}>
                  <strong title={member.displayName}>{member.displayName}</strong>
                  <span>{member.assistantSnapshot.provider} / {member.assistantSnapshot.model}</span>
                </span>
                <span className={css.cloneTeamRole}>{member.role === 'leader' ? 'Leader' : t('成员')}</span>
              </div>
            ))}
          </div>
        </section>
        <p className={css.cloneTeamNotice}>{t('不会复制任务、对话上下文、消息历史或运行状态。')}</p>
        {error && <div role="alert" className={css.inlineError}>{error}</div>}
        <div className={css.cloneTeamActions}>
          <Button variant="outline" type="button" disabled={saving || pickingWorkspace} onClick={close}>{t('取消')}</Button>
          <Button variant="primary" type="submit" disabled={saving || pickingWorkspace || !name.trim() || !workspaceId}>
            {saving ? t('复制并启动中…') : t('复制并启动')}
          </Button>
        </div>
      </form>
    </AnimatedModal>
  )
}

function TeamCard({
  team,
  catalog,
  assistants,
  pickWorkspace,
  onChanged,
  onCloned,
  compact = false,
}: {
  team: TeamView
  catalog: CatalogView | undefined
  assistants: AssistantView[]
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onChanged: () => Promise<void>
  onCloned: (teamId: string) => Promise<void>
  compact?: boolean
}): JSX.Element {
  const [busy, setBusy] = useState(false)
  const [addingMember, setAddingMember] = useState(false)
  const [cloneOpen, setCloneOpen] = useState(false)
  const [dissolveOpen, setDissolveOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [memberToRemove, setMemberToRemove] = useState<{ slotId: string; displayName: string }>()
  const [error, setError] = useState<string>()
  const members = Object.values(team.members)
  const tasks = Object.values(team.tasks)
  const executing = isTeamExecuting(team)

  async function dissolve(): Promise<void> {
    setBusy(true)
    try {
      await callHive('team.dissolve', { teamId: team.id, confirmation: team.name })
      setDissolveOpen(false)
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function resetTeam(): Promise<void> {
    setBusy(true)
    try {
      await callHive('team.reset', { teamId: team.id, confirmation: team.name }, team.revision)
      setResetOpen(false)
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function removeMember(): Promise<void> {
    if (memberToRemove === undefined) return
    setBusy(true)
    try {
      await callHive('team.removeMember', {
        teamId: team.id,
        slotId: memberToRemove.slotId,
      }, team.revision)
      setMemberToRemove(undefined)
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function exportTeam(): Promise<void> {
    setBusy(true)
    try {
      const data = await callHive('team.export', { teamId: team.id })
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${team.name.replace(/[^\w.-]+/g, '-')}.hive.json`
      anchor.click()
      URL.revokeObjectURL(url)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function startTeam(): Promise<void> {
    setBusy(true)
    try {
      await callHive('team.start', { id: team.id }, team.revision)
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function forceDetach(): Promise<void> {
    setBusy(true)
    try {
      await callHive('team.forceDetach', { teamId: team.id })
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function forceDelete(): Promise<void> {
    setBusy(true)
    try {
      await callHive('team.forceDelete', { teamId: team.id, confirmation: team.name })
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function changeLeader(successorSlotId: string): Promise<void> {
    if (successorSlotId === team.leaderSlotId) return
    setBusy(true)
    try {
      await callHive('team.changeLeader', {
        teamId: team.id,
        successorSlotId,
      }, team.revision)
      setError(undefined)
      await onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <article className={`${css.card} ${compact ? css.managementCard : ''}`}>
      <header className={css.teamCardHeader}>
        <div className={css.teamCardIdentity}>
          <strong className={css.teamCardName}>{team.name}</strong>
          <span className={css.teamCardWorkspace}>{team.workspacePath}</span>
        </div>
        {executing && <span className={`${css.badge} ${css.badgeSuccess ?? ''}`}>{t('任务执行中')}</span>}
      </header>

      <section className={css.teamMemberSection} aria-label={t('团队成员')}>
        <div className={css.teamSectionHeader}>
          <strong>{t('团队成员')}</strong>
          <span className={css.teamSectionActions}>
            <span>{t('{count} members', { count: members.length })}</span>
            <button
              type="button"
              className={css.addMemberButton}
              disabled={busy}
              onClick={() => { setAddingMember(true) }}
            >
              <IconPlusOutlineRegular size={14} />{t('添加助手')}</button>
          </span>
        </div>
        <div className={css.memberGrid}>
          {members.map(member => (
            <div key={member.id} className={`${css.memberTile} ${member.role === 'leader' ? css.memberTileLeader : ''}`}>
              <span className={css.memberTileAvatar}>{member.displayName.slice(0, 1).toUpperCase()}</span>
              <span className={css.memberTileCopy}>
                <span className={css.memberTileName} title={member.displayName}>{member.displayName}</span>
                <span className={css.memberRuntime}>
                  <span className={`${css.statusDot} ${
                    member.lastRuntimeState === 'running'
                      ? css.statusRunning
                      : member.lastRuntimeState === 'waiting_approval' ? css.statusWaiting : css.statusIdle
                  }`} />
                  {memberStatusLabel(member.lastRuntimeState)}
                </span>
              </span>
              <span className={css.memberTileActions}>
                {member.role === 'leader'
                  ? <span className={`${css.memberRole} ${css.memberRoleLeader}`}>Leader</span>
                  : <button
                    type="button"
                    className={`${css.memberRole} ${css.memberRoleAction}`}
                    disabled={busy}
                    onClick={() => { void changeLeader(member.id) }}
                  >{t('设为 Leader')}</button>}
                {member.id !== team.leaderSlotId && (
                  <button
                    type="button"
                    className={css.memberRemoveButton}
                    disabled={busy}
                    onClick={() => {
                      setError(undefined)
                      setMemberToRemove({ slotId: member.id, displayName: member.displayName })
                    }}
                  >{t('移出')}</button>
                )}
              </span>
            </div>
          ))}
        </div>
      </section>
      <div className={`${css.contextResetPanel} ${css.cloneTeamPanel ?? ''}`}>
        <div className={css.contextResetCopy}>
          <strong>{t('复制团队')}</strong>
          <span>{t('复用当前成员和配置，为所有成员创建全新 Session。')}</span>
        </div>
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => {
            setError(undefined)
            setCloneOpen(true)
          }}
        >{t('复制团队')}</Button>
      </div>
      <div className={css.contextResetPanel}>
        <div className={css.contextResetCopy}>
          <strong>{t('Export team')}</strong>
          <span>{t('Download the members and their settings as a JSON file. Sessions and tasks are not included.')}</span>
        </div>
        <Button variant="outline" disabled={busy} onClick={() => { void exportTeam() }}>
          {t('Export')}
        </Button>
      </div>
      {needsRecovery(team.state) && (
        <div className={`${css.contextResetPanel} ${css.recoveryPanel ?? ''}`}>
          <div className={css.contextResetCopy}>
            <strong>{t('This team is stuck')}</strong>
            <span>{t('Its sessions are held by another process. Detach them to continue with fresh sessions, or delete the team.')}</span>
          </div>
          <div className={css.recoveryActions}>
            {team.state === 'error' && (
              <button type="button" className={css.manageButton} disabled={busy} onClick={() => { void startTeam() }}>
                {t('Start team')}
              </button>
            )}
            <button type="button" className={css.dangerButton} disabled={busy} onClick={() => { void forceDetach() }}>
              {t('Detach sessions')}
            </button>
            <button type="button" className={css.dangerButton} disabled={busy} onClick={() => { void forceDelete() }}>
              {t('Delete team')}
            </button>
          </div>
        </div>
      )}
      {tasks.length > 0 && (
        <div className={css.taskList}>
          <strong className={css.taskTitle}>{t('任务板')}</strong>
          {tasks.map(task => (
            <div key={task.id} className={css.memberRow}>
              <span>{task.title}</span>
              <span className={css.muted}>{taskStatusLabel(task.status)}{task.ownerSlotId ? ` · ${team.members[task.ownerSlotId]?.displayName ?? t('已移除成员')}` : ''}</span>
            </div>
          ))}
        </div>
      )}
      {team.state !== 'deleting' && team.state !== 'delete_blocked' && (
        <div className={css.contextResetPanel}>
          <div className={css.contextResetCopy}>
            <strong>{t('清空任务与上下文')}</strong>
            <span>{t('停止所有成员并清空任务板，为每位成员换用全新 Session。Workspace 文件和团队配置不变。')}</span>
          </div>
          <button
            type="button"
            className={css.dangerButton}
            disabled={busy}
            onClick={() => {
              setError(undefined)
              setResetOpen(true)
            }}
          >
            {busy ? t('处理中…') : t('清空')}
          </button>
        </div>
      )}
      <div className={`${css.contextResetPanel} ${css.dissolvePanel}`}>
        <div className={css.contextResetCopy}>
          <strong>{t('解散团队')}</strong>
          <span>{t('永久删除团队、任务和团队消息；助手模板与 Workspace 文件保留，旧 Session 日志不再恢复。')}</span>
        </div>
        <button
          type="button"
          className={css.dangerButton}
          disabled={busy || team.state === 'deleting'}
          onClick={() => {
            setError(undefined)
            setDissolveOpen(true)
          }}
        >
          {team.state === 'deleting' ? t('解散中…') : team.state === 'delete_blocked' ? t('重试解散') : t('解散团队')}
        </button>
      </div>
        {error && !dissolveOpen && !resetOpen && memberToRemove === undefined && <div role="alert" className={css.inlineError}>{error}</div>}
      </article>
      <AddTeamMemberDialog
        open={addingMember}
        team={team}
        catalog={catalog}
        assistants={assistants}
        onClose={() => { setAddingMember(false) }}
        onChanged={onChanged}
      />
      <CloneTeamDialog
        open={cloneOpen}
        team={team}
        catalog={catalog}
        pickWorkspace={pickWorkspace}
        onClose={() => { setCloneOpen(false) }}
        onCreated={onCloned}
      />
      <AnimatedModal
        open={memberToRemove !== undefined}
        onClose={() => {
          if (busy) return
          setMemberToRemove(undefined)
          setError(undefined)
        }}
        title={t('移出团队成员')}
        closeLabel={t('关闭')}
        description={t('该成员将停止参与当前团队。')}
        className={css.memberRemoveDialog ?? ''}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setMemberToRemove(undefined)
                setError(undefined)
              }}
            >{t('取消')}</Button>
            <button
              type="button"
              className={`${css.dangerButton} ${css.confirmDangerButton}`}
              disabled={busy}
              onClick={() => { void removeMember() }}
            >
              {busy ? t('移出中…') : t('确认移出')}
            </button>
          </>
        )}
      >
        <div className={css.memberRemoveConfirm}>
          <div className={css.memberRemoveIcon} aria-hidden="true">−</div>
          <div>
            <strong>{t('Remove "{name}"?', { name: memberToRemove?.displayName ?? '' })}</strong>
            <p>{t('该成员将停止参与团队；若仍有未完成任务，系统会阻止移出。助手模板和 Session 历史都会保留。')}</p>
          </div>
          {error && <div role="alert" className={css.inlineError}>{error}</div>}
        </div>
      </AnimatedModal>
      <AnimatedModal
        open={resetOpen}
        onClose={() => {
          if (busy) return
          setResetOpen(false)
          setError(undefined)
        }}
        title={t('清空任务与上下文')}
        closeLabel={t('关闭')}
        description={t('所有成员将换用全新的对话上下文。')}
        className={css.teamResetDialog ?? ''}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setResetOpen(false)
                setError(undefined)
              }}
            >{t('取消')}</Button>
            <button
              type="button"
              className={`${css.dangerButton} ${css.confirmDangerButton}`}
              disabled={busy}
              onClick={() => { void resetTeam() }}
            >
              {busy ? t('清空中…') : t('确认清空')}
            </button>
          </>
        )}
      >
        <div className={css.teamResetConfirm}>
          <div className={css.teamResetIcon} aria-hidden="true">↻</div>
          <div>
            <strong>{t('Clear tasks and context for "{name}"?', { name: team.name })}</strong>
            <p>{t('所有成员会停止，任务板和待处理消息会被清空，并换用全新 Session。Workspace 文件、团队配置和旧 Session 日志会保留。')}</p>
          </div>
          {error && <div role="alert" className={css.inlineError}>{error}</div>}
        </div>
      </AnimatedModal>
      <AnimatedModal
        open={dissolveOpen}
        onClose={() => {
          if (busy) return
          setDissolveOpen(false)
          setError(undefined)
        }}
        title={t('解散团队')}
        closeLabel={t('关闭')}
        description={t('此操作无法撤销。')}
        className={css.teamDissolveDialog ?? ''}
        footer={(
          <>
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setDissolveOpen(false)
                setError(undefined)
              }}
            >{t('取消')}</Button>
            <button
              type="button"
              className={`${css.dangerButton} ${css.confirmDangerButton}`}
              disabled={busy}
              onClick={() => { void dissolve() }}
            >
              {busy ? t('解散中…') : t('确认解散')}
            </button>
          </>
        )}
      >
        <div className={css.teamDissolveConfirm}>
          <div className={css.teamDissolveIcon} aria-hidden="true">!</div>
          <div>
            <strong>{t('Dissolve "{name}"?', { name: team.name })}</strong>
            <p>{t('所有成员将停止，团队任务、消息和配置会被永久删除。助手模板与 Workspace 文件会保留。')}</p>
          </div>
          {error && <div role="alert" className={css.inlineError}>{error}</div>}
        </div>
      </AnimatedModal>
    </>
  )
}

interface DraftMember {
  key: string
  assistantId: string
}

function workspaceName(path: string): string {
  const normalized = path.replace(/[/\\]+$/, '')
  return normalized.split(/[/\\]/).at(-1) || 'Workspace'
}

function TeamForm({
  catalog,
  assistants,
  pickWorkspace,
  onCancel,
  onCreated,
}: {
  catalog: CatalogView | undefined
  assistants: AssistantView[]
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onCancel: () => void
  onCreated: (teamId: string) => Promise<void>
}): JSX.Element {
  const catalogWorkspaces = catalog?.workspaces.filter(workspace => workspace.status === 'ok') ?? []
  const [name, setName] = useState('')
  const [workspaceId, setWorkspaceId] = useState(catalogWorkspaces[0]?.id ?? '')
  const [pickedWorkspace, setPickedWorkspace] = useState<WorkspaceChoice>()
  const [query, setQuery] = useState('')
  const [members, setMembers] = useState<DraftMember[]>([])
  const [leaderKey, setLeaderKey] = useState<string>()
  const [picked, setPicked] = useState<string[]>([])
  const [directMemberChat, setDirectMemberChat] = useState(true)
  const [saving, setSaving] = useState(false)
  const [pickingWorkspace, setPickingWorkspace] = useState(false)
  const [error, setError] = useState<string>()
  const workspaces = useMemo(() => {
    if (pickedWorkspace === undefined || catalogWorkspaces.some(workspace => workspace.id === pickedWorkspace.id)) {
      return catalogWorkspaces
    }
    return [...catalogWorkspaces, { ...pickedWorkspace, status: 'ok' as const }]
  }, [catalogWorkspaces, pickedWorkspace])
  const byId = useMemo(() => new Map(assistants.map(assistant => [assistant.id, assistant])), [assistants])
  const filteredAssistants = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return assistants
    return assistants.filter(assistant => [assistant.name, assistant.description, assistant.provider, assistant.model]
      .some(value => value?.toLocaleLowerCase().includes(normalized)))
  }, [assistants, query])

  useEffect(() => { if (!workspaceId && workspaces[0]) setWorkspaceId(workspaces[0].id) }, [workspaceId, workspaces])

  async function chooseWorkspace(): Promise<void> {
    setPickingWorkspace(true)
    try {
      const workspace = await pickWorkspace()
      if (workspace === null) return
      setPickedWorkspace(workspace)
      setWorkspaceId(workspace.id)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPickingWorkspace(false)
    }
  }

  function addAssistant(assistant: AssistantView): void {
    const member: DraftMember = {
      key: crypto.randomUUID(),
      assistantId: assistant.id,
    }
    setMembers(current => [...current, member])
    setLeaderKey(current => current ?? member.key)
  }

  function togglePicked(assistantId: string): void {
    setPicked(current => current.includes(assistantId)
      ? current.filter(value => value !== assistantId)
      : [...current, assistantId])
  }

  function addPicked(): void {
    if (picked.length === 0) return
    const added: DraftMember[] = picked.map(assistantId => ({
      key: crypto.randomUUID(),
      assistantId,
    }))
    setMembers(current => [...current, ...added])
    setLeaderKey(current => current ?? added[0]?.key)
    setPicked([])
  }

  function removeMember(key: string): void {
    const remaining = members.filter(member => member.key !== key)
    setMembers(remaining)
    if (leaderKey === key) setLeaderKey(remaining[0]?.key)
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (leaderKey === undefined || members.length === 0) return
    setSaving(true)
    try {
      const draft = await callHive('team.createDraft', {
        name,
        workspaceId,
        directMemberChat,
        members: members.map(member => ({
          assistantId: member.assistantId,
          role: member.key === leaderKey ? 'leader' : 'member',
        })),
      })
      await callHive('team.start', { id: draft.id }, draft.revision)
      await onCreated(draft.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  const canSubmit = name.trim().length > 0
    && workspaceId.length > 0
    && leaderKey !== undefined
    && members.length > 0

  return (
    <form onSubmit={(event) => { void submit(event) }} className={css.teamBuilderForm}>
      <div className={css.teamBuilderGrid}>
        <section className={css.assistantPicker}>
          <div className={css.builderSectionHeading}>
            <strong>{t('所有助手')}<span className={css.count}>{assistants.length}</span></strong>
            <Button
              variant="primary"
              size="sm"
              disabled={picked.length === 0}
              onClick={() => { addPicked() }}
            >{t('Add {count}', { count: picked.length })}</Button>
          </div>
          <input
            type="search"
            value={query}
            onChange={event => { setQuery(event.target.value) }}
            placeholder={t('搜索助手、Provider 或模型')}
            aria-label={t('搜索助手')}
            className={css.builderSearch}
          />
          <div className={css.assistantPickList}>
            {filteredAssistants.map(assistant => (
              <div
                key={assistant.id}
                className={`${css.assistantPickRow} ${picked.includes(assistant.id) ? css.assistantPickRowSelected : ''}`}
              >
                <button
                  type="button"
                  className={css.assistantPickCheck}
                  aria-pressed={picked.includes(assistant.id)}
                  aria-label={t('Select {name}', { name: assistant.name })}
                  onClick={() => { togglePicked(assistant.id) }}
                >{picked.includes(assistant.id) ? '✓' : ''}</button>
                <div className={css.assistantPickAvatar} aria-hidden="true">
                  {assistant.name.slice(0, 1).toLocaleUpperCase()}
                </div>
                <div className={css.assistantPickCopy}>
                  <strong>{assistant.name}</strong>
                  <span>{assistant.provider} / {assistant.model}</span>
                </div>
                <button
                  type="button"
                  className={css.assistantAddButton}
                  onClick={() => { addAssistant(assistant) }}
                  aria-label={t('Add {name}', { name: assistant.name })}
                >
                  <IconPlusOutlineRegular size={16} />
                </button>
              </div>
            ))}
            {filteredAssistants.length === 0 && <Empty text={t('没有匹配的助手')} />}
          </div>
        </section>

        <section className={css.selectedMembers}>
          <div className={css.builderSectionHeading}>
            <div>
              <strong>{t('Selected members: {count}', { count: members.length })}</strong>
              <p>{t('选择团队成员并指定一个 Leader。同一助手可多次选择。')}</p>
            </div>
            <span className={css.leaderLegend}>Leader</span>
          </div>
          <div className={css.selectedMemberList}>
            {members.length === 0
              ? (
                  <div className={css.memberEmpty}>
                    <strong>{t('至少选择一个助手当团队 Leader。')}</strong>
                    <span>{t('从左侧助手列表添加成员。')}</span>
                  </div>
                )
              : members.map(member => {
                  const assistant = byId.get(member.assistantId)
                  const leader = member.key === leaderKey
                  return (
                    <div key={member.key} className={`${css.selectedMemberRow} ${leader ? css.selectedLeader : ''}`}>
                      <div className={css.assistantPickAvatar} aria-hidden="true">
                        {assistant?.name.slice(0, 1).toLocaleUpperCase() ?? '?'}
                      </div>
                      <div className={css.selectedMemberCopy}>
                        <strong>{assistant?.name ?? t('助手')}</strong>
                        <span>{assistant?.provider} / {assistant?.model}</span>
                      </div>
                      {leader
                        ? <span className={css.leaderBadge}>Leader</span>
                        : <button type="button" className={css.setLeaderButton} onClick={() => { setLeaderKey(member.key) }}>{t('设为 Leader')}</button>}
                      <button
                        type="button"
                        className={css.removeDraftMember}
                        onClick={() => { removeMember(member.key) }}
                        aria-label={t('Remove {name}', { name: assistant?.name ?? t('助手') })}
                      >
                        <IconCloseOutlineRegular size={14} />
                      </button>
                    </div>
                  )
                })}
          </div>
          <div className={css.teamFields}>
            <Field label={t('团队名称')}>
              <input required value={name} onChange={event => { setName(event.target.value) }} placeholder={t('输入团队名称')} className={css.input} />
            </Field>
            <Field label="Workspace">
              <div className={css.workspacePickerRow}>
                <HiveSelect
                  value={workspaceId}
                  onChange={setWorkspaceId}
                  placeholder={workspaces.length === 0 ? t('暂无 Workspace') : t('请选择 Workspace')}
                  options={workspaces.map(item => ({
                    value: item.id,
                    label: `${item.title} — ${item.path}`,
                  }))}
                />
                <Button
                  variant="outline"
                  type="button"
                  disabled={pickingWorkspace || saving}
                  onClick={() => { void chooseWorkspace() }}
                  className={css.workspacePickButton}
                >
                  <IconFolderOpenOutlineRegular size={16} />
                  {pickingWorkspace ? t('选择中…') : t('选择文件夹')}
                </Button>
              </div>
            </Field>
            <label className={css.checkboxRow}>
              <input type="checkbox" checked={directMemberChat} onChange={event => { setDirectMemberChat(event.target.checked) }} />{t('允许用户和普通成员直接通信')}</label>
          </div>
        </section>
      </div>
      {error && <div role="alert" className={css.inlineError}>{error}</div>}
      <div className={css.teamBuilderActions}>
        <Button variant="outline" onClick={onCancel} disabled={saving}>{t('取消')}</Button>
        <Button variant="primary" type="submit" disabled={saving || !canSubmit}>
          {saving ? t('创建并启动中…') : t('创建并启动')}
        </Button>
      </div>
    </form>
  )
}


function needsRecovery(state: string): boolean {
  return state === 'ownership_conflict'
    || state === 'deleting'
    || state === 'delete_blocked'
    || state === 'error'
}

function ImportTeamForm({
  catalog,
  pickWorkspace,
  onCancel,
  onImported,
}: {
  catalog: CatalogView | undefined
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onCancel: () => void
  onImported: (teamId: string) => Promise<void>
}): JSX.Element {
  const workspaces = catalog?.workspaces.filter(workspace => workspace.status === 'ok') ?? []
  const [data, setData] = useState<TeamExportView>()
  const [name, setName] = useState('')
  const [workspaceId, setWorkspaceId] = useState(workspaces[0]?.id ?? '')
  const [pickedWorkspace, setPickedWorkspace] = useState<WorkspaceChoice>()
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  const options = [...workspaces]
  if (pickedWorkspace !== undefined && !options.some(item => item.id === pickedWorkspace.id)) {
    options.push({ ...pickedWorkspace, status: 'ok' })
  }

  async function chooseWorkspace(): Promise<void> {
    setPicking(true)
    try {
      const choice = await pickWorkspace()
      if (choice === null) return
      setPickedWorkspace(choice)
      setWorkspaceId(choice.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPicking(false)
    }
  }

  async function readFile(file: File | undefined): Promise<void> {
    if (file === undefined) return
    try {
      const parsed = JSON.parse(await file.text()) as TeamExportView
      if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.assistants)) {
        throw new Error(t('This file is not a Hive team export'))
      }
      setData(parsed)
      setName(parsed.team?.name ?? file.name.replace(/\.hive\.json$/, ''))
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  async function submit(): Promise<void> {
    if (data === undefined || saving) return
    setSaving(true)
    try {
      const team = await callHive('team.import', { name, workspaceId, data })
      await onImported(team.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form className={css.importForm} onSubmit={event => { event.preventDefault(); void submit() }}>
      <label className={css.field}>
        <span className={css.label}>{t('Team file')}</span>
        <input
          type="file"
          accept="application/json,.json"
          onChange={event => { void readFile(event.target.files?.[0]) }}
          className={css.input}
        />
      </label>
      <label className={css.field}>
        <span className={css.label}>{t('团队名称')}</span>
        <input
          required
          value={name}
          onChange={event => { setName(event.target.value) }}
          placeholder={t('输入团队名称')}
          className={css.input}
        />
      </label>
      <label className={css.field}>
        <span className={css.label}>{t('Workspace')}</span>
        <div className={css.workspacePickerRow}>
          <HiveSelect
            value={workspaceId}
            onChange={setWorkspaceId}
            placeholder={options.length === 0 ? t('暂无 Workspace') : t('请选择 Workspace')}
            options={options.map(item => ({
              value: item.id,
              label: `${item.title} — ${item.path}`,
            }))}
          />
          <Button variant="outline" type="button" disabled={picking || saving} onClick={() => { void chooseWorkspace() }}>
            {picking ? t('选择中…') : t('选择文件夹')}
          </Button>
        </div>
      </label>
      {data !== undefined && (
        <p className={css.cloneTeamNotice}>
          {t('{count} assistants will be recreated. Their models must exist in this profile.', { count: data.assistants.length })}
        </p>
      )}
      {error && <div role="alert" className={css.inlineError}>{error}</div>}
      <div className={css.teamBuilderActions}>
        <Button variant="outline" type="button" onClick={onCancel} disabled={saving}>{t('取消')}</Button>
        <Button
          variant="primary"
          type="submit"
          disabled={saving || data === undefined || name.trim().length === 0 || workspaceId === ''}
        >
          {saving ? t('Importing…') : t('Import')}
        </Button>
      </div>
    </form>
  )
}
