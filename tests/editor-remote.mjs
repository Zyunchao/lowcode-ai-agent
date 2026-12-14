import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const requireDshGateway = createRequire(resolve(process.env.LOWCODE_DSH_SOURCE, 'packages/api/gateway/package.json'))
const WebSocket = requireDshGateway('ws')
const origin = process.env.LOWCODE_DSH_ORIGIN ?? 'http://127.0.0.1:3087'
const url = new URL('/api/remote.mux', origin.replace(/^http/, 'ws'))
const cookie = `lowcode_probe=${process.env.LOWCODE_EDITOR_TOKEN}`

function open(headers) {
  const socket = new WebSocket(url, { headers, handshakeTimeout: 3000 })
  const ready = new Promise((resolve, reject) => {
    socket.once('open', () => resolve(socket))
    socket.once('error', reject)
  })
  return ready
}

await assert.rejects(open({ cookie: 'lowcode_probe=invalid' }), /401/)
const socket = await open({ cookie })
try {
  const frames = []
  const deniedStreams = new Set(['denied', 'wrong-session'])
  const ended = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Remote response timed out')), 3000)
    socket.on('message', bytes => {
      const frame = JSON.parse(bytes)
      frames.push(frame)
      if (frame.type === 'error') deniedStreams.delete(frame.streamId)
      if (frame.streamId === 'editor' && frame.type === 'end' && deniedStreams.size === 0) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  socket.send(JSON.stringify({ type: 'open', streamId: 'denied', endpoint: 'session/list', payload: { args: { _request: {} } } }))
  socket.send(JSON.stringify({
    type: 'open', streamId: 'editor', endpoint: 'lowcode/editor',
    payload: { args: { binding: { sessionId: 'probe-session', appId: 'probe-app', pageId: 'probe-page', editorId: 'probe-editor' } } },
  }))
  socket.send(JSON.stringify({
    type: 'open', streamId: 'wrong-session', endpoint: 'lowcode/editor',
    payload: { args: { binding: { sessionId: 'other-session', appId: 'probe-app', pageId: 'probe-page', editorId: 'probe-editor' } } },
  }))
  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(JSON.stringify(frames))), 3000)
    socket.on('message', bytes => {
      const frame = JSON.parse(bytes)
      if (frame.streamId === 'editor' && frame.type === 'item') {
        clearTimeout(timer)
        resolve(frame.value)
      }
    })
  })
  assert.deepEqual(await ready, { type: 'ready' })
  socket.send(JSON.stringify({ type: 'end', streamId: 'editor' }))
  await ended
  assert.equal(frames.find(frame => frame.streamId === 'denied')?.error?.code, 'remote-access/denied')
  assert.equal(frames.find(frame => frame.streamId === 'wrong-session')?.error?.code, 'remote-access/denied')
  console.log('editor ready through authenticated non-owner Remote')
} finally {
  socket.close()
}
