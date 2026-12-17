import type { PageGate, SessionState } from '@vamtidy/contracts'

/**
 * 会员 / 会话 / 门控 / 胶囊 —— 本地替身层。
 *
 * 这四组通道不连接外部授权服务，也不做设备指纹或离线宽限，
 * 改为本地恒放行的等价实现：UI 形态保持一致，能力全部可用。
 */

export const PAGE_GATE_IDS = {
  preset: 'preset-member',
  statistics: 'statistics-member',
  clothing: 'clothing'
} as const

/** 原版按会员拆分的功能项，保留用于 UI 显示分组。 */
export const PAGE_FEATURES = {
  [PAGE_GATE_IDS.preset]: [
    'member-workbench',
    'batch-select',
    'missing-filter',
    'export',
    'delete',
    'dependency-resolve'
  ],
  [PAGE_GATE_IDS.statistics]: [
    'member-dashboard',
    'overview',
    'resources',
    'annotations',
    'trends'
  ],
  [PAGE_GATE_IDS.clothing]: [
    'member-workbench',
    'all-clothing',
    'by-var',
    'tag-editing',
    'thumbnail-read'
  ]
} as const

export function membershipStatus(): { tier: 'full'; source: 'local'; expiresAt: null } {
  return { tier: 'full', source: 'local', expiresAt: null }
}

export function sessionState(): SessionState {
  return { signedIn: true, source: 'local', expiresAt: null }
}

export function pageGate(pageId: string): PageGate {
  const features = PAGE_FEATURES[pageId as keyof typeof PAGE_FEATURES]
  return { pageId, unlocked: true, features: features ? [...features] : [] }
}

/** 本地全量放行：等价于原版服务端下发的 routeIds。 */
export function authorizedRouteIds(allRoutes: readonly string[]): string[] {
  return [...allRoutes]
}

/** 启动策略：原版按网络线路选择引导流程，本仓恒为就绪。 */
export function bootstrapPolicy(): {
  requireUpdate: boolean
  requireSecurityCheck: boolean
  requireRecovery: boolean
  netLine: string
} {
  return {
    requireUpdate: false,
    requireSecurityCheck: false,
    requireRecovery: false,
    netLine: 'default'
  }
}

export function netLines(): { id: string; label: string; url: string; available: boolean }[] {
  return [{ id: 'default', label: '直连', url: '', available: true }]
}
