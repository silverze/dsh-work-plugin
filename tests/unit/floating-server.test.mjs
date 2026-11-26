import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'

import {
  FloatingServer,
  ensureFloatingBinary,
  floatingBinaryPath,
  floatingHandshakePath,
  floatingSourcePath,
  matchFloatingPresets,
} from '../../packages/host-work/lib/index.js'

const logger = { warn() {} }
const ctx = {
  get() { return undefined },
  logger,
}

function platformSkip(t) {
  if (process.platform !== 'darwin' && process.platform !== 'win32') {
    t.skip('floating ball is available on macOS and Windows only')
    return true
  }
  return false
}

test('matchFloatingPresets resolves ids in menu order', () => {
  const rows = [
    { id: 'work', name: '工作模式' },
    { id: 'creative', name: '创造模式' },
    { id: 'standard', name: '标准模式' },
  ]
  assert.deepEqual(matchFloatingPresets(rows), [
    { key: 'standard', id: 'standard', name: '标准模式' },
    { key: 'work', id: 'work', name: '工作模式' },
    { key: 'creative', id: 'creative', name: '创造模式' },
  ])
})

test('matchFloatingPresets falls back to names and carries broken diagnostics', () => {
  const rows = [
    { id: 'p1', name: '创造', broken: 'bad plugin' },
    { id: 'p2', name: '创作助手' },
    { id: 'p3', name: '默认' },
    { id: 'p4', name: '工作' },
  ]
  assert.deepEqual(matchFloatingPresets(rows), [
    { key: 'standard', id: 'p3', name: '默认' },
    { key: 'work', id: 'p4', name: '工作' },
    // A broken row keeps its menu slot and reports why, so the ball can
    // disable the item instead of clicking into a dead end.
    { key: 'creative', id: 'p1', name: '创造', broken: 'bad plugin' },
  ])
})

test('matchFloatingPresets keeps canonical ids when DSH has no roster', () => {
  // An unmatched standard entry is not broken: it means "start a plain
  // default-composition session" (the ball omits agentPreset). Unmatched
  // display names stay Chinese so the menu never mixes English preset ids.
  assert.deepEqual(matchFloatingPresets([]), [
    { key: 'standard', id: 'standard', name: '标准模式', default: true },
    { key: 'work', id: 'work', name: '工作模式' },
    { key: 'creative', id: 'creative', name: '创造模式' },
  ])
})

test('matchFloatingPresets marks standard default only when no row matched', () => {
  const rows = [{ id: 'standard', name: '标准模式' }]
  const presets = matchFloatingPresets(rows)
  assert.equal(presets[0].default, undefined)
  assert.equal(presets[0].id, 'standard')
})

test('helper path follows the host platform', () => {
  const suffix = process.platform === 'win32' ? 'floating-ball.ps1' : 'floating-ball.swift'
  assert.ok(floatingSourcePath().endsWith(suffix))
  assert.match(floatingHandshakePath(), /handshake\.json$/)
  assert.match(readFileSync(floatingSourcePath(), 'utf8'), /打开对话（新会话）|newSession/)
  if (process.platform === 'darwin') assert.match(floatingBinaryPath(), /floating-ball$/)
})

test('takeCommand drains once, carries prompt and drops stale commands', () => {
  const server = new FloatingServer(ctx)
  assert.equal(server.takeCommand(), undefined)
  const issuedAt = Date.now()
  server.command = { agentPreset: 'work', prompt: '屏幕文字', issuedAt }
  assert.deepEqual(server.takeCommand(), {
    agentPreset: 'work',
    prompt: '屏幕文字',
    issuedAt,
  })
  assert.equal(server.takeCommand(), undefined)
  server.command = { agentPreset: 'work', issuedAt: Date.now() - 120_000 }
  assert.equal(server.takeCommand(), undefined)
  server.dispose()
})

test('server boots loopback, authenticates and queues preset + prompt commands', async (t) => {
  if (platformSkip(t)) return
  const server = new FloatingServer(ctx, async () => '示例屏幕文字')
  try {
    await server.start(true, { skipHelper: true })
  } catch (error) {
    t.skip(`native helper unavailable: ${error.message}`)
    return
  }
  t.after(() => server.dispose())

  const handshake = JSON.parse(readFileSync(floatingHandshakePath(), 'utf8'))
  assert.match(handshake.token, /^[0-9a-f]{64}$/)
  assert.equal(handshake.pid, process.pid)
  assert.equal(handshake.platform, process.platform)
  if (process.platform !== 'win32') {
    assert.equal(statSync(floatingHandshakePath()).mode & 0o777, 0o600)
  }

  const base = `http://127.0.0.1:${handshake.port}`
  const health = await fetch(`${base}/health`)
  assert.equal(health.status, 200)
  const healthBody = await health.json()
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.pid, process.pid)
  assert.equal(healthBody.enabled, true)
  assert.equal(typeof healthBody.stats.polls, 'number')

  assert.equal((await fetch(`${base}/presets`)).status, 401)

  const headers = { 'x-dsh-token': handshake.token }
  const presets = await fetch(`${base}/presets`, { headers })
  assert.equal(presets.status, 200)
  assert.deepEqual(
    (await presets.json()).presets.map((row) => row.key),
    ['standard', 'work', 'creative'],
  )

  const screen = await fetch(`${base}/screen-text`, { headers })
  assert.equal((await screen.json()).text, '示例屏幕文字')

  const queued = await fetch(`${base}/command`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ agentPreset: 'work', prompt: '带上下文' }),
  })
  assert.equal(queued.status, 200)
  const command = server.takeCommand()
  assert.equal(command.agentPreset, 'work')
  assert.equal(command.prompt, '带上下文')

  const invalid = await fetch(`${base}/command`, {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ agentPreset: 'nope' }),
  })
  assert.equal(invalid.status, 400)
})

test('server queues screenshot commands and rejects bad images', async (t) => {
  if (platformSkip(t)) return
  const server = new FloatingServer(ctx)
  try {
    await server.start(true, { skipHelper: true })
  } catch (error) {
    t.skip(`native helper unavailable: ${error.message}`)
    return
  }
  t.after(() => server.dispose())

  const handshake = JSON.parse(readFileSync(floatingHandshakePath(), 'utf8'))
  const base = `http://127.0.0.1:${handshake.port}`
  const headers = { 'x-dsh-token': handshake.token, 'content-type': 'application/json' }

  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')
  const queued = await fetch(`${base}/command`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ imageName: 'shot.png', imageMime: 'image/png', imageBase64: png }),
  })
  assert.equal(queued.status, 200)
  const command = server.takeCommand()
  assert.equal(command.imageName, 'shot.png')
  assert.equal(command.imageMime, 'image/png')
  assert.equal(command.imageBase64, png)

  const missingName = await fetch(`${base}/command`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ imageMime: 'image/png', imageBase64: png }),
  })
  assert.equal(missingName.status, 400)

  const badMime = await fetch(`${base}/command`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ imageName: 'a.txt', imageMime: 'text/plain', imageBase64: png }),
  })
  assert.equal(badMime.status, 400)
})

test('setEnabled toggles without restarting the control server', async (t) => {
  if (platformSkip(t)) return
  const server = new FloatingServer(ctx)
  try {
    await server.start(true, { skipHelper: true })
  } catch (error) {
    t.skip(`native helper unavailable: ${error.message}`)
    return
  }
  t.after(() => server.dispose())

  assert.equal(server.isEnabled(), true)
  await server.setEnabled(false)
  assert.equal(server.isEnabled(), false)
  assert.equal(server.running, false)
  assert.equal(server.available, true)
  await server.setEnabled(true)
  assert.equal(server.isEnabled(), true)
})

test('floating ball can be disabled at boot with no helper', async (t) => {
  if (platformSkip(t)) return
  const server = new FloatingServer(ctx)
  try {
    await server.start(false, { skipHelper: true })
  } catch (error) {
    t.skip(`native helper unavailable: ${error.message}`)
    return
  }
  t.after(() => server.dispose())
  assert.equal(server.running, false)
  assert.equal(server.available, true)
})

test('ensureFloatingBinary is refused on unsupported platforms', async () => {
  if (process.platform === 'darwin' || process.platform === 'win32') return
  await assert.rejects(() => ensureFloatingBinary(), /macOS and Windows/)
})

test('FloatingServer never starts twice', async (t) => {
  if (platformSkip(t)) return
  const server = new FloatingServer(ctx)
  try {
    await server.start(false, { skipHelper: true })
  } catch (error) {
    t.skip(`native helper unavailable: ${error.message}`)
    return
  }
  t.after(() => server.dispose())
  assert.equal(server.available, true)
  await server.start(true, { skipHelper: true })
  assert.equal(server.isEnabled(), false)
})

test('preset patches keep required tool configs that DSH validates at activation', () => {
  // dsh-tool-todo requires allowParallelInProgress; a missing value only
  // surfaces as a broken preset in /presets after boot, so guard it here.
  for (const name of ['work', 'creative']) {
    const text = readFileSync(new URL(`../../packages/bundle/presets/${name}.patch.yml`, import.meta.url), 'utf8')
    if (text.includes("name: '@deepseek-ai/dsh-tool-todo'")) {
      assert.match(text, /allowParallelInProgress:/, `${name}.patch.yml tool-todo misses allowParallelInProgress`)
    }
  }
})
