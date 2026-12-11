import type { ComponentProps, ReactNode } from 'react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Modal, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives'
import css from './Hive.module.css'
import { t } from './i18n/index.js'

export interface HiveSelectOption {
  value: string
  label: string
  group?: string
  disabled?: boolean
}

export function HiveSelect({
  value,
  onChange,
  options,
  disabled,
  placeholder,
  size = 'md',
  'aria-label': ariaLabel,
  className = '',
}: {
  value: string
  onChange: (value: string) => void
  options: readonly HiveSelectOption[]
  disabled?: boolean
  placeholder?: string
  size?: 'md' | 'sm'
  'aria-label'?: string
  className?: string
}): JSX.Element {
  const listId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [menuBox, setMenuBox] = useState({ top: 0, left: 0, width: 240 })
  const selected = options.find(option => option.value === value)

  function placeMenu(): void {
    const root = rootRef.current?.getBoundingClientRect()
    if (root === undefined) return
    const width = Math.max(root.width, 180)
    const maxHeight = 280
    const spaceBelow = window.innerHeight - root.bottom - 8
    const openUp = spaceBelow < 120 && root.top > spaceBelow
    setMenuBox({
      top: openUp ? Math.max(8, root.top - maxHeight - 4) : root.bottom + 4,
      left: Math.min(root.left, window.innerWidth - width - 8),
      width,
    })
  }

  useLayoutEffect(() => {
    if (!open) return
    placeMenu()
    const sync = (): void => { placeMenu() }
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const close = (event: PointerEvent): void => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (rootRef.current?.contains(target)) return
      if (target instanceof Element && target.closest('[data-hive-select-menu]')) return
      setOpen(false)
    }
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const groups: Array<{ label?: string; options: HiveSelectOption[] }> = []
  for (const option of options) {
    const last = groups.at(-1)
    if (last !== undefined && last.label === option.group) {
      last.options.push(option)
    } else if (option.group === undefined) {
      groups.push({ options: [option] })
    } else {
      groups.push({ label: option.group, options: [option] })
    }
  }

  return (
    <div ref={rootRef} className={`${css.hiveSelect} ${size === 'sm' ? css.hiveSelectSm : ''} ${className}`.trim()}>
      <button
        type="button"
        className={css.hiveSelectTrigger}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={ariaLabel}
        onClick={() => { setOpen(current => !current) }}
      >
        <span className={`${css.hiveSelectValue} ${selected === undefined ? css.hiveSelectPlaceholder : ''}`}>
          {selected?.label || placeholder || t('请选择')}
        </span>
        <span className={css.hiveSelectChevron} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          id={listId}
          role="listbox"
          data-hive-select-menu="true"
          className={css.hiveSelectMenu}
          style={{ top: menuBox.top, left: menuBox.left, width: menuBox.width }}
        >
          {groups.map((group, index) => (
            <div key={group.label ?? `group-${index}`} className={css.hiveSelectGroup}>
              {group.label !== undefined && group.label.length > 0 && (
                <div className={css.hiveSelectGroupLabel}>{group.label}</div>
              )}
              {group.options.map(option => (
                <button
                  key={option.value === '' ? `${index}-empty` : option.value}
                  type="button"
                  role="option"
                  aria-selected={option.value === value}
                  disabled={option.disabled}
                  className={`${css.hiveSelectOption} ${option.value === value ? css.hiveSelectOptionActive : ''}`}
                  onClick={() => {
                    onChange(option.value)
                    setOpen(false)
                  }}
                >
                  {option.label}
                </button>
              ))}
            </div>
          ))}
        </div>,
        document.body,
      )}
    </div>
  )
}

const DIALOG_EXIT_MS = 140

/**
 * Localized Markdown chrome for every plugin renderer.
 *
 * Module-level so its identity is reference-stable: `MarkdownText` drops its
 * streaming render cache when the label object identity changes.
 */
export const MARKDOWN_LABELS: MarkdownLabels = {
  code: { copyLabel: t('复制'), copiedLabel: t('已复制') },
  footnotes: t('脚注'),
}

export function AnimatedModal(props: ComponentProps<typeof Modal>): JSX.Element | null {
  const [rendered, setRendered] = useState(props.open)
  const [closing, setClosing] = useState(false)
  const latestOpenProps = useRef(props)
  if (props.open) latestOpenProps.current = props

  useEffect(() => {
    if (props.open) {
      setRendered(true)
      setClosing(false)
      return
    }
    if (!rendered) return
    setClosing(true)
    const exitDelay = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : DIALOG_EXIT_MS
    const timer = window.setTimeout(() => {
      setRendered(false)
      setClosing(false)
    }, exitDelay)
    return () => { window.clearTimeout(timer) }
  }, [props.open, rendered])

  if (!props.open && !rendered) return null
  const activeProps = props.open ? props : latestOpenProps.current
  const className = [
    css.animatedDialog,
    closing ? css.animatedDialogClosing : '',
    activeProps.className ?? '',
  ].filter(Boolean).join(' ')
  return (
    <Modal
      {...activeProps}
      open
      onClose={() => { if (!closing) activeProps.onClose() }}
      className={className}
    />
  )
}

export function Field({
  label,
  children,
  className = '',
}: {
  label: string
  children: ReactNode
  className?: string
}): JSX.Element {
  return <label className={`${css.field} ${className}`}><span className={css.label}>{label}</span>{children}</label>
}

export function Empty({ text, hint }: { text: string; hint?: string }): JSX.Element {
  return (
    <div className={css.empty}>
      <div className={css.emptyCopy}>
        <span className={css.emptyTitle}>{text}</span>
        {hint && <span className={css.emptyHint}>{hint}</span>}
      </div>
    </div>
  )
}
