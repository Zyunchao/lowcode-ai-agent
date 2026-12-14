import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const project = fileURLToPath(new URL('../..', import.meta.url))
const dsh = resolve(process.env.LOWCODE_DSH_SOURCE ?? resolve(project, '../deepseek-harness'))
const commit = execFileSync('git', ['-C', dsh, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
if (commit !== '841f76d3c51966375ebed9b25512ebce4ac02079') throw Error('Unexpected dsh source revision for browser client')
const requireDsh = createRequire(resolve(dsh, 'apps/web/package.json'))
const ts = requireDsh('typescript')
const paths = ts.readConfigFile(resolve(dsh, 'tsconfig.base.json'), ts.sys.readFile).config.compilerOptions.paths
const alias = (name, file) => ({ find: new RegExp('^' + name.replaceAll('.', '\\.') + '$'), replacement: resolve(dsh, file) })

export default {
  resolve: { alias: [
    alias('@deepseek-ai/dsh-client-connection/client', 'packages/client/connection/src/client/index.ts'),
    alias('@deepseek-ai/dsh-api-gateway-stream', 'packages/api/gateway/src/client/stream-client.ts'),
    ...Object.entries(paths).filter(([name]) => !name.includes('*')).map(([name, [file]]) => alias(name, file)),
  ] },
  build: {
    target: 'es2022',
    lib: { entry: resolve(project, 'src/browser/client.ts'), formats: ['es'], fileName: () => 'browser-client.js' },
    outDir: resolve(project, 'dist'),
  },
}
