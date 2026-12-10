import { useSyncExternalStore } from 'react'
import { catalog, type Locale, type Translation } from './catalog.js'

export type { Locale } from './catalog.js'

export const LOCALES: ReadonlyArray<{ id: Locale; label: string }> = [
  { id: 'en', label: 'English' },
  { id: 'zh', label: '中文' },
  { id: 'ru', label: 'Русский' },
]

const STORAGE_KEY = 'dsh-hive:locale'

let current: Locale | undefined
const listeners = new Set<() => void>()

function isLocale(value: string | null): value is Locale {
  return value === 'en' || value === 'zh' || value === 'ru'
}

export function detectLocale(): Locale {
  try {
    const stored = window.localStorage.getItem(STORAGE_KEY)
    if (isLocale(stored)) return stored
  } catch {
    // Private mode can deny storage; fall through to the browser locale.
  }
  const preferred = typeof navigator === 'undefined' ? '' : navigator.language.toLowerCase()
  if (preferred.startsWith('zh')) return 'zh'
  if (preferred.startsWith('ru')) return 'ru'
  return 'en'
}

export function getLocale(): Locale {
  if (current === undefined) current = detectLocale()
  return current
}

export function setLocale(next: Locale): void {
  if (getLocale() === next) return
  current = next
  try {
    window.localStorage.setItem(STORAGE_KEY, next)
  } catch {
    // The in-memory choice still applies for this session.
  }
  if (typeof document !== 'undefined') document.documentElement.lang = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Keep <html lang> in sync even when the initial locale came from storage.
  if (typeof document !== 'undefined') document.documentElement.lang = getLocale()
  return () => { listeners.delete(listener) }
}

export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, () => 'en' as Locale)
}

function resolve(locale: Locale, key: string): string {
  const entry: Translation | undefined = catalog[key]
  if (entry !== undefined) {
    const value = entry[locale] ?? entry.en
    if (value !== undefined) return value
  }
  // Chinese source strings translate to themselves.
  return key
}

export function translate(
  locale: Locale,
  key: string,
  params?: Record<string, string | number>,
): string {
  const template = resolve(locale, key)
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name]
    return value === undefined ? match : String(value)
  })
}

/** Translate with the active locale. Re-render subscribers after setLocale(). */
export function t(key: string, params?: Record<string, string | number>): string {
  return translate(getLocale(), key, params)
}

export type Translate = typeof t
