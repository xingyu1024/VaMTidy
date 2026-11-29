import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('AppService')

/**
 * 账号体系（原版 13 条 account:*）。
 *
 * 合规边界：原版走私有服务端做注册/登录/订单/兑换码。本仓不接其服务端、
 * 不做真实支付，页面保留外观与交互形态，通道返回明确的「本地模式」状态而非
 * 伪造成功。见 docs/parity/deviations.md D-09。
 */

const LOCAL_MODE = {
  local: true as const,
  serverAvailable: false as const,
  message: '本地模式：账号与支付服务未接入'
}

export function registerAccountHandlers(): void {
  handle(CHANNEL.accountUserRegister, () => LOCAL_MODE)
  handle(CHANNEL.accountUserLogin, () => LOCAL_MODE)
  handle(CHANNEL.accountVerifyPaymentForPasswordReset, () => LOCAL_MODE)
  handle(CHANNEL.accountResetPasswordByPayment, () => LOCAL_MODE)
  handle(CHANNEL.accountGetPurchaseTier, () => ({
    tier: 'full' as const,
    local: true as const,
    expiresAt: null
  }))
  handle(CHANNEL.accountCreateOrder, () => LOCAL_MODE)
  handle(CHANNEL.accountQueryOrderStatus, () => LOCAL_MODE)
  handle(CHANNEL.accountQueryActivationStatus, () => ({ activated: true, local: true }))
  handle(CHANNEL.accountCancelOrder, () => LOCAL_MODE)
  handle(CHANNEL.accountGetUserInfoServer, () => LOCAL_MODE)
  handle(CHANNEL.accountRestorePurchaseQuery, () => LOCAL_MODE)
  handle(CHANNEL.accountRestorePurchaseConfirm, () => LOCAL_MODE)
  handle(CHANNEL.accountUseRedeemCode, () => LOCAL_MODE)

  log.info('account 通道已注册（本地模式）')
}
