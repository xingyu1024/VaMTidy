import {
  AppError,
  ERROR_CODE,
  type LlmCallRequest,
  type LlmCallResult,
  type LlmConfig
} from '@vamtidy/contracts'
import { assertHostAllowed, registerRuntimeHost } from '../../net/whitelist'

/**
 * LLM 调用 —— OpenAI 兼容的 `/chat/completions`。
 *
 * 为什么是这一个协议：原版 main 进程里 `chat/completions` 是唯一出现的 LLM
 * 路径串（`openai`/`anthropic`/`deepseek` 均 0 命中），且它是自建端点
 * （Ollama / LM Studio / vLLM / one-api）事实上的通用形状。
 *
 * 三条硬约束：
 * 1. **端点必须先登记**进运行时白名单（`registerRuntimeHost`）。这一步只能由
 *    用户显式配置 + 本函数触发，代码里没有硬编码厂商域名的路径；
 * 2. 方法固定 POST；协议允许 http（本地服务没有证书）；
 * 3. 超时 + 失败分类，不把网络错误包装成「模型没回答」。
 */

const DEFAULT_TIMEOUT_MS = 60_000
const DEFAULT_MAX_TOKENS = 1024
const DEFAULT_TEMPERATURE = 0.7

function requireConfig(
  config: LlmConfig | undefined
): Required<Pick<LlmConfig, 'baseUrl'>> & LlmConfig {
  if (!config?.baseUrl) {
    throw new AppError(
      ERROR_CODE.invalidArgument,
      '尚未配置 LLM 端点',
      '请在设置中填写 API 地址（例如 http://127.0.0.1:11434）；本仓不内置任何厂商'
    )
  }
  return config as Required<Pick<LlmConfig, 'baseUrl'>> & LlmConfig
}

/**
 * 把 `<baseUrl>` 规范化成 chat/completions 地址。
 *
 * 用户可能填 `http://127.0.0.1:11434`、`…​/v1`、或直接填完整的
 * `…/v1/chat/completions`。三种都要能工作，否则「配置不生效」会变成
 * 最难 debug 的那类问题。
 */
export function resolveChatEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed
  if (/\/v\d+$/i.test(trimmed)) return `${trimmed}/chat/completions`
  return `${trimmed}/v1/chat/completions`
}

function errorMessage(status: number, body: string): string {
  const snippet = body.trim().slice(0, 300)
  if (status === 401 || status === 403) return `鉴权失败（${status}）：请检查 API Key`
  if (status === 404) return `端点不存在（404）：请确认 baseUrl 是否含 /v1`
  if (status === 429) return '被限流（429）：请稍后重试'
  return `端点返回 ${status}${snippet ? `：${snippet}` : ''}`
}

interface ChatCompletionResponse {
  model?: string
  choices?: { message?: { content?: string } }[]
  usage?: { prompt_tokens?: number; completion_tokens?: number }
}

/** 非流式调用。 */
export async function callLlm(request: LlmCallRequest): Promise<LlmCallResult> {
  const config = requireConfig(request.config)
  const endpoint = resolveChatEndpoint(config.baseUrl)
  // 登记 → 校验：顺序不能反，否则自建端点永远过不了内置白名单
  registerRuntimeHost(endpoint)
  assertHostAllowed(endpoint, 'POST')

  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1000, request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  )
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: config.model ?? 'default',
        messages: request.messages,
        temperature: request.temperature ?? DEFAULT_TEMPERATURE,
        max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
        stream: false
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      throw new AppError(
        ERROR_CODE.networkFailed,
        errorMessage(response.status, await response.text().catch(() => ''))
      )
    }

    const payload = (await response.json()) as ChatCompletionResponse
    const content = payload.choices?.[0]?.message?.content ?? ''
    return {
      content,
      ...(payload.model ? { model: payload.model } : {}),
      ...(payload.usage
        ? {
            usage: {
              prompt: payload.usage.prompt_tokens ?? 0,
              completion: payload.usage.completion_tokens ?? 0
            }
          }
        : {})
    }
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as Error).name === 'AbortError') {
      throw new AppError(ERROR_CODE.networkFailed, 'LLM 请求超时')
    }
    throw new AppError(
      ERROR_CODE.networkFailed,
      `无法连接端点：${(error as Error).message}`,
      '请确认服务已启动、地址与端口正确'
    )
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * 流式调用。
 *
 * 用 SSE 逐行解析 `data: {...}`；`[DONE]` 结束。解析失败的行跳过而不是中断——
 * 自建端点的实现差异很大，宁可少一个增量块也不要整轮失败。
 */
export async function callLlmStream(
  request: LlmCallRequest,
  onChunk: (delta: string) => void
): Promise<LlmCallResult> {
  const config = requireConfig(request.config)
  const endpoint = resolveChatEndpoint(config.baseUrl)
  registerRuntimeHost(endpoint)
  assertHostAllowed(endpoint, 'POST')

  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    Math.max(1000, request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  )
  let full = ''
  let model: string | undefined

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'text/event-stream',
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {})
      },
      body: JSON.stringify({
        model: config.model ?? 'default',
        messages: request.messages,
        temperature: request.temperature ?? DEFAULT_TEMPERATURE,
        max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
        stream: true
      }),
      signal: controller.signal
    })

    if (!response.ok) {
      throw new AppError(
        ERROR_CODE.networkFailed,
        errorMessage(response.status, await response.text().catch(() => ''))
      )
    }
    if (!response.body) {
      throw new AppError(ERROR_CODE.networkFailed, '端点未返回可读流')
    }

    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() ?? ''
      for (const raw of lines) {
        const line = raw.trim()
        if (!line.startsWith('data:')) continue
        const data = line.slice(5).trim()
        if (data === '[DONE]') continue
        try {
          const parsed = JSON.parse(data) as ChatCompletionResponse & {
            choices?: { delta?: { content?: string } }[]
          }
          model ??= parsed.model
          const delta = parsed.choices?.[0]?.delta?.content ?? ''
          if (delta) {
            full += delta
            onChunk(delta)
          }
        } catch {
          // 单行解析失败跳过，不中断整轮
        }
      }
    }
    return { content: full, ...(model ? { model } : {}) }
  } catch (error) {
    if (error instanceof AppError) throw error
    if ((error as Error).name === 'AbortError') {
      throw new AppError(ERROR_CODE.networkFailed, 'LLM 流式请求超时')
    }
    throw new AppError(
      ERROR_CODE.networkFailed,
      `无法连接端点：${(error as Error).message}`,
      '请确认服务已启动、地址与端口正确'
    )
  } finally {
    clearTimeout(timeout)
  }
}
