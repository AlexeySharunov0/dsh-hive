import type { FormEvent } from 'react'
import { useEffect, useRef, useState } from 'react'
import {
  IconCloseOutlineRegular,
  IconPaperclipOutlineRegular,
  IconSendOutlineRegular,
  IconStopFillRegular,
  MarkdownText,
  Tooltip,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { MARKDOWN_LABELS } from '../shared.js'
import type {
  CatalogView,
  ConversationNode,
  MemberConversationView,
  TeamView,
  WorkspaceUploadView,
} from '../../transport/contracts.js'
import { callHive, uploadHiveFile } from '../api.js'
import {
  composerTriggerAt,
  matchingUserSkills,
  replaceComposerTrigger,
  scrollTopForActiveOption,
  type ComposerTrigger,
} from '../composer-triggers.js'
import css from './ConversationColumn.module.css'
import { mergeConversationNodes } from '../conversation-nodes.js'
import { insertWorkspaceFileMention, workspaceFileMention } from '../file-mentions.js'
import { CrownIcon } from '../icons/CrownIcon.js'
import { shouldSubmitComposer } from '../keyboard.js'
import { PROMPT_TEMPLATES } from '../prompt-templates.js'
import { memberStatusLabel, permissionLabel } from '../labels.js'
import {
  defaultReasoningLabel,
  reasoningEffortLabel,
  useModelCapabilities,
} from '../model-reasoning.js'
import { PendingInteractionCard } from './PendingInteractionCard.js'
import { t } from '../i18n/index.js'

interface ComposerCandidate {
  id: string
  label: string
  description: string
  replacement: string
}

export function ConversationColumn({
  team,
  member,
  conversation,
  permissionPresets,
  onSent,
  onTeamChanged,
  expanded,
  onExpandedChange,
  onOpenNative,
}: {
  team: TeamView
  member: TeamView['members'][string]
  conversation: MemberConversationView | undefined
  permissionPresets: CatalogView['permissionPresets']
  onSent: () => Promise<void>
  onTeamChanged: () => Promise<void>
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  onOpenNative: () => void
}): JSX.Element {
  const [content, setContent] = useState('')
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [changingPermission, setChangingPermission] = useState(false)
  const [changingReasoning, setChangingReasoning] = useState(false)
  const [permissionPresetId, setPermissionPresetId] = useState(member.permissionPresetId)
  const [reasoningEffort, setReasoningEffort] = useState(member.reasoningEffort ?? '')
  const [error, setError] = useState<string>()
  const [pendingMessages, setPendingMessages] = useState<ConversationNode[]>([])
  const [uploadingFiles, setUploadingFiles] = useState(false)
  const [composerTrigger, setComposerTrigger] = useState<ComposerTrigger>()
  const [composerCandidates, setComposerCandidates] = useState<ComposerCandidate[]>([])
  const [composerCandidateIndex, setComposerCandidateIndex] = useState(0)
  const [composerCandidatesLoading, setComposerCandidatesLoading] = useState(false)
  const [composerCandidatesError, setComposerCandidatesError] = useState<string>()
  const [templatesOpen, setTemplatesOpen] = useState(false)
  const [composerOpen, setComposerOpen] = useState(member.role === 'leader')
  const [controlsOpen, setControlsOpen] = useState(false)
  const controlsButtonRef = useRef<HTMLButtonElement>(null)
  const controlsMenuRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const composerTriggerOptionsRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const fileInsertionPoint = useRef({ start: 0, end: 0 })
  const timelineRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const composing = useRef(false)
  const sendInFlight = useRef(false)
  const composerCandidateGeneration = useRef(0)
  const isLeader = member.role === 'leader'
  const canChat = team.state === 'active' && (isLeader || team.directMemberChat)
  const showComposer = isLeader || expanded || composerOpen
  const running = conversation?.status === 'running'
  const visibleNodes = mergeConversationNodes(conversation?.nodes ?? [], pendingMessages)
  const pendingInteractions = conversation?.pendingInteractions ?? []
  const statusLabel = pendingInteractions.some(interaction => interaction.kind === 'approval')
    ? t('等待审批')
    : pendingInteractions.length > 0
      ? t('等待回答')
      : memberStatusLabel(conversation?.status ?? member.lastRuntimeState)
  const modelCapabilities = useModelCapabilities(
    member.assistantSnapshot.provider,
    member.assistantSnapshot.model,
  )
  const defaultReasoningEffort = modelCapabilities.value?.reasoning?.defaultEffort
  const reasoningModeLabel = reasoningEffort
    ? reasoningEffortLabel(modelCapabilities.value, reasoningEffort)
    : defaultReasoningEffort
      ? reasoningEffortLabel(modelCapabilities.value, defaultReasoningEffort)
      : t('默认')
  const skillNamesKey = member.assistantSnapshot.skillAllowlist.join('\u0000')
  const composerMenuId = `dsh-hive-composer-menu-${member.id}`

  useEffect(() => {
    setPermissionPresetId(member.permissionPresetId)
  }, [member.permissionPresetId])

  useEffect(() => {
    setReasoningEffort(member.reasoningEffort ?? '')
  }, [member.reasoningEffort])

  useEffect(() => {
    if (!controlsOpen) return
    const close = (event: MouseEvent): void => {
      const target = event.target as Node
      if (controlsButtonRef.current?.contains(target) === true) return
      if (controlsMenuRef.current?.contains(target) === true) return
      setControlsOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => { document.removeEventListener('mousedown', close) }
  }, [controlsOpen])

  useEffect(() => {
    if (!composerOpen) return
    const frame = requestAnimationFrame(() => { textareaRef.current?.focus() })
    return () => { cancelAnimationFrame(frame) }
  }, [composerOpen])

  useEffect(() => {
    const committedIds = new Set(conversation?.nodes.map(node => node.id) ?? [])
    setPendingMessages(current => {
      const next = current.filter(node => !committedIds.has(node.id))
      return next.length === current.length ? current : next
    })
  }, [conversation?.throughSeq])

  useEffect(() => {
    if (!stickToBottom.current) return
    const frame = requestAnimationFrame(() => {
      const timeline = timelineRef.current
      if (timeline !== null) timeline.scrollTop = timeline.scrollHeight
    })
    return () => { cancelAnimationFrame(frame) }
  }, [conversation?.throughSeq, pendingInteractions.length, pendingMessages.length])

  useEffect(() => {
    const generation = ++composerCandidateGeneration.current
    setComposerCandidateIndex(0)
    setComposerCandidatesError(undefined)
    if (composerTrigger === undefined) {
      setComposerCandidates([])
      setComposerCandidatesLoading(false)
      return
    }
    const query = composerTrigger.query.toLocaleLowerCase()
    if (composerTrigger.kind === 'skill') {
      setComposerCandidates([])
      setComposerCandidatesLoading(true)
      const timer = window.setTimeout(() => {
        void callHive('skill.catalog', {
          agentPresetId: member.assistantSnapshot.agentPresetId,
        }).then(catalog => {
          if (generation !== composerCandidateGeneration.current) return
          const selected = new Set(member.assistantSnapshot.skillAllowlist)
          const candidates = matchingUserSkills(catalog.skills, selected, query)
            .map(skill => ({
              id: `skill:${skill.name}`,
              label: `/${skill.name}`,
              description: skill.description,
              replacement: `/${skill.name}`,
            }))
          setComposerCandidates(candidates)
          setComposerCandidatesLoading(false)
        }).catch(cause => {
          if (generation !== composerCandidateGeneration.current) return
          setComposerCandidates([])
          setComposerCandidatesLoading(false)
          setComposerCandidatesError(cause instanceof Error ? cause.message : String(cause))
        })
      }, 100)
      return () => { window.clearTimeout(timer) }
    }

    setComposerCandidates([])
    setComposerCandidatesLoading(true)
    const timer = window.setTimeout(() => {
      void callHive('team.workspace.search', {
        teamId: team.id,
        query: composerTrigger.query,
        limit: 40,
      }).then(entries => {
        if (generation !== composerCandidateGeneration.current) return
        setComposerCandidates(entries.map(entry => ({
          id: `file:${entry.path}`,
          label: entry.path,
          description: t('Workspace 文件'),
          replacement: workspaceFileMention(entry.path),
        })))
        setComposerCandidatesLoading(false)
      }).catch(cause => {
        if (generation !== composerCandidateGeneration.current) return
        setComposerCandidates([])
        setComposerCandidatesLoading(false)
        setComposerCandidatesError(cause instanceof Error ? cause.message : String(cause))
      })
    }, 140)
    return () => { window.clearTimeout(timer) }
  }, [composerTrigger?.kind, composerTrigger?.query, skillNamesKey, team.id])

  useEffect(() => {
    const container = composerTriggerOptionsRef.current
    if (container === null || composerCandidates.length === 0) return
    const active = container.querySelector<HTMLElement>('[aria-selected="true"]')
    if (active === null) return
    const viewport = container.getBoundingClientRect()
    const option = active.getBoundingClientRect()
    container.scrollTop = scrollTopForActiveOption({
      viewportTop: viewport.top,
      viewportBottom: viewport.bottom,
      optionTop: option.top,
      optionBottom: option.bottom,
      scrollTop: container.scrollTop,
    })
  }, [composerCandidateIndex, composerCandidates.length])

  function updateComposerTrigger(value: string, cursor: number | null): void {
    setComposerTrigger(composerTriggerAt(value, cursor ?? value.length))
  }

  function acceptComposerCandidate(candidate: ComposerCandidate): void {
    if (composerTrigger === undefined) return
    const next = replaceComposerTrigger(content, composerTrigger, candidate.replacement)
    setContent(next.value)
    setComposerTrigger(undefined)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(next.cursor, next.cursor)
    })
  }

  async function send(event: FormEvent): Promise<void> {
    event.preventDefault()
    const message = content.trim()
    if (!message || sendInFlight.current) return
    const pendingId = `pending:${crypto.randomUUID()}`
    const pending: ConversationNode = {
      id: pendingId,
      kind: 'user',
      seq: Number.MAX_SAFE_INTEGER,
      time: Date.now(),
      text: message,
    }
    sendInFlight.current = true
    setSending(true)
    setContent('')
    setComposerTrigger(undefined)
    setPendingMessages(current => [...current, pending])
    stickToBottom.current = true
    try {
      const delivered = await callHive('team.message.send', {
        teamId: team.id,
        targetSlotId: member.id,
        content: message,
      })
      setPendingMessages(current => current.map(node => node.id === pendingId ? { ...node, id: delivered.id } : node))
      setError(undefined)
      await onSent()
    } catch (cause) {
      setPendingMessages(current => current.filter(node => node.id !== pendingId))
      setContent(current => current.length === 0 ? message : current)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      sendInFlight.current = false
      setSending(false)
    }
  }

  async function stop(): Promise<void> {
    if (stopping) return
    setStopping(true)
    try {
      await callHive('team.member.stop', { teamId: team.id, slotId: member.id })
      setError(undefined)
      await onSent()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setStopping(false)
    }
  }

  async function changePermission(nextPermissionPresetId: string): Promise<void> {
    if (changingPermission || nextPermissionPresetId === permissionPresetId) return
    const previous = permissionPresetId
    setPermissionPresetId(nextPermissionPresetId)
    setChangingPermission(true)
    try {
      await callHive('team.member.setPermissionPreset', {
        teamId: team.id,
        slotId: member.id,
        permissionPresetId: nextPermissionPresetId,
      })
      setError(undefined)
      await onTeamChanged()
    } catch (cause) {
      setPermissionPresetId(previous)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setChangingPermission(false)
    }
  }

  async function changeReasoning(nextReasoningEffort: string): Promise<void> {
    if (changingReasoning || nextReasoningEffort === reasoningEffort) return
    const previous = reasoningEffort
    setReasoningEffort(nextReasoningEffort)
    setChangingReasoning(true)
    try {
      await callHive('team.member.setReasoningEffort', {
        teamId: team.id,
        slotId: member.id,
        ...(nextReasoningEffort ? { reasoningEffort: nextReasoningEffort } : {}),
      })
      setError(undefined)
      await onTeamChanged()
    } catch (cause) {
      setReasoningEffort(previous)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setChangingReasoning(false)
    }
  }

  async function uploadFiles(files: FileList | null): Promise<void> {
    const selected = Array.from(files ?? [])
    if (selected.length === 0 || uploadingFiles) return
    setUploadingFiles(true)
    try {
      const uploads: WorkspaceUploadView[] = []
      for (const file of selected) uploads.push(await uploadHiveFile(team.id, file))
      let nextCursor = fileInsertionPoint.current.start
      setContent(current => {
        let nextValue = current
        let selectionStart = Math.min(fileInsertionPoint.current.start, current.length)
        let selectionEnd = Math.min(fileInsertionPoint.current.end, current.length)
        for (const upload of uploads) {
          const inserted = insertWorkspaceFileMention(nextValue, selectionStart, selectionEnd, upload.path)
          nextValue = inserted.value
          nextCursor = inserted.cursor
          selectionStart = inserted.cursor
          selectionEnd = inserted.cursor
        }
        return nextValue
      })
      setError(undefined)
      requestAnimationFrame(() => {
        textareaRef.current?.focus()
        textareaRef.current?.setSelectionRange(nextCursor, nextCursor)
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (fileInputRef.current !== null) fileInputRef.current.value = ''
      setUploadingFiles(false)
    }
  }

  return (
    <section
      className={`${css.conversationColumn} ${expanded ? css.conversationColumnExpanded : ''}`}
      aria-label={t('{name} conversation', { name: member.displayName })}
      role={expanded ? 'dialog' : undefined}
      aria-modal={expanded || undefined}
    >
      <header
        className={css.columnHeader}
        title={expanded ? undefined : t('双击放大对话')}
        onDoubleClick={() => { if (!expanded) onExpandedChange(true) }}
      >
        <div className={css.columnIdentity}>
          <span className={css.memberAvatar}>{member.displayName.slice(0, 1).toUpperCase()}</span>
          <div>
            <strong>{member.displayName} {member.role === 'leader' && <CrownIcon size={15} className={css.leaderCrown} title="Leader" />}</strong>
            <div
              className={css.columnModelMeta}
              title={t('{provider} / {model} · thinking: {mode}', { provider: member.assistantSnapshot.provider, model: member.assistantSnapshot.model, mode: reasoningModeLabel })}
            >
              <span className={css.columnModelName}>
                {member.assistantSnapshot.provider} / {member.assistantSnapshot.model}
              </span>
              <span className={css.reasoningModeBadge}>{reasoningModeLabel}</span>
            </div>
          </div>
        </div>
        <div className={css.columnHeaderActions}>
          <span className={css.columnStatus}>{statusLabel}</span>
          <Tooltip label={t('Open in Harness')} side="bottom" delayMs={400}>
            <button
              type="button"
              className={css.columnNativeButton}
              aria-label={t('Open in Harness')}
              onClick={onOpenNative}
            >
              ↗
            </button>
          </Tooltip>
          {!expanded && (
            <Tooltip label={t('Expand conversation')} side="bottom" delayMs={400}>
              <button
                type="button"
                className={css.columnExpand}
                aria-label={t('Expand conversation')}
                onClick={() => { onExpandedChange(true) }}
              >
                ⤢
              </button>
            </Tooltip>
          )}
          {expanded && (
            <Tooltip label={t('关闭放大对话')} side="bottom" delayMs={400}>
              <button
                type="button"
                className={css.columnExpandClose}
                aria-label={t('关闭放大对话')}
                onDoubleClick={event => { event.stopPropagation() }}
                onClick={() => { onExpandedChange(false) }}
              >
                <IconCloseOutlineRegular size={16} />
              </button>
            </Tooltip>
          )}
        </div>
      </header>
      <div
        className={css.timeline}
        ref={timelineRef}
        onScroll={event => {
          const timeline = event.currentTarget
          stickToBottom.current = timeline.scrollHeight - timeline.scrollTop - timeline.clientHeight < 80
        }}
      >
        {visibleNodes.length === 0 && pendingInteractions.length === 0
          ? <div className={css.columnEmpty}>
            <span className={css.emptyAvatar}>{member.displayName.slice(0, 1).toUpperCase()}</span>
            <strong>{member.displayName}</strong>
            <span>{member.role === 'leader' ? t('向 Leader 描述目标，由它组织团队协作。') : t('等待 Leader 分配任务，或直接向该成员发送消息。')}</span>
          </div>
          : <>
            {visibleNodes.map(node => <ConversationNodeView key={node.id} node={node} />)}
            {pendingInteractions.map(interaction => (
              <PendingInteractionCard
                key={interaction.id}
                interaction={interaction}
                onRespond={async response => {
                  await callHive('team.interaction.respond', {
                    teamId: team.id,
                    slotId: member.id,
                    interactionId: interaction.id,
                    response,
                  })
                  await onSent()
                }}
              />
            ))}
          </>}
      </div>
      {!showComposer && (
        <div className={css.composerCollapsed}>
          <span>
            {team.directMemberChat
              ? t('Waiting for the leader to assign work')
              : t('Waiting for the leader')}
          </span>
          {team.directMemberChat && team.state === 'active' && (
            <button
              type="button"
              className={css.composerCollapsedButton}
              onClick={() => { setComposerOpen(true) }}
            >
              {t('Message {name}', { name: member.displayName })}
            </button>
          )}
        </div>
      )}
      <form
        className={`${css.composer} ${showComposer ? '' : css.composerHidden}`}
        onSubmit={(event) => { void send(event) }}
      >
        {templatesOpen && (
          <div className={css.templateMenu} role="menu" aria-label={t('Message templates')}>
            <div className={css.composerTriggerHeading}>
              <strong>{t('Message templates')}</strong>
              <span>{t('Click to insert, then replace the placeholder.')}</span>
            </div>
            {PROMPT_TEMPLATES.map(template => (
              <button
                key={template.id}
                type="button"
                role="menuitem"
                className={css.templateMenuItem}
                onClick={() => {
                  setContent(template.prompt)
                  setTemplatesOpen(false)
                  requestAnimationFrame(() => { textareaRef.current?.focus() })
                }}
              >
                <strong>{t(template.label)}</strong>
                <span>{template.prompt}</span>
              </button>
            ))}
          </div>
        )}
        {composerTrigger !== undefined && (
          <div
            id={composerMenuId}
            className={css.composerTriggerMenu}
            role="listbox"
            aria-label={composerTrigger.kind === 'skill' ? t('Skill 候选') : t('Workspace 文件候选')}
          >
            <div className={css.composerTriggerHeading}>
              <strong>{composerTrigger.kind === 'skill' ? 'Skills' : t('Workspace 文件')}</strong>
              <span>{t('↑↓ 选择 · Enter 插入 · Esc 关闭')}</span>
            </div>
            <div ref={composerTriggerOptionsRef} className={css.composerTriggerOptions}>
              {composerCandidates.map((candidate, index) => (
                <button
                  id={`${composerMenuId}-${index}`}
                  key={candidate.id}
                  type="button"
                  role="option"
                  aria-selected={index === composerCandidateIndex}
                  className={`${css.composerTriggerOption} ${index === composerCandidateIndex ? css.composerTriggerOptionActive : ''}`}
                  onMouseDown={event => { event.preventDefault() }}
                  onMouseEnter={() => { setComposerCandidateIndex(index) }}
                  onClick={() => { acceptComposerCandidate(candidate) }}
                >
                  <strong>{candidate.label}</strong>
                  <span>{candidate.description}</span>
                </button>
              ))}
              {composerCandidatesLoading && <span className={css.composerTriggerEmpty}>{t('正在搜索…')}</span>}
              {!composerCandidatesLoading && composerCandidatesError !== undefined && (
                <span className={css.composerTriggerEmpty}>{composerCandidatesError}</span>
              )}
              {!composerCandidatesLoading && composerCandidatesError === undefined && composerCandidates.length === 0 && (
                <span className={css.composerTriggerEmpty}>
                  {composerTrigger.kind === 'skill'
                    ? t('当前成员没有匹配的已加载 Skill')
                    : t('没有匹配的 Workspace 文件')}
                </span>
              )}
            </div>
          </div>
        )}
        <textarea
          ref={textareaRef}
          value={content}
          onChange={event => {
            setContent(event.currentTarget.value)
            updateComposerTrigger(event.currentTarget.value, event.currentTarget.selectionStart)
          }}
          onClick={event => {
            updateComposerTrigger(event.currentTarget.value, event.currentTarget.selectionStart)
          }}
          onBlur={() => {
            window.setTimeout(() => { setComposerTrigger(undefined) }, 100)
          }}
          onCompositionStart={() => { composing.current = true }}
          onCompositionEnd={() => { composing.current = false }}
          onKeyDown={event => {
            if (templatesOpen) {
              if (event.key === 'Escape') {
                event.preventDefault()
                setTemplatesOpen(false)
                return
              }
            }
            if (composerTrigger !== undefined) {
              if (event.key === 'ArrowDown' && composerCandidates.length > 0) {
                event.preventDefault()
                setComposerCandidateIndex(current => (current + 1) % composerCandidates.length)
                return
              }
              if (event.key === 'ArrowUp' && composerCandidates.length > 0) {
                event.preventDefault()
                setComposerCandidateIndex(current => (current - 1 + composerCandidates.length) % composerCandidates.length)
                return
              }
              if ((event.key === 'Enter' || event.key === 'Tab') && composerCandidates.length > 0) {
                event.preventDefault()
                acceptComposerCandidate(composerCandidates[composerCandidateIndex]!)
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setComposerTrigger(undefined)
                return
              }
            }
            if (!shouldSubmitComposer({
              key: event.key,
              shiftKey: event.shiftKey,
              isComposing: event.nativeEvent.isComposing,
              keyCode: event.nativeEvent.keyCode,
            }, composing.current)) return
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }}
          disabled={!canChat || uploadingFiles}
          autoFocus={canChat && member.role === 'leader' && (conversation?.nodes.length ?? 0) === 0}
          placeholder={!canChat
            ? t('当前不可直接对话')
            : member.role === 'leader' && (conversation?.nodes.length ?? 0) === 0
              ? t('Start here: what should the team do?')
              : t('Message {name}…', { name: member.displayName })}
          aria-controls={composerTrigger === undefined ? undefined : composerMenuId}
          aria-expanded={composerTrigger !== undefined}
          aria-activedescendant={composerTrigger !== undefined && composerCandidates.length > 0
            ? `${composerMenuId}-${composerCandidateIndex}`
            : undefined}
          rows={2}
        />
        <div className={css.composerFooter}>
          <div className={css.composerUtilities}>
            <button
              type="button"
              className={`${css.composerIconButton} ${css.composerAttachButton}`}
              disabled={!canChat || uploadingFiles}
              aria-label={uploadingFiles ? t('正在上传文件') : t('选择文件')}
              onClick={() => {
                const textarea = textareaRef.current
                fileInsertionPoint.current = {
                  start: textarea?.selectionStart ?? content.length,
                  end: textarea?.selectionEnd ?? content.length,
                }
                fileInputRef.current?.click()
              }}
            >
              <IconPaperclipOutlineRegular size={16} />
            </button>
            <button
              type="button"
              className={`${css.composerIconButton} ${templatesOpen ? css.composerIconButtonActive : ''}`}
              aria-label={t('Message templates')}
              aria-expanded={templatesOpen}
              title={t('Message templates')}
              onClick={() => { setTemplatesOpen(value => !value) }}
            >
              <MessageTemplateIcon size={16} />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              className={css.hiddenFileInput}
              multiple
              tabIndex={-1}
              onChange={event => { void uploadFiles(event.currentTarget.files) }}
            />
            <button
              ref={controlsButtonRef}
              type="button"
              className={`${css.composerIconButton} ${controlsOpen ? css.composerIconButtonActive : ''}`}
              aria-label={t('Model settings')}
              aria-expanded={controlsOpen}
              title={t('Permission: {permission} · Thinking: {mode}', {
                permission: permissionLabel(permissionPresetId, permissionPresets.find(item => item.value === permissionPresetId)?.name),
                mode: reasoningModeLabel,
              })}
              onClick={() => { setControlsOpen(value => !value) }}
            >
              <ControlsIcon size={16} />
            </button>
            {controlsOpen && (
              <div ref={controlsMenuRef} className={css.modelMenu} role="dialog" aria-label={t('Model settings')}>
                <label className={css.modelField}>
                  <span>{t('权限预设')}</span>
                  <select
                    className={css.modelSelect}
                    value={permissionPresetId}
                    disabled={changingPermission || permissionPresets.length === 0}
                    onChange={event => { void changePermission(event.target.value) }}
                  >
                    {permissionPresets.map(permission => (
                      <option key={permission.value} value={permission.value}>
                        {permissionLabel(permission.value, permission.name)}
                      </option>
                    ))}
                  </select>
                </label>
                {modelCapabilities.value?.reasoning !== undefined
                  && modelCapabilities.value.reasoning.efforts.length > 0 && (
                    <label className={css.modelField}>
                      <span>{t('思考模式')}</span>
                      <select
                        className={css.modelSelect}
                        value={reasoningEffort}
                        disabled={changingReasoning}
                        onChange={event => { void changeReasoning(event.target.value) }}
                      >
                        <option value="">{defaultReasoningLabel(modelCapabilities.value)}</option>
                        {modelCapabilities.value.reasoning.efforts.map(effort => (
                          <option key={effort.id} value={effort.id}>
                            {reasoningEffortLabel(modelCapabilities.value, effort.id)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
              </div>
            )}
          </div>
          <div className={css.composerActions}>
            <AssistantSkillsInfo skills={member.assistantSnapshot.skillAllowlist} />
            {conversation?.contextUsage !== undefined && (
              <ContextUsageMeter usage={conversation.contextUsage} />
            )}
            {running && (
              <Tooltip label={stopping ? t('停止中…') : t('停止生成')} side="top" delayMs={400}>
                <button
                  type="button"
                  className={css.composerIconButton}
                  disabled={stopping}
                  aria-label={stopping ? t('停止中') : t('停止生成')}
                  onClick={() => { void stop() }}
                >
                  <IconStopFillRegular size={16} />
                </button>
              </Tooltip>
            )}
            <Tooltip label={sending ? t('发送中…') : t('发送消息')} side="top" delayMs={400}>
              <button
                type="submit"
                className={`${css.composerIconButton} ${css.composerSendButton}`}
                disabled={!canChat || sending || uploadingFiles || !content.trim()}
                aria-label={sending ? t('发送中') : t('发送消息')}
              >
                <IconSendOutlineRegular size={16} />
              </button>
            </Tooltip>
          </div>
        </div>
        {error && <span className={css.composerError}>{error}</span>}
      </form>
    </section>
  )
}

function AssistantSkillsInfo({ skills }: { skills: readonly string[] }): JSX.Element {
  const label = skills.length === 0
    ? t('No Skills loaded')
    : t('Loaded Skills: {list}', { list: skills.join(', ') })
  return (
    <Tooltip label={label} side="top" delayMs={300}>
      <div className={css.skillsInfo}>
        <button
          type="button"
          className={css.skillsInfoButton}
          aria-label={label}
        >
          <InfoIcon size={16} />
        </button>
      </div>
    </Tooltip>
  )
}

function ControlsIcon({ size }: { size: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.5 5h11M2.5 11h11" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
      <circle cx="6" cy="5" r="1.7" fill="var(--dsw-alias-bg-layer-1, #fff)" stroke="currentColor" strokeWidth="1.3" />
      <circle cx="10.5" cy="11" r="1.7" fill="var(--dsw-alias-bg-layer-1, #fff)" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  )
}

function MessageTemplateIcon({ size }: { size: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M2.75 3.25h10.5v7.5H7.5L4.5 13v-2.25H2.75v-7.5Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M5.5 5.75h5M5.5 8h3" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  )
}

function InfoIcon({ size }: { size: number }): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="8" cy="8" r="6.25" stroke="currentColor" strokeWidth="1.5" />
      <circle cx="8" cy="5" r="1" fill="currentColor" />
      <path d="M8 7.5V11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  )
}

function ContextUsageMeter({
  usage,
}: {
  usage: NonNullable<MemberConversationView['contextUsage']>
}): JSX.Element {
  const percent = usage.contextWindow === undefined
    ? undefined
    : Math.min(100, Math.round(usage.usedTokens / usage.contextWindow * 100))
  const pressureClass = percent !== undefined && percent >= 90
    ? css.contextUsageCritical
    : percent !== undefined && percent >= 75
      ? css.contextUsageWarning
      : ''
  const cacheHitPercent = usage.inputTokens === 0
    ? 0
    : Math.round(usage.cacheReadTokens / usage.inputTokens * 100)
  const details = [
    t('About {used} / {window} tokens used, {percent}%', {
      used: formatTokenCount(usage.usedTokens),
      window: usage.contextWindow === undefined ? '?' : formatTokenCount(usage.contextWindow),
      percent: percent ?? 0,
    }),
    t('Input {value}', { value: formatTokenCount(usage.inputTokens) }),
    t('Output {value}', { value: formatTokenCount(usage.outputTokens) }),
    t('Cache hit {percent}%', { percent: cacheHitPercent }),
  ]
  return (
    <Tooltip label={details.join(' · ')} side="top" delayMs={250}>
      <div className={`${css.contextUsage} ${pressureClass}`}>
        <button
          type="button"
          className={css.contextUsageButton}
          aria-label={details[0]}
        >
          <svg className={css.contextUsageRing} viewBox="0 0 36 36" aria-hidden="true">
            <circle className={css.contextUsageRingTrack} cx="18" cy="18" r="14" />
            {percent !== undefined && (
              <circle
                className={css.contextUsageRingValue}
                cx="18"
                cy="18"
                r="14"
                pathLength="100"
                strokeDasharray={`${percent} 100`}
              />
            )}
          </svg>
        </button>
      </div>
    </Tooltip>
  )
}

export function ConversationNodeView({ node }: { node: ConversationNode }): JSX.Element {
  if (node.kind === 'tool') return <ToolCard node={node} />
  if (node.kind === 'notice') return <div className={`${css.noticeNode} ${node.tone === 'error' ? css.noticeError : ''}`}>{node.text}</div>
  if (node.kind === 'team-message') return <TeamMessageCard node={node} />
  return (
    <article className={`${css.messageNode} ${node.kind === 'user' ? css.userMessage : css.assistantMessage}`}>
      {node.reasoning && (
        <ReasoningBlock node={node} />
      )}
      {node.text && (
        <div className={css.messageText}>
          {node.kind === 'assistant'
            ? <MarkdownText text={node.text} streaming={node.streaming === true} labels={MARKDOWN_LABELS} />
            : <span className={css.userText}>{node.text}</span>}
        </div>
      )}
      {node.streaming && <span className={css.streamingMark}>{t('生成中…')}</span>}
    </article>
  )
}

function ReasoningBlock({
  node,
}: {
  node: Extract<ConversationNode, { kind: 'user' | 'assistant' }>
}): JSX.Element {
  const reasoningRunning = node.reasoningStartedAt !== undefined
    && node.reasoningCompletedAt === undefined
    && node.streaming === true
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (!reasoningRunning) return
    setNow(Date.now())
    const timer = window.setInterval(() => { setNow(Date.now()) }, 200)
    return () => { window.clearInterval(timer) }
  }, [reasoningRunning])

  const elapsed = node.reasoningStartedAt === undefined
    ? undefined
    : Math.max(0, (node.reasoningCompletedAt ?? now) - node.reasoningStartedAt)
  const timing = elapsed === undefined
    ? undefined
    : reasoningRunning
      ? t('Thinking · {time}', { time: formatElapsedTime(elapsed) })
      : t('Took {time}', { time: formatElapsedTime(elapsed) })

  return (
    <details className={css.reasoningBlock}>
      <summary>
        <span className={css.reasoningDot} aria-hidden="true" />
        <span>Think</span>
        {timing !== undefined && (
          <>
            <span className={css.reasoningSeparator} aria-hidden="true">·</span>
            <span className={css.reasoningTime}>{timing}</span>
          </>
        )}
      </summary>
      <pre>{node.reasoning}</pre>
    </details>
  )
}

function formatElapsedTime(milliseconds: number): string {
  if (milliseconds < 60_000) return t('{seconds} s', { seconds: (milliseconds / 1_000).toFixed(1) })
  const minutes = Math.floor(milliseconds / 60_000)
  const seconds = Math.floor((milliseconds % 60_000) / 1_000)
  return t('{minutes} min {seconds} s', { minutes, seconds })
}

const TEAM_MESSAGE_TYPE_LABELS: Record<Extract<ConversationNode, { kind: 'team-message' }>['messageType'], string> = {
  instruction: t('指令'),
  progress: t('进度'),
  result: t('结果'),
  question: t('问题'),
  warning: t('警告'),
  system: t('系统'),
  challenge: t('Challenge'),
  rebuttal: t('Rebuttal'),
  verdict: t('Verdict'),
}

function TeamMessageCard({ node }: { node: Extract<ConversationNode, { kind: 'team-message' }> }): JSX.Element {
  const toneClass = node.messageType === 'result'
    ? css.teamMessageResult
    : node.messageType === 'question'
      ? css.teamMessageQuestion
      : node.messageType === 'warning'
        ? css.teamMessageWarning
        : node.messageType === 'instruction'
          ? css.teamMessageInstruction
          : node.messageType === 'system'
            ? css.teamMessageSystem
            : css.teamMessageProgress
  const category = node.senderRole === 'leader'
    ? t('Leader 消息')
    : node.senderRole === 'system'
      ? t('团队事件')
      : t('成员反馈')
  return (
    <article className={`${css.teamMessageCard} ${toneClass}`}>
      <header className={css.teamMessageHeader}>
        <span className={css.teamMessageIdentity}>
          <strong>{category}</strong>
          {node.senderRole !== 'system' && <span>{node.senderName}</span>}
          {node.senderRole !== 'system' && (
            <code className={css.teamMessageMemberId} title={t('Member ID: {id}', { id: node.senderId })}>
              ID {shortMemberId(node.senderId)}
            </code>
          )}
        </span>
        <span className={css.teamMessageType}>{TEAM_MESSAGE_TYPE_LABELS[node.messageType]}</span>
      </header>
      <div className={css.teamMessageText}>{node.text}</div>
    </article>
  )
}

function shortMemberId(id: string): string {
  return id.length > 8 ? `${id.slice(0, 8)}…` : id
}

function ToolCard({ node }: { node: Extract<ConversationNode, { kind: 'tool' }> }): JSX.Element {
  const status = node.status === 'running' ? t('执行中') : node.status === 'success' ? t('已完成') : t('失败')
  return (
    <details className={`${css.toolCard} ${node.status === 'error' ? css.toolCardError : ''}`} open={node.status !== 'success'}>
      <summary>
        <span className={css.toolIcon}>⌘</span>
        <strong>{node.name}</strong>
        <span>{status}</span>
      </summary>
      {node.arguments && <div className={css.toolSection}><span>{t('参数')}</span><pre>{prettyJson(node.arguments)}</pre></div>}
      {node.result && <div className={css.toolSection}><span>{t('结果')}</span><pre>{node.result}</pre></div>}
      {node.error && <div className={css.toolError}>{node.error}</div>}
    </details>
  )
}

function formatTokenCount(value: number): string {
  if (value < 1_000) return String(value)
  if (value < 1_000_000) {
    const scaled = value / 1_000
    return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}k`
  }
  const scaled = value / 1_000_000
  return `${scaled >= 100 ? Math.round(scaled) : scaled.toFixed(1).replace(/\.0$/, '')}m`
}

function prettyJson(value: string): string {
  try { return JSON.stringify(JSON.parse(value), null, 2) } catch { return value }
}
