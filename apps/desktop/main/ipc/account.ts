import { CHANNEL } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'

const log = createLogger('AppService')

/**
 * 账号体系（13 条 account:* 通道）。
 *
 * 本应用不接入任何账号或支付服务端，页面保留外观与交互形态，
 * 通道返回明确的「本地模式」状态而非伪造成功。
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
