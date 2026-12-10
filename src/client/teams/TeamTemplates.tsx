import { useEffect, useMemo, useState } from 'react'
import { Button, IconFolderOpenOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import type { CatalogView, TeamTemplateView } from '../../transport/contracts.js'
import { callHive } from '../api.js'
import { t } from '../i18n/index.js'
import css from '../Hive.module.css'
import { Empty } from '../shared.js'
import type { WorkspaceChoice } from '../types.js'

/**
 * Quick start: a template already describes the roles and their permissions,
 * so the only choices left are a model pair and a workspace.
 */
export function TeamTemplates({
  catalog,
  pickWorkspace,
  onCreated,
}: {
  catalog: CatalogView | undefined
  pickWorkspace: () => Promise<WorkspaceChoice | null>
  onCreated: (teamId: string) => Promise<void>
}): JSX.Element {
  const [templates, setTemplates] = useState<TeamTemplateView[]>([])
  const [selectedId, setSelectedId] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string>()
  const providers = catalog?.providers ?? []
  const [provider, setProvider] = useState('')
  const [model, setModel] = useState('')
  const [name, setName] = useState('')
  const workspaces = useMemo(
    () => catalog?.workspaces.filter(workspace => workspace.status === 'ok') ?? [],
    [catalog],
  )
  const [workspaceId, setWorkspaceId] = useState('')
  const [pickedWorkspace, setPickedWorkspace] = useState<WorkspaceChoice>()
  const [picking, setPicking] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let active = true
    void callHive('team.templates')
      .then(value => { if (active) setTemplates(value) })
      .catch(cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (providers.length === 0) return
    setProvider(current => (current !== '' && providers.some(item => item.id === current) ? current : providers[0]!.id))
  }, [providers])

  useEffect(() => {
    if (provider === '') return
    const models = catalog?.models[provider] ?? []
    setModel(current => (current !== '' && models.some(item => item.id === current) ? current : models[0]?.id ?? ''))
  }, [catalog, provider])

  useEffect(() => {
    if (workspaceId === '' && workspaces[0] !== undefined) setWorkspaceId(workspaces[0].id)
  }, [workspaceId, workspaces])

  useEffect(() => {
    if (selectedId === undefined && templates[0] !== undefined) {
      setSelectedId(templates[0].id)
      setName(templates[0].name)
    }
  }, [selectedId, templates])

  const selected = templates.find(template => template.id === selectedId)
  const workspaceOptions = useMemo(() => {
    const items = [...workspaces]
    if (pickedWorkspace !== undefined && !items.some(item => item.id === pickedWorkspace.id)) {
      items.push({ ...pickedWorkspace, status: 'ok' })
    }
    return items
  }, [pickedWorkspace, workspaces])

  async function chooseWorkspace(): Promise<void> {
    setPicking(true)
    try {
      const choice = await pickWorkspace()
      if (choice === null) return
      setPickedWorkspace(choice)
      setWorkspaceId(choice.id)
      setError(undefined)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setPicking(false)
    }
  }

  async function submit(): Promise<void> {
    if (selected === undefined || saving) return
    if (name.trim().length === 0 || workspaceId === '' || provider === '' || model === '') return
    setSaving(true)
    try {
      const team = await callHive('team.createFromTemplate', {
        templateId: selected.id,
        name,
        workspaceId,
        provider,
        model,
      })
      await onCreated(team.id)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return <p className={css.muted}>{t('Loading templates…')}</p>
  if (templates.length === 0) return <Empty text={t('No templates available')} />

  return (
    <div className={css.templateLayout}>
      <div className={css.templateGrid} role="radiogroup" aria-label={t('Team templates')}>
        {templates.map(template => (
          <button
            key={template.id}
            type="button"
            role="radio"
            aria-checked={template.id === selectedId}
            className={`${css.templateCard} ${template.id === selectedId ? css.templateCardActive : ''}`}
            onClick={() => {
              setSelectedId(template.id)
              setName(template.name)
            }}
          >
            <strong>{t(template.name)}</strong>
            <span className={css.templateDescription}>{t(template.description)}</span>
            <span className={css.templateRoles}>
              {template.members.map(member => (
                <span
                  key={member.roleName}
                  className={member.role === 'leader' ? css.templateRoleLeader : css.templateRole}
                >
                  {t(member.roleName)}
                </span>
              ))}
            </span>
          </button>
        ))}
      </div>
      <div className={css.templateForm}>
        {selected === undefined
          ? <Empty text={t('Pick a template to continue')} />
          : (
              <>
                <p className={css.panelHint}>
                  {t('{count} assistants are created with the permissions below. You can edit them later.', {
                    count: selected.members.length,
                  })}
                </p>
                <label className={css.field}>
                  <span className={css.label}>{t('团队名称')}</span>
                  <input required value={name} onChange={event => { setName(event.target.value) }} className={css.input} />
                </label>
                <div className={css.fieldRow}>
                  <label className={css.field}>
                    <span className={css.label}>{t('Provider')}</span>
                    <select value={provider} onChange={event => { setProvider(event.target.value) }} className={css.input}>
                      {providers.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                  <label className={css.field}>
                    <span className={css.label}>{t('Model')}</span>
                    <select value={model} onChange={event => { setModel(event.target.value) }} className={css.input}>
                      {(catalog?.models[provider] ?? []).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                    </select>
                  </label>
                </div>
                <label className={css.field}>
                  <span className={css.label}>{t('Workspace')}</span>
                  <div className={css.workspacePickerRow}>
                    <select required value={workspaceId} onChange={event => { setWorkspaceId(event.target.value) }} className={css.input}>
                      <option value="">{workspaceOptions.length === 0 ? t('暂无 Workspace') : t('请选择 Workspace')}</option>
                      {workspaceOptions.map(item => <option key={item.id} value={item.id}>{item.title} — {item.path}</option>)}
                    </select>
                    <Button
                      variant="outline"
                      type="button"
                      disabled={picking || saving}
                      onClick={() => { void chooseWorkspace() }}
                      className={css.workspacePickButton}
                    >
                      <IconFolderOpenOutlineRegular size={16} />
                      {picking ? t('选择中…') : t('选择文件夹')}
                    </Button>
                  </div>
                </label>
                {error && <div role="alert" className={css.inlineError}>{error}</div>}
                <div className={css.templateActions}>
                  <Button
                    variant="primary"
                    type="button"
                    disabled={saving || name.trim().length === 0 || workspaceId === '' || provider === '' || model === ''}
                    onClick={() => { void submit() }}
                  >
                    {saving ? t('创建并启动中…') : t('创建并启动')}
                  </Button>
                </div>
              </>
            )}
      </div>
    </div>
  )
}
