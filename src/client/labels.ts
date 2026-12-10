import { t } from './i18n/index.js'

export function memberStatusLabel(status: string): string {
  switch (status) {
    case 'offline': return t('离线')
    case 'starting': return t('启动中')
    case 'idle': return t('空闲')
    case 'running': return t('运行中')
    case 'waiting_approval': return t('等待审批')
    case 'error': return t('异常')
    default: return status
  }
}

export function taskStatusLabel(status: string): string {
  switch (status) {
    case 'pending': return t('待处理')
    case 'assigned': return t('已分配')
    case 'running': return t('进行中')
    case 'blocked': return t('受阻')
    case 'review': return t('In review')
    case 'completed': return t('已完成')
    case 'failed': return t('失败')
    case 'cancelled': return t('已取消')
    default: return status
  }
}

export function permissionLabel(value: string, fallback?: string): string {
  switch (value) {
    case 'read-only': return t('只读')
    case 'workspace-write': return t('工作区可写')
    case 'danger-full-access': return t('完全访问')
    default: return fallback ?? value
  }
}
