import { LOCALES, setLocale, t, useLocale, type Locale } from './index.js'

/**
 * Interface language switcher. The choice is stored locally per browser and
 * applied immediately; every screen re-renders because the locale store is
 * subscribed at the shell level.
 */
export function LocaleSelect({ className }: { className?: string }): JSX.Element {
  const locale = useLocale()
  return (
    <select
      className={className}
      value={locale}
      aria-label={t('Interface language')}
      title={t('Interface language')}
      onChange={event => { setLocale(event.target.value as Locale) }}
    >
      {LOCALES.map(item => (
        <option key={item.id} value={item.id}>{item.label}</option>
      ))}
    </select>
  )
}
