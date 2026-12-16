import { designAdds } from './design-add-fixture.mjs'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createPlatformFixture } from './platform-fixture.mjs'

const scenario = process.argv[2]
if (!Object.hasOwn(designAdds, scenario ?? '') && !['siblings', 'multi', 'ordinary-add', 'init-current', 'reload-single', 'reload-sequence', 'capabilities', 'direct-write', 'add-design-consult', 'write', 'consult', 'adjust', 'disconnect', 'stop', 'clarify', 'single-card', 'bind-method', 'bind-method-consult', 'compose', 'compose-consult', 'state', 'state-consult', 'mount-card', 'mount-cancel', 'mount-consult', 'card-summary-mismatch', 'consult-read-only', 'payload-text', 'payload-fixed', 'page-context-browser', 'set-state', 'set-state-consult', 'set-design-object', 'set-design-dataset', 'set-design-consult'].includes(scenario)) throw Error('Pass write, consult, adjust, disconnect, stop, clarify, single-card, compose, compose-consult, state, state-consult, mount-card, mount-cancel, mount-consult, card-summary-mismatch, consult-read-only, payload-text, payload-fixed, page-context-browser, set-state, set-state-consult, set-design-object, set-design-dataset or set-design-consult')
const project = fileURLToPath(new URL('..', import.meta.url))
const home = process.env.PLAN35_SESSION_HOME ?? await mkdtemp(resolve(tmpdir(), 'plan35-combined-'))
await mkdir(home, { recursive: true })
const port = process.env.LOWCODE_SMOKE_PORT ?? '3109'
const platform = createPlatformFixture()
platform.listen(0, '127.0.0.1')
await once(platform, 'listening')
const host = spawn('bash', [resolve(project, 'start.sh'), '--patch', resolve(project, 'tests/service-fixture.patch.yml'),
  '--', '--host', '127.0.0.1', '--port', port, '--no-open'], {
  env: { ...process.env, DSH_HOME: home,
    LOWCODE_PLATFORM_URL: `http://127.0.0.1:${platform.address().port}`, LOWCODE_COMBINED_FIXTURE: scenario },
  stdio: 'inherit',
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { host.kill('SIGTERM') })
try {
  const [code] = await once(host, 'exit')
  process.exitCode = code ?? 0
} finally {
  platform.close()
  if (!process.env.PLAN35_SESSION_HOME) await rm(home, { recursive: true, force: true })
}
