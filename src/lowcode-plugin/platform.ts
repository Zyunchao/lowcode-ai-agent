import type { CanvasTarget } from '../canvas-contract.ts'

export interface PlatformUser {
  userId: string
  instituId: string
}

export type PlatformSession = CanvasTarget & PlatformUser

/**
 * 按编辑器当前目标解析平台标识；业务 pageId 与引擎节点 ID 分开。
 * @param input - 浏览器提交的页面身份。
 */
export function parseTarget(input: unknown): CanvasTarget | undefined {
  if (!input || typeof input !== 'object') return
  const { appId, version, pageId, profile } = input as Record<string, unknown>
  if (typeof appId !== 'string' || !appId.trim() || typeof version !== 'string' || !version.trim()
      || typeof pageId !== 'string' || !pageId.trim() || profile !== 'PC') return
  return { appId, version, pageId, profile }
}

/**
 * 从平台现有登录接口核实会话主体，应用和页面只用于绑定在线编辑器。
 * @param baseUrl - 部署提供的平台 API 根地址。
 * @param authorization - 当前用户的平台 Bearer 凭据。
 * @param signal - 本次平台校验的截止信号。
 */
export async function authenticatePlatformUser(baseUrl: URL, authorization: string, signal: AbortSignal): Promise<PlatformUser | undefined> {
  const url = new URL('/kinso-auth-webmvc-login-server/info/userInfo', baseUrl)
  const response = await fetch(url, { headers: { authorization }, redirect: 'error', signal })
  if (response.status === 401 || response.status === 403) return
  if (!response.ok) throw Error('Platform sign-in verification failed')
  const result = await response.json()
  const { userId, instituId } = result?.success === true ? result.data?.account ?? {} : {}
  if (typeof userId !== 'string' || !userId.trim() || typeof instituId !== 'string' || !instituId.trim()) return
  return { userId, instituId }
}
