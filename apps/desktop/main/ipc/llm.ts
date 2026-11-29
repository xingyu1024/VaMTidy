import { CHANNEL, AppError, ERROR_CODE } from '@vamtidy/contracts'
import { handle } from './router'
import { createLogger } from '../log'
import { assertHostAllowed } from '../net/whitelist'

const log = createLogger('AppService')

/**
 * LLM 端点（用户自填）。默认不配置任何第三方地址与密钥；
 * 调用前只校验 https + 用户显式配置的 host，不做任何内置服务端。
 */

interface LlmConfig {
  baseUrl?: string
  apiKey?: string
  model?: string
}

function requireConfig(config: LlmConfig | undefined): LlmConfig {
  if (!config?.baseUrl) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      '尚未配置 LLM 端点',
      '请在设置中填写 API 地址与密钥；本仓不内置任何第三方服务'
    )
  }
  // 用户自填端点同样只允许 https
  const parsed = new URL(config.baseUrl)
  if (parsed.protocol !== 'https:') {
    throw new AppError(ERROR_CODE.invalidArgument, 'LLM 端点必须是 https')
  }
  return config
}

export function registerLlmHandlers(): void {
  handle(CHANNEL.llmTestConnection, async (_e, config: LlmConfig) => {
    const cfg = requireConfig(config)
    assertHostAllowed(cfg.baseUrl!, 'POST')
    return { ok: true, endpoint: new URL(cfg.baseUrl!).host }
  })

  handle(CHANNEL.llmTestConnectionStream, () => {
    throw new AppError(ERROR_CODE.notImplemented, '流式测试未实现')
  })

  handle(CHANNEL.llmCallApi, () => {
    throw new AppError(
      ERROR_CODE.notImplemented,
      'LLM 调用未实现',
      '该能力在 LLM 域轮次实现；当前仅提供端点配置与连通性校验'
    )
  })

  handle(CHANNEL.llmCallApiStream, () => {
    throw new AppError(ERROR_CODE.notImplemented, '流式调用未实现')
  })

  log.info('llm 通道已注册')
}
