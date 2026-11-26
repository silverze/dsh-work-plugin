/**
 * DSH Work client plugin.
 *
 * Keeps work inside native DSH sessions:
 * - one context row above the composer card holding the Feishu presence chip that
 *   quotes the conversation on screen into the draft,
 * - preset-driven WorkTasks: a session created with the `work` agent preset
 *   attaches its task automatically, so the native mode picker and header label
 *   are the only work-mode controls,
 * - a status badge and per-session menu for WorkTasks,
 * - one Work settings section with connection/preferences/data tabs, including the desktop ball toggle.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

import { ComposerContextRow } from './composer-context-row.js'
import { WorkbenchController } from './controller.js'
import { startFloatingNavigation } from './floating-navigation.js'
import { parseFeishuLink } from './feishu-link.js'
import { WORK_PARTNERS, composeTaskGoal } from './partners.js'
import { FeishuSettingsShell } from './settings.js'
import { WorkPanel } from './work-panel.js'
import {
  WorkSessionBadge,
  WorkSessionMenu,
  type WorkNotify,
} from './work-session-ui.js'

export { ComposerContextRow } from './composer-context-row.js'
export { WorkbenchController } from './controller.js'
export { startFloatingNavigation } from './floating-navigation.js'
export type { WorkCapabilities } from './controller.js'
export { WORK_PARTNERS, composeTaskGoal } from './partners.js'
export { FeishuContextChip } from './feishu-context.js'
export {
  PRESENCE_SAMPLE,
  PRESENCE_STYLE_OPTIONS,
  isPresenceStyle,
  presenceChipTokens,
  presenceStyle,
} from './presence-style.js'
export {
  feishuKindLabel,
  formatClock,
  presenceErrorHint,
  presenceQuoteMarkdown,
  presenceQuoteSummary,
} from './presence-quote.js'
export { parseFeishuLink } from './feishu-link.js'
export { DataSettings, FeishuSettingsSection, FeishuSettingsShell, WorkGeneralSettings } from './settings.js'
export { WorkPanel } from './work-panel.js'
export { WorkSessionBadge, WorkSessionMenu } from './work-session-ui.js'
export { shouldAutoAttach, shouldReleaseDraft, useWorkPresetSync } from './work-preset.js'

export interface WorkbenchInject {
  workbench: WorkbenchController
}

// `sessions` is required: the preset sync reads each Session's `agentPreset`
// projection and subscribes to the list, so a missing service would leave the
// work preset silently unattached instead of failing loudly at load.
export const inject = ['slots', 'connection', 'uiWorkspace', 'sidebarRight', 'sessions']

export function apply(ctx: ClientContext): void {
  const controller = new WorkbenchController(ctx)
  const contextMenus = ctx.get('contextMenus') as
    | { notify(text: string, success?: boolean): void }
    | undefined
  const notify: WorkNotify = (text, success = true) => {
    if (contextMenus) contextMenus.notify(text, success)
    else console.log(`[dsh-work] ${text}`)
  }

  ctx.effect(() => controller.startIndexPolling())
  ctx.effect(() => startFloatingNavigation(ctx, notify))

  // Context row above the composer card: the Feishu conversation being followed.
  ctx.slots.inject('conversation.input.dock', () =>
    ctx.slots.register(
      {
        name: 'conversation.input.dock',
        id: 'dsh-work-context-row',
        order: 10,
        inject: () => ({ workbench: controller, notify }),
      },
      ComposerContextRow,
    ),
  )

  // Native session row status badge.
  ctx.slots.inject('sidebar.workspaces.session.row.action', () =>
    ctx.slots.register(
      {
        name: 'sidebar.workspaces.session.row.action',
        id: 'dsh-work-status',
        order: 20,
        inject: () => ({ workbench: controller }),
      },
      WorkSessionBadge,
    ),
  )

  // Native session menu: export/remove this WorkTask.
  ctx.slots.inject('sidebar.workspaces.session.menu.item', () =>
    ctx.slots.register(
      {
        name: 'sidebar.workspaces.session.menu.item',
        id: 'dsh-work-task-menu',
        order: 500,
        inject: () => ({ workbench: controller, notify }),
      },
      WorkSessionMenu,
    ),
  )

  // Right-sidebar page type + body.
  const rightTabs = ctx.get('sidebarRightTabs') as
    | {
        register(definition: {
          id: string
          kind: string
          priority: 'extension' | 'builtin' | 'fallback'
          title: (address: string) => string
          guide?: Array<{ id: string; order: number; title: () => string }>
        }): () => void
      }
    | undefined
  if (rightTabs) {
    ctx.effect(() =>
      rightTabs.register({
        id: 'dsh-work/work',
        kind: 'work',
        priority: 'extension',
        title: () => '工作',
        guide: [{ id: 'work', order: 10, title: () => '工作' }],
      }),
    )
    ctx.slots.inject('sidebar.right.pane.tab', () =>
      ctx.slots.register(
        {
          name: 'sidebar.right.pane.tab',
          key: 'dsh-work/work',
          inject: () => ({ workbench: controller }),
        },
        WorkPanel,
      ),
    )
  }

  // One Work settings section with connection/preferences/data tabs.
  ctx.slots.inject('settings.section', () =>
    ctx.slots.register(
      {
        name: 'settings.section',
        id: 'feishu',
        order: 20,
        label: '工作设置',
        inject: () => ({ workbench: controller }),
      },
      FeishuSettingsShell,
    ),
  )
}
