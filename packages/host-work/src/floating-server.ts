/**
 * Local control channel for the desktop floating ball (macOS and Windows).
 *
 * The ball is an independent native process: it cannot call DSH services in
 * process, so it talks to this loopback-only HTTP endpoint with a per-boot
 * token. Commands land in a one-slot queue that the web client drains through
 * the authenticated `work/*` Remote namespace, which is the only layer that
 * owns navigation (`uiWorkspace.startSession`).
 */

import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { chmod, mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { Context } from '@deepseek-ai/cordis'

/** One menu choice the ball renders. */
export interface FloatingPreset {
  readonly key: 'standard' | 'work' | 'creative'
  readonly id: string
  readonly name: string
  /**
   * Present when no DSH preset row matched and the ball must start a plain
   * default-composition session by omitting `agentPreset` entirely. Only
   * `standard` uses this: DSH has no built-in standard preset, and the default
   * composition is what DSH's own "new session" button creates.
   */
  readonly default?: boolean
  /** Present when the DSH kernel refuses to activate this preset. */
  readonly broken?: string
}

/** A command waiting for the web client to pick it up. */
export interface FloatingCommand {
  /** Menu key the command came from; used for the client-side toast label. */
  readonly mode?: string
  readonly agentPreset?: string
  /** Text captured by the ball's screenshot-to-text action. */
  readonly prompt?: string
  /** Screenshot image captured by the ball, base64-encoded. */
  readonly imageName?: string
  readonly imageMime?: string
  readonly imageBase64?: string
  readonly issuedAt: number
}

/** Handshake payload written with mode 0600 next to the compiled helper. */
interface Handshake {
  readonly port: number
  readonly token: string
  readonly pid: number
  readonly platform: 'darwin' | 'win32'
}

const TOKEN_HEADER = 'x-dsh-token'
/** Screenshots arrive base64-encoded; 16 MiB covers a full-screen retina PNG. */
const MAX_BODY_BYTES = 16 * 1024 * 1024
const COMMAND_TTL_MS = 60_000
const MAX_PROMPT_CHARS = 20_000
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

/**
 * Preset identities we look for, in menu order. This bundle owns `work` and
 * `creative`; DSH core ships no standard preset, so an unmatched `standard`
 * menu entry is flagged `default` and starts a plain default-composition
 * session (omitting `agentPreset`), exactly like DSH's own new-session button.
 * Matching by id first, then by display name, means a renamed or relocated
 * preset still produces a usable button.
 */
const PRESET_MATCHERS: ReadonlyArray<{
  key: FloatingPreset['key']
  ids: readonly string[]
  names: readonly string[]
  /** Preset id used when nothing matched (never sent for `standard`). */
  fallback: string
  /** Chinese menu label used when nothing matched, so the ball never mixes
   * English preset ids into its Chinese menu. */
  fallbackName: string
}> = [
  { key: 'standard', ids: ['standard', 'default'], names: ['标准', '默认'], fallback: 'standard', fallbackName: '标准模式' },
  { key: 'work', ids: ['work'], names: ['工作'], fallback: 'work', fallbackName: '工作模式' },
  { key: 'creative', ids: ['creative', 'create'], names: ['创造', '创作'], fallback: 'creative', fallbackName: '创造模式' },
]

/** Directory holding the helper and the 0600 handshake file. */
export function floatingCacheDir(): string {
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'DSH Work', 'floating')
  }
  return join(homedir(), '.dsh', 'work', 'floating')
}

export function floatingSourcePath(): string {
  const name = process.platform === 'win32' ? 'floating-ball.ps1' : 'floating-ball.swift'
  return fileURLToPath(new URL(`../native/${name}`, import.meta.url))
}

export function floatingBinaryPath(): string {
  const name = process.platform === 'win32' ? 'floating-ball.ps1' : 'floating-ball'
  return join(floatingCacheDir(), name)
}

export function floatingHandshakePath(): string {
  return join(floatingCacheDir(), 'handshake.json')
}

function supportedPlatform(): boolean {
  return process.platform === 'darwin' || process.platform === 'win32'
}

function runFile(file: string, args: readonly string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (error) => {
      if (error) reject(error)
      else resolve()
    })
  })
}

/** Compile the Swift ball once; PowerShell is interpreted and needs no build. */
export async function ensureFloatingBinary(): Promise<string> {
  if (!supportedPlatform()) throw new Error('floating ball is only available on macOS and Windows')
  const source = floatingSourcePath()
  if (process.platform === 'win32') {
    if (!existsSync(source)) throw new Error(`floating ball source is missing: ${source}`)
    return source
  }
  const binary = floatingBinaryPath()
  if (!existsSync(source)) throw new Error(`floating ball source is missing from the package: ${source}`)
  if (existsSync(binary)) {
    const [sourceInfo, binaryInfo] = await Promise.all([stat(source), stat(binary)])
    if (binaryInfo.mtimeMs >= sourceInfo.mtimeMs && binaryInfo.size > 0) return binary
  }
  await mkdir(dirname(binary), { recursive: true })
  const staging = `${binary}.${process.pid}.tmp`
  try {
    await runFile('/usr/bin/xcrun', ['swiftc', '-O', source, '-o', staging], 180_000)
  } catch (error) {
    const detail = (error as { stderr?: string }).stderr?.trim()
    throw new Error(
      `failed to build the floating ball with swiftc${detail ? `: ${detail}` : ''}. Install the Xcode Command Line Tools and retry.`,
    )
  }
  await chmod(staging, 0o755)
  await rename(staging, binary)
  return binary
}

/** Turn the live preset roster into three stable menu keys. */
export function matchFloatingPresets(
  rows: ReadonlyArray<{ id: string; name?: string; broken?: string }>,
): FloatingPreset[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const used = new Set<string>()
  const result: FloatingPreset[] = []
  for (const matcher of PRESET_MATCHERS) {
    const exact = matcher.ids.map((id) => byId.get(id)).find((row) => row !== undefined && !used.has(row.id))
    const named = [...byId.values()].find(
      (row) =>
        !used.has(row.id) &&
        typeof row.name === 'string' &&
        matcher.names.some((part) => row.name?.includes(part)),
    )
    const row = exact ?? named
    // A broken preset keeps its slot but reports why, so the ball can disable
    // the item and /presets shows the activation failure for diagnosis. An
    // unmatched standard entry is not broken — it means "DSH default
    // composition", which always works.
    result.push({
      key: matcher.key,
      id: row?.id ?? matcher.fallback,
      name: row?.name ?? matcher.fallbackName,
      ...(matcher.key === 'standard' && row === undefined ? { default: true } : {}),
      ...(row?.broken === undefined ? {} : { broken: row.broken }),
    })
    if (row) used.add(row.id)
  }
  return result
}

function safeEqual(actual: string | undefined, expected: string): boolean {
  if (typeof actual !== 'string') return false
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function readBody(request: IncomingMessage): Promise<string> {
  let size = 0
  const chunks: Buffer[] = []
  for await (const chunk of request) {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
    size += part.length
    if (size > MAX_BODY_BYTES) throw new Error('payload too large')
    chunks.push(part)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function send(response: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  response.end(body)
}

/**
 * Owns the loopback server, the handshake file and the native helper process.
 * `setEnabled` is called when the user flips the preference in Work settings;
 * the control server stays up so the choice can be reversed without a restart.
 */
export class FloatingServer {
  private server?: Server
  private child?: ChildProcess
  private handshake?: Handshake
  private command?: FloatingCommand
  private disposed = false
  private enabled = false
  /** Per-boot counters, exposed on /health for field diagnosis. */
  private stats = {
    presets: 0,
    commands: 0,
    screenText: 0,
    images: 0,
    polls: 0,
    lastCommandAt: 0,
    clientBoot: 0,
    clientError: '',
  }

  /** Client reports its poller state here so a silent failure is visible. */
  report(error?: string): void {
    this.stats.clientBoot += 1
    this.stats.clientError = error ?? ''
  }

  /** Optional host screen reader; injected by the plugin when presence is on. */
  private screenText?: () => Promise<string>

  constructor(
    private readonly ctx: Context,
    screenText?: () => Promise<string>,
  ) {
    this.screenText = screenText
  }

  /** True when the native helper is actually on screen. */
  get running(): boolean {
    return this.child !== undefined && !this.disposed
  }

  /** True when the control endpoint is up (helper may be toggled off). */
  get available(): boolean {
    return this.server !== undefined && !this.disposed
  }

  async presets(): Promise<FloatingPreset[]> {
    const registry = this.ctx.get('agentPresets') as
      | {
          list(): Promise<ReadonlyArray<{ id: string; name?: string; broken?: string }>>
          resolve(id: string): Promise<{ id: string; broken?: string }>
        }
      | undefined
    let rows: ReadonlyArray<{ id: string; name?: string; broken?: string }> = []
    if (registry) {
      try {
        rows = await registry.list()
        // list() already carries a broken diagnostic when activation failed;
        // resolve() confirms id acceptance and surfaces the refusal reason for
        // ids that only fail at session creation time.
        rows = await Promise.all(
          rows.map(async (row) => {
            if (row.broken !== undefined) return row
            try {
              const resolved = await registry.resolve(row.id)
              return resolved.broken === undefined ? row : { ...row, broken: resolved.broken }
            } catch (cause) {
              return { ...row, broken: cause instanceof Error ? cause.message : String(cause) }
            }
          }),
        )
      } catch {
        // A broken registry must not take the ball down; ids remain usable.
      }
    }
    return matchFloatingPresets(rows)
  }

  /** Client-side drain. Stale commands are dropped so a missed poll cannot fire later. */
  takeCommand(): FloatingCommand | undefined {
    this.stats.polls += 1
    const command = this.command
    this.command = undefined
    if (command === undefined || Date.now() - command.issuedAt > COMMAND_TTL_MS) return undefined
    return command
  }

  /** Start the control server. `enabled` comes from the durable preference. */
  async start(enabled: boolean, options: { skipHelper?: boolean } = {}): Promise<void> {
    if (this.disposed || !supportedPlatform() || this.server) return
    const token = randomBytes(32).toString('hex')
    const server = createServer((request, response) => {
      void this.handle(request, response, token)
    })
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      // Port 0 lets the OS pick a free one, so two DSH profiles can coexist.
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        resolve()
      })
    })
    const address = server.address()
    if (address === null || typeof address === 'string') {
      server.close()
      throw new Error('floating ball server has no TCP address')
    }
    // A background control endpoint must never keep a headless process alive.
    server.unref()
    this.server = server
    this.handshake = {
      port: address.port,
      token,
      pid: process.pid,
      platform: process.platform as 'darwin' | 'win32',
    }

    try {
      await mkdir(floatingCacheDir(), { recursive: true })
      await writeFile(floatingHandshakePath(), `${JSON.stringify(this.handshake)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      if (process.platform !== 'win32') await chmod(floatingHandshakePath(), 0o600)
    } catch (error) {
      this.dispose()
      throw error
    }

    this.enabled = enabled
    if (enabled && options.skipHelper !== true) void this.startHelper()
  }

  /** Flip the preference at runtime without restarting DSH. */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.disposed || !this.server) return
    this.enabled = enabled
    if (!enabled) {
      this.stopHelper()
      return
    }
    if (!this.child) void this.startHelper()
  }

  isEnabled(): boolean {
    return this.enabled && !this.disposed
  }

  private async startHelper(): Promise<void> {
    if (!this.enabled || this.disposed || this.child || !supportedPlatform()) return
    try {
      const binary = await ensureFloatingBinary()
      if (!this.enabled || this.disposed || this.child) return
      const isWindows = process.platform === 'win32'
      const file = isWindows ? 'powershell.exe' : binary
      const args = isWindows ? ['-NoProfile', '-STA', '-File', binary] : []
      this.child = spawn(file, args, {
        stdio: 'ignore',
        env: process.env,
        windowsHide: isWindows,
      })
      const child = this.child
      child.once('error', (error) => {
        this.ctx.logger.warn(`floating ball process error: ${error.message}`)
        if (this.child === child) this.child = undefined
      })
      child.once('exit', (code, signal) => {
        if (this.child !== child) return
        this.child = undefined
        // A clean exit (the ball's own "quit" menu) or a signal we sent
        // (settings toggle / dispose) is intentional. A crash is not: bring
        // it back so a helper failure never leaves the user without a ball.
        if (this.disposed || !this.enabled) return
        if (signal !== null || code === 0) return
        this.ctx.logger.warn(`floating ball exited unexpectedly (${code}), restarting`)
        setTimeout(() => void this.startHelper(), 1_500).unref?.()
      })
    } catch (error) {
      this.ctx.logger.warn(
        `floating ball unavailable: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }

  private stopHelper(): void {
    const child = this.child
    this.child = undefined
    child?.kill('SIGTERM')
  }

  private async handle(
    request: IncomingMessage,
    response: ServerResponse,
    token: string,
  ): Promise<void> {
    const path = (request.url ?? '').split('?')[0]
    try {
      if (path === '/health' && request.method === 'GET') {
        send(response, 200, {
          ok: true,
          pid: process.pid,
          enabled: this.enabled,
          stats: { ...this.stats },
        })
        return
      }
      const presented = request.headers[TOKEN_HEADER]
      if (!safeEqual(Array.isArray(presented) ? presented[0] : presented, token)) {
        send(response, 401, { error: 'unauthorized' })
        return
      }
      if (path === '/presets' && request.method === 'GET') {
        this.stats.presets += 1
        send(response, 200, { presets: await this.presets() })
        return
      }
      if (path === '/screen-text' && request.method === 'GET') {
        // Reuse the existing OCR path instead of shipping a second stack into
        // the native ball. Failure is a normal state (no screen permission).
        try {
          this.stats.screenText += 1
          const text = this.screenText ? await this.screenText() : ''
          send(response, 200, { text: text.slice(0, 20_000) })
        } catch (error) {
          send(response, 200, {
            text: '',
            error: error instanceof Error ? error.message : String(error),
          })
        }
        return
      }
      if (path === '/command' && request.method === 'POST') {
        const parsed: unknown = JSON.parse(await readBody(request))
        const payload = parsed as {
          agentPreset?: unknown
          prompt?: unknown
          imageName?: unknown
          imageMime?: unknown
          imageBase64?: unknown
        }
        const preset = payload?.agentPreset
        const prompt = payload?.prompt
        const name = payload?.imageName
        const mime = payload?.imageMime
        const base64 = payload?.imageBase64
        if (preset !== undefined && typeof preset !== 'string') {
          send(response, 400, { error: 'agentPreset must be a string' })
          return
        }
        if (prompt !== undefined && typeof prompt !== 'string') {
          send(response, 400, { error: 'prompt must be a string' })
          return
        }
        const hasImage = typeof base64 === 'string' && base64.length > 0
        if (hasImage && (typeof name !== 'string' || typeof mime !== 'string')) {
          send(response, 400, { error: 'image requires imageName and imageMime' })
          return
        }
        if (hasImage && !/^image\//.test(mime as string)) {
          send(response, 400, { error: 'imageMime must be an image type' })
          return
        }
        if (hasImage && Buffer.from(base64 as string, 'base64').length > MAX_IMAGE_BYTES) {
          send(response, 413, { error: 'image too large' })
          return
        }
        const allowed = (await this.presets()).map((row) => row.id)
        if (typeof preset === 'string' && !allowed.includes(preset)) {
          send(response, 400, { error: 'unknown agentPreset' })
          return
        }
        this.command = {
          ...(preset ? { agentPreset: preset } : {}),
          ...(typeof prompt === 'string' && prompt.trim() ? { prompt: prompt.slice(0, MAX_PROMPT_CHARS) } : {}),
          ...(hasImage
            ? { imageName: name as string, imageMime: mime as string, imageBase64: base64 as string }
            : {}),
          issuedAt: Date.now(),
        }
        this.stats.commands += 1
        if (hasImage) this.stats.images += 1
        this.stats.lastCommandAt = this.command.issuedAt
        send(response, 200, { queued: true })
        return
      }
      send(response, 404, { error: 'not found' })
    } catch (error) {
      send(response, 500, { error: error instanceof Error ? error.message : String(error) })
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.enabled = false
    this.stopHelper()
    this.server?.close()
    this.server = undefined
    this.command = undefined
    const handshake = this.handshake
    this.handshake = undefined
    if (!handshake) return
    // Synchronous so a second profile starting immediately cannot observe a
    // stale handshake file or have its new one deleted by this disposal.
    try {
      if (readFileSync(floatingHandshakePath(), 'utf8').trim() === JSON.stringify(handshake)) {
        unlinkSync(floatingHandshakePath())
      }
    } catch {
      // Already gone, or replaced by another profile: nothing to clean up.
    }
  }
}
