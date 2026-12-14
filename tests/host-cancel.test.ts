import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dispatchEditorCall, type Pending } from '../src/dispatch-editor.ts'
import type { EditorDownlink } from '../src/stage-a.ts'

test('Host signal sends cancel before browser settlement and preserves the original ID', async () => {
  const frames: EditorDownlink[] = []
  const signal = new AbortController()
  const editor = { signal: new AbortController().signal, send: (frame: EditorDownlink) => frames.push(frame) }
  const pending = new Map<string, Pending>()
  const call = { type: 'call', callId: 'host-first', operation: 'insert-button', parentId: 'root' } as const
  const result = dispatchEditorCall(new Map([['session', editor]]), pending, 'session', call, signal.signal)
  const rejected = assert.rejects(result, { name: 'AbortError' })
  signal.abort()
  assert.deepEqual(frames, [call, { type: 'cancel', callId: call.callId }])
  assert.equal(pending.get(call.callId)?.editor, editor)
  pending.get(call.callId)!.settle({ type: 'result', callId: call.callId, operation: 'insert-button', nodeId: 'fixture-node' })
  await rejected
  assert.equal(pending.size, 0)
})
