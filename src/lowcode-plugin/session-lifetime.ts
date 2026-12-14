import { randomUUID } from 'node:crypto'
import { readdir, readFile, rm } from 'node:fs/promises'
import { basename, dirname, relative, resolve, sep } from 'node:path'

type AgentHandle = { dispose(): Promise<void> }

/**
 * 管理低码插件自己的临时 dsh 会话。断开宽限期结束后先关闭写句柄，再清理 JSONL 会话目录。
 * @param ctx - 已装配 Agent、预设和 JSONL 持久化的 dsh 上下文。
 * @param directory - 低码平台会话绑定目录。
 * @param installModelSelection - dsh 的模型选择安装入口。
 */
export async function createSessionLifetime(
  ctx: any,
  directory: string,
  installModelSelection: (agentCtx: any) => void,
) {
  const graceMs = Number(process.env.LOWCODE_SESSION_GRACE_MS ?? 10 * 60 * 1000)
  if (!Number.isInteger(graceMs) || graceMs <= 0 || graceMs > 2 ** 31 - 1)
    throw Error('LOWCODE_SESSION_GRACE_MS must be between 1 and 2147483647')
  const sessionRoot = resolve(process.env.DSH_HOME!, 'sessions')
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const owners = new Map<string, Promise<AgentHandle>>()
  const expiring = new Set<string>()
  const defaults = ctx.agentDefaultModel
  const agentOptions = {
    get provider() { return defaults.currentSelection().provider },
    get model() { return defaults.currentSelection().model },
    get reasoningEffort() { return defaults.currentSelection().reasoningEffort },
  }
  const agentPreset = 'standard'
  const setup = async (agentCtx: any) => {
    installModelSelection(agentCtx)
    await ctx.agentPresets.mount(agentCtx, agentPreset)
  }

  function attach(sessionId: string) {
    clearTimeout(timers.get(sessionId))
    timers.delete(sessionId)
  }

  async function expire(sessionId: string) {
    timers.delete(sessionId)
    expiring.add(sessionId)
    try {
      const owner = await owners.get(sessionId)
      await owner?.dispose()
      owners.delete(sessionId)
      if (ctx.agents.get(sessionId)) throw Error('Temporary session still has an active writer')
      const location = (await ctx.sessionPersistence.stat(sessionId))?.location
      if (location) {
        const sessionDirectory = dirname(location.path)
        const parts = relative(sessionRoot, sessionDirectory).split(sep)
        if (location.kind !== 'jsonl' || parts.length !== 2 || parts[0] === '..'
          || basename(sessionDirectory) !== sessionId)
          throw Error('Unexpected temporary session location')
        await rm(sessionDirectory, { recursive: true, force: true })
      }
      await rm(resolve(directory, sessionId + '.json'), { force: true })
      return true
    } catch (error) {
      console.warn('Failed to clean up temporary lowcode session', sessionId, error)
      return false
    } finally {
      expiring.delete(sessionId)
    }
  }

  function schedule(sessionId: string, onExpired?: () => void) {
    attach(sessionId)
    const timer = setTimeout(async () => {
      if (await expire(sessionId)) onExpired?.()
      else schedule(sessionId, onExpired)
    }, graceMs)
    timer.unref()
    timers.set(sessionId, timer)
  }

  // 重启后给原标签页新的重连窗口。只处理本功能创建的临时绑定。
  for (const entry of await readdir(directory)) {
    if (!/^session-[a-zA-Z0-9-]+\.json$/.test(entry)) continue
    const binding = await readFile(resolve(directory, entry), 'utf8').then(JSON.parse).catch(() => undefined)
    if (binding?.temporary === true) schedule(entry.slice(0, -5))
  }
  ctx.effect(() => () => {
    for (const timer of timers.values()) clearTimeout(timer)
  }, 'lowcode temporary session cleanup')

  return {
    attach,
    schedule,
    expiring: (sessionId: string) => expiring.has(sessionId),
    async create() {
      const sessionId = 'session-' + randomUUID()
      const owner = ctx.agents.create({
        sessionId, agentOptions, setup,
        meta: { cwd: process.cwd(), agentPreset },
      }) as Promise<AgentHandle>
      owners.set(sessionId, owner)
      try {
        await owner
        schedule(sessionId)
        return sessionId
      } catch (error) {
        owners.delete(sessionId)
        schedule(sessionId)
        throw error
      }
    },
    async resume(sessionId: string) {
      if (owners.has(sessionId)) return owners.get(sessionId)
      const owner = ctx.agents.resume({ resumeSessionId: sessionId, agentOptions, setup }) as Promise<AgentHandle>
      owners.set(sessionId, owner)
      try {
        return await owner
      } catch (error) {
        owners.delete(sessionId)
        throw error
      }
    },
  }
}
