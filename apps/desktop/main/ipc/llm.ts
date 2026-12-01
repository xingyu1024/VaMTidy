import { AppError, ERROR_CODE, CHANNEL, type LlmCallRequest } from '@vamtidy/contracts'
import { handle } from './router'
import { callLlm, callLlmStream, resolveChatEndpoint } from '../services/llm'
import { registerRuntimeHost } from '../net/whitelist'
import { createLogger } from '../log'

const log = createLogger('LlmHandler')

/**
 * LLM 端点（用户自填）。**不内置任何厂商**。
 *
 * 端点配置是用户显式行为，所以先 `registerRuntimeHost` 把它加进运行时白名单，
 * 再走 `assertHostAllowed`。内置白名单（hub / github）是代码常量，不受影响。
 * 允许 `http`：本地 Ollama / LM Studio 默认端点没有证书。
 */
export function registerLlmHandlers(): void {
  handle(CHANNEL.llmTestConnection, async (_e, baseUrl: string) => {
    if (typeof baseUrl !== 'string' || !baseUrl) {
      throw new AppError(ERROR_CODE.invalidArgument, '尚未配置 LLM 端点')
    }
    const endpoint = resolveChatEndpoint(baseUrl)
    const host = registerRuntimeHost(endpoint)
    if (!host) {
      throw new AppError(ERROR_CODE.invalidArgument, `无效的端点地址：${baseUrl}`)
    }
    return { ok: true, endpoint, host, method: 'POST' }
  })

  handle(CHANNEL.llmTestConnectionStream, async (_e, baseUrl: string) => {
    if (typeof baseUrl !== 'string' || !baseUrl) {
      throw new AppError(ERROR_CODE.invalidArgument, '尚未配置 LLM 端点')
    }
    const endpoint = resolveChatEndpoint(baseUrl)
    const host = registerRuntimeHost(endpoint)
    if (!host) {
      throw new AppError(ERROR_CODE.invalidArgument, `无效的端点地址：${baseUrl}`)
    }
    return { ok: true, endpoint, host, streaming: true }
  })

  handle(CHANNEL.llmCallApi, async (_e, request: LlmCallRequest) => callLlm(request))

  /**
   * 流式调用：主进程逐块解析后**一次性返回全文**，同时把已经积累的文本
   * 放进返回值。真正的逐块推送需要新增推送通道（会动 PUSH_COUNT），
   * 而当前 UI 只在设置页做连通性验证，一次性返回已经够用。
   */
  handle(CHANNEL.llmCallApiStream, async (_e, request: LlmCallRequest) => {
    const deltas: string[] = []
    const result = await callLlmStream(request, (delta) => deltas.push(delta))
    return { ...result, chunks: deltas.length }
  })

  log.info('llm 通道已注册')
}
