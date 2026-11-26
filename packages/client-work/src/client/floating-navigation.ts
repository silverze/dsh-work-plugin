/**
 * Drains commands queued by the desktop floating ball.
 *
 * The ball lives outside the webview and cannot navigate DSH itself. It drops
 * a command into the host's one-slot queue; this client polls that queue and
 * drives the native session APIs:
 *
 * - preset/text commands go through `uiWorkspace.startSession`, the same path
 *   as the built-in "new session" shortcut, so the preset picker's own
 *   composition rules still apply;
 * - screenshot commands build a browser `File` and stage it with the
 *   conversation service's attachment registry, so the image lands in the new
 *   session's composer exactly like a manual drag-and-drop.
 *
 * Polling must keep running while DSH is in the background — that is the whole
 * point of a desktop ball. Background tabs throttle timers to ~1 s, so the
 * interval stays short enough to feel instant without gating on visibility.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

import { callRemote } from './rpc.js'

interface CommandResult {
  readonly command?: {
    readonly mode?: string
    readonly agentPreset?: string
    readonly prompt?: string
    readonly imageName?: string
    readonly imageMime?: string
    readonly imageBase64?: string
    readonly issuedAt: number
  }
}

interface WorkspaceHandle {
  startSession(workspaceId?: string, options?: { agentPreset?: string; prompt?: string }): void
  openSession(target: string): void
}

/** Structural faces of DSH client services the ball navigation needs. */
interface SessionsHandle {
  readonly list: {
    readonly getSnapshot: () => { byId: Record<string, { updatedAt?: number } | undefined> }
  }
  create(options?: { workspaceId?: string; agentPreset?: string }): Promise<string>
  retain(
    target: string,
    options: { source: string },
  ): { ready?: Promise<void>; release(): void }
  scope(id: string): unknown
}

interface WorkspacesHandle {
  readonly list: {
    readonly getSnapshot: () => {
      readonly items: ReadonlyArray<{
        readonly workspaceId: string
        readonly sessionIds: readonly string[]
        readonly createdAt?: string
      }>
    }
  }
}

interface DraftAttachment {
  readonly id: string
}

interface ConversationHandle {
  readonly input: { for(actx: unknown): SessionInputHandle }
  createDrafts(
    sessionId: string,
    files: readonly File[],
    uploadImages: boolean,
  ): readonly DraftAttachment[]
  releaseDraftAttachments(drafts: readonly DraftAttachment[]): void
}

interface SessionInputHandle {
  setDraft(text: string): void
  addAttachments(ids: readonly string[]): boolean
}

const FOREGROUND_MS = 500
const BACKGROUND_MS = 1_000

const MODE_LABELS: Readonly<Record<string, string>> = {
  standard: '标准模式',
  work: '工作模式',
  creative: '创造模式',
}

/** Most recently used workspace, mirroring `recentWorkspace` in ui-workspace. */
function recentWorkspaceId(
  workspaces: WorkspacesHandle | undefined,
  sessions: SessionsHandle | undefined,
): string | undefined {
  if (!workspaces || !sessions) return undefined
  const items = workspaces.list.getSnapshot().items
  const byId = sessions.list.getSnapshot().byId
  let selected: string | undefined
  let selectedTime = Number.NEGATIVE_INFINITY
  for (const workspace of items) {
    let latest = Number.NEGATIVE_INFINITY
    for (const sessionId of workspace.sessionIds) {
      const session = byId[sessionId]
      if (session?.updatedAt !== undefined) latest = Math.max(latest, session.updatedAt)
    }
    if (latest === Number.NEGATIVE_INFINITY && workspace.createdAt !== undefined) {
      latest = Date.parse(workspace.createdAt)
    }
    if (selected === undefined || latest > selectedTime) {
      selected = workspace.workspaceId
      selectedTime = latest
    }
  }
  return selected
}

function decodeBase64(base64: string): ArrayBuffer {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index)
  return bytes.buffer as ArrayBuffer
}

/** Returns a disposer for `ctx.effect`. */
export function startFloatingNavigation(
  ctx: ClientContext,
  notify?: (text: string, success?: boolean) => void,
): () => void {
  const workspace = ctx.get('uiWorkspace') as WorkspaceHandle | undefined
  const sessions = ctx.get('sessions') as SessionsHandle | undefined
  const workspaces = ctx.get('workspaces') as WorkspacesHandle | undefined
  // `conversation` must be resolved per command, not at boot: the conversation
  // service may start after this plugin applies, and a boot-time capture would
  // cache `undefined` for the lifetime of the poller (observed as
  // "conversation service unavailable" on every screenshot command).
  if (!workspace) {
    void callRemote(ctx, 'work/floatingReport', { error: 'no uiWorkspace service' }, 5_000).catch(
      () => undefined,
    )
    return () => undefined
  }

  let stopped = false
  let busy = false
  let reported = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const report = (error?: string): void => {
    if (reported) return
    reported = true
    void callRemote(ctx, 'work/floatingReport', { ...(error ? { error } : {}) }, 5_000).catch(() => undefined)
  }
  report()

  /** Command failures repeat by design: every failed click must be visible. */
  const reportError = (where: string, cause: unknown): void => {
    const message = cause instanceof Error ? cause.message : String(cause)
    void callRemote(ctx, 'work/floatingReport', { error: `${where}: ${message}` }, 5_000).catch(
      () => undefined,
    )
  }

  /**
   * Screenshot command: create the session ourselves so the image can be
   * staged in the draft before the session opens, then reveal it.
   */
  const openWithImage = async (command: NonNullable<CommandResult['command']>): Promise<void> => {
    const { agentPreset, prompt, imageName, imageMime, imageBase64 } = command
    const conversation = ctx.get('conversation') as ConversationHandle | undefined
    if (!sessions || !conversation || !imageBase64) {
      reportError('screenshot', sessions ? 'conversation service unavailable' : 'sessions service unavailable')
      return
    }
    const workspaceId = recentWorkspaceId(workspaces, sessions)
    const sessionId = await sessions.create({
      ...(workspaceId === undefined ? {} : { workspaceId }),
      ...(agentPreset === undefined ? {} : { agentPreset }),
    })
    // The attachment registry and input facade resolve per-session contexts
    // through a retained generation, so hold one while staging the draft.
    const reference = sessions.retain(sessionId, { source: 'dsh-work-plugin-floating' })
    try {
      await reference.ready?.catch(() => undefined)
      const scopeCtx = sessions.scope(sessionId)
      const input = scopeCtx === undefined ? undefined : conversation.input.for(scopeCtx)
      const file = new File([decodeBase64(imageBase64)], imageName ?? 'screenshot.png', {
        type: imageMime ?? 'image/png',
      })
      const drafts = conversation.createDrafts(sessionId, [file], true)
      if (input !== undefined && drafts.length > 0) {
        if (!input.addAttachments(drafts.map((draft) => draft.id))) {
          conversation.releaseDraftAttachments(drafts)
        }
      }
      if (input !== undefined && prompt !== undefined && prompt.trim() !== '') input.setDraft(prompt)
    } finally {
      // Release our ownership; the main selection made below keeps the session
      // alive. A short delay avoids tearing the scope down mid-render.
      setTimeout(() => reference.release(), 2_000)
    }
    workspace.openSession(sessionId)
  }

  const poll = async (): Promise<void> => {
    timer = undefined
    if (stopped || busy) return
    busy = true
    try {
      const result = await callRemote<CommandResult>(ctx, 'work/floatingCommand', {}, 5_000)
      const command = result.command
      if (command !== undefined) {
        const preset = command.agentPreset
        try {
          if (command.imageBase64 !== undefined) {
            await openWithImage(command)
            notify?.('已新建对话并附上截图')
          } else {
            workspace.startSession(undefined, {
              ...(preset === undefined ? {} : { agentPreset: preset }),
              ...(command.prompt === undefined ? {} : { prompt: command.prompt }),
            })
            notify?.(
              command.prompt
                ? '已新建对话并填入截图文字'
                : `已新建${MODE_LABELS[command.mode ?? preset ?? ''] ?? 'DSH'}对话`,
            )
          }
        } catch (cause) {
          reportError('command', cause)
          notify?.('悬浮球操作失败，详见 host /health', false)
        }
      }
    } catch (cause) {
      report(`poll: ${cause instanceof Error ? cause.message : String(cause)}`)
      // Host absent, profile without the ball, or a transient RPC failure:
      // retry on the next tick instead of killing the poller permanently.
    } finally {
      busy = false
      if (!stopped) schedule()
    }
  }

  const schedule = (): void => {
    if (stopped || timer !== undefined) return
    const wait = document.visibilityState === 'visible' ? FOREGROUND_MS : BACKGROUND_MS
    timer = setTimeout(() => void poll(), wait)
  }

  const onVisible = (): void => {
    // A click on the ball while DSH is hidden should feel instant when the
    // window is brought forward; collapse the pending background wait.
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    schedule()
  }
  document.addEventListener('visibilitychange', onVisible)

  schedule()

  return () => {
    stopped = true
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
    document.removeEventListener('visibilitychange', onVisible)
  }
}
