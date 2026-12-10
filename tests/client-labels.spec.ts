import { describe, expect, it } from 'vitest'
import { taskStatusLabel, memberStatusLabel, permissionLabel } from '../src/client/labels.js'
import { setLocale } from '../src/client/i18n/index.js'

describe('status labels', () => {
  it('translates task states', () => {
    setLocale('en')
    expect(taskStatusLabel('pending')).toBe('Pending')
    expect(taskStatusLabel('running')).toBe('In progress')
    expect(taskStatusLabel('blocked')).toBe('Blocked')
    expect(taskStatusLabel('completed')).toBe('Completed')
  })

  it('translates member states', () => {
    setLocale('ru')
    expect(memberStatusLabel('idle')).toBe('Свободен')
    expect(memberStatusLabel('waiting_approval')).toBe('Ждёт подтверждения')
  })

  it('translates permission presets and keeps unknown values', () => {
    setLocale('en')
    expect(permissionLabel('read-only')).toBe('Read only')
    expect(permissionLabel('custom-preset', 'Custom')).toBe('Custom')
  })

  it('returns unknown statuses as-is', () => {
    setLocale('en')
    expect(taskStatusLabel('paused')).toBe('paused')
    expect(memberStatusLabel('')).toBe('')
  })
})
