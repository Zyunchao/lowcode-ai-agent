import { fileURLToPath } from 'node:url'

process.env.DSH_HOME ||= fileURLToPath(new URL('../.data', import.meta.url))

const args = process.argv.slice(2)
const delimiter = args.indexOf('--')
const launcherArgs = delimiter === -1 ? args : args.slice(0, delimiter)
// 自定义模型测试通过额外的 dsh patch 运行，不要求生产 DeepSeek 凭据。
const customPatch = launcherArgs.filter(arg => arg === '--patch' || arg.startsWith('--patch=')).length > 1
const missing = [
  !process.env.LOWCODE_PLATFORM_URL?.trim() && 'LOWCODE_PLATFORM_URL',
  !customPatch && !process.env.DEEPSEEK_API_KEY?.trim() && 'DEEPSEEK_API_KEY',
].filter(Boolean)
if (missing.length) {
  console.error(`lowcode-ai-agent 缺少 ${missing.join('、')}。请在项目根的 .env 或 .env.local 中配置（可参考 .env.example），也可由调用环境注入。`)
  process.exit(1)
}
