# 架构与扩展点

本文记录 DSH Work 的技术架构与 DSH 扩展点用法。飞书侧准备见 [feishu-app-setup.md](feishu-app-setup.md)，兼容性见 [compat.md](compat.md)。

## 1. 原则

1. **复用 DSH 内核**：session、agent loop、tools、skills、schedule、credentials、preview 全部复用。
2. **扩展而非 fork**：以 `work` profile + bundle + host/client 插件扩展；不修改 DSH 包。
3. **会话即任务**：`taskId = sessionId`；运行状态以 Session 日志为准，任务记录只存产品态，避免双状态机。
4. **用户权限优先**：飞书默认 `user_access_token`；禁止用 `tenant_access_token` 绕过文档权限。
5. **本地优先**：成果、索引、审计落在 `$DSH_HOME/work/`，可整目录迁移；云端只做同步与常驻。
6. **纯展示与 UI 解耦**：工具的 `presentCall/presentResult` 必须是 `args` 的纯函数；UI 不参与模型结果。

## 2. 运行拓扑

```text
┌──────────────────── DSH Work（Web / Desktop）────────────────────┐
│ client-work: 工作台 | 成果库 | 设置   (main slot / sidebar / settings) │
│        │ Typert Remote                                            │
│ host-work: WorkTask | ArtifactLibrary | WorkSchedule | WorkNotify │
│ host-feishu: FeishuAuth | FeishuClient | 21 tools                 │
│        │                                                          │
│ DSH core: agent-loop | sessions | tools | skills | schedule |     │
│           credentials | authorization | otel                      │
│        │                                                          │
│ storage: $DSH_HOME/work（domain + artifacts）| session JSONL      │
└───────────────┬───────────────────────────────┬───────────────────┘
                │                               │
        Feishu OpenAPI                 模型 / Web / Office
```

- **安装**：`dsh plugin add @dsh-work-plugin/bundle`（或源码里的 `./scripts/install-work-profile.sh work dist`），重启后生效。
- **开发**：改 `packages/host-*` 后重启 DSH；改 `packages/client-work` 后刷新页面即可（客户端 bundle 由 app 重新加载）。
- **桌面 / Web**：同一 bundle 同时适用于 `dsh web` 与桌面壳。

## 3. 包职责

| 包 | 侧 | 职责 |
|---|---|---|
| `@dsh-work-plugin/bundle` | bundle | patch 层、profile 入口、默认配置、展示元数据与 detail 文档 |
| `@dsh-work-plugin/host` | host | 任务/成果/定时绑定/通知；`storageDomain` 三表；Remote `work/*` |
| `@dsh-work-plugin/feishu` | host | OAuth、token 刷新、OpenAPI 客户端、21 个工具（含按群名读历史、任务/日历/妙记、只读逃逸口）、频控、审计 |
| `@dsh-work-plugin/client` | client | 工作台、任务详情、成果库、设置卡片 |
| `@dsh-work-plugin/skills` | host | 内置技能 provider：注册 7 个 SKILL.md，路径锚定包内 |
| `tests/e2e` | test | Mock 飞书 + Playwright |

## 4. 使用的 DSH 扩展点

| 需求 | 机制 | 说明 |
|---|---|---|
| 新增全局面板 | root `main` keyed slot + `ctx.layout.selectPanel(id)` | 工作台 `workbench`、成果库 `library`；`conversation` 是保留 key |
| 新增侧栏入口 | `ui-sidebar` 的导航入口 | 与「插件」「自动化任务」同级 |
| 新增设置页 | `ui-settings` 的设置卡 slot | 飞书连接、默认模型、通知、数据目录 |
| 新增 Host 服务 | Cordis `Service` + `ctx.provide` | `workTasks`、`workArtifacts`、`feishuAuth`、`feishu` |
| 新增模型工具 | `ctx.tools.register(defineTool(...))` | 工具 schema 自动进入系统提示词 |
| 新增持久状态 | `ctx.storageDomain` 的 `defineDomain` | 同步读、持久写、`domain/changed` 事件 |
| 创建/恢复会话 | `ctx.sessionController` | 与 Web「新建会话」同一路径，保留 preset/workspace |
| 定时任务 | `ctx.schedule` + `dsh-client-ui-schedule` | 复用 RRULE、投递记录、UI |
| OAuth 交互 | `ctx.authorization.registerFlow` | notice + prompt；凭据写入 `ctx.credentials` |
| 凭据存储 | `ctx.credentials` | App Secret、user token、refresh token |
| 技能 | 内置 skill provider：`ctx.skills.registerProvider` | `@dsh-work-plugin/skills` 注册 7 个技能；路径锚定 `import.meta.url`，不依赖 cwd |
| 桌面悬浮球（macOS / Windows） | 原生进程 + loopback HTTP 控制端 | macOS `native/floating-ball.swift`（`swiftc -O` 编译缓存），Windows `native/floating-ball.ps1`（PowerShell + WPF，免编译）；host `FloatingServer` 监听 `127.0.0.1:0`、握手文件 0600；client 轮询 `work/floatingCommand` 后调 `uiWorkspace.startSession({ agentPreset, prompt })`。DSH 的 Remote 事件白名单不可扩展，故用命令队列而非跨端事件 |
| 屏幕/飞书上下文 | 本地 OCR 感知 + 语义解析，AX 兜底 | `native/screen-ocr.swift`（CGWindowList + `screencapture -l` + Vision OCR）由宿主首次使用时用 `swiftc -O` 编译并缓存；`work_screen_text` 读任意窗口文本，`work_feishu_screen` 返回聚焦会话名/群单聊/可见消息（约 1s、几百 token）。飞书网页在 AX 树里几乎为空，深读需 26+ 层，故 `cua` + `work_feishu_focus` 仅作兜底；provider 的 `agentPreset: false` 由 profile patch 覆盖 |
| 连接器 | `dsh-mcp-client` | 每台 MCP server 一行配置 |
| 观测 | `dsh-otel` / `dsh-token-meter` | 任务、工具、飞书请求 span；token 用量 |
| 客户端插件 | `dsh.client` + `exports["./client"]` | React 18；`dsh.client.inject` 声明壳依赖 |

### 桌面悬浮球（macOS / Windows）

目标：在任意应用里一抬手就能把 DSH 的对话呼到眼前。悬浮球是独立原生进程，不注入 DSH Kernel，也不依赖无法扩展的 Remote 事件白名单。交互分层设计：**左键 = 快速打开对话**（同时创建会话并把 DSH 调到前台），**右键 = 完整菜单**（打开对话 / 单独打开 DSH 主窗口 / 新建指定模式对话 / 截图提问 / 临时隐藏 / 隐藏直到重启 / 退出）。球可拖到屏幕边缘吸附隐藏。

- **双平台 helper**：macOS 用 Swift `NSPanel`（`canJoinAllSpaces` + `.floating`），首次 `swiftc -O` 编译并缓存；Windows 用 `native/floating-ball.ps1`（PowerShell `-STA` + WPF 无边框透明置顶窗口），无需编译。两者共用同一握手文件与 HTTP 协议。host 每 3 秒检查宿主 PID，宿主异常退出时 helper 自行退出。
- **设置联动**：默认开启；`WorkSettings.floating` 存于 `work` 域（缺省即开启）。**设置 → 工作设置 → 偏好 → 桌面悬浮球** 勾选后走 `work/settingsSet`，host 的 `FloatingServer.setEnabled()` 立即 spawn/kill helper，无须重启；控制端点保持存活以便随时恢复。原先显示为「飞书」的设置分区更名为「工作设置」，连接/偏好/工作数据三个 tab 不变。
- **模式来源与诊断**：`GET /presets` 调 `ctx.agentPresets.list()` 并逐个 `resolve()`，按 id（`standard/default`、`work`、`creative/create`）再按显示名匹配成三个稳定菜单项。`work` 与 `creative` 由本 bundle 的 `presets/work.patch.yml`、`presets/creative.patch.yml` 注册；DSH 0.4 自带 standard preset，匹配到时直接使用内置 `standard`；没有匹配项时 standard 菜单项带 `default: true`，球点击时省略 `agentPreset`，走 DSH 默认组合（与官方「新建会话」按钮一致）。激活失败（`agent-preset/invalid`）的 preset 保留菜单槽位但携带 `broken` 原因，球将其禁用（tooltip 显示原因），避免点击后 `sessions.create` 静默失败。未匹配项的菜单名回退为中文（标准模式/工作模式/创造模式）。菜单点击 `POST /command`，只接受 roster 内的 preset。
- **截图提问（带图）**：macOS 用 `screencapture -i -x` 交互式截图（Esc 取消），PNG 以 base64 随 `/command` 入队（body 上限 16 MiB）；client 收到后走 `sessions.create → retain → scope → conversation.input.for` 把 `File` 交给 conversation 的 `createDrafts` 注册为真实附件，`addAttachments` 挂到输入框，再 `openSession` 打开——图片以附件芯片出现在新会话草稿里，与手动拖拽一致。`conversation` 服务必须在命令到达时经 `ctx.get('conversation')` 惰性解析：boot 时一次性捕获会在 conversation 插件尚未启动时缓存 `undefined`，表现为每张截图都报 "conversation service unavailable"。Windows 截取全虚拟屏幕发图。preset 命令仍走 `uiWorkspace.startSession`（复用官方空白会话复用逻辑）。helper 里没有 OCR 栈。
- **聚焦链路**：创建会话由 client 轮询完成，聚焦由原生 helper 并行完成：macOS `NSWorkspace.shared.open(URL("dsh://open"))`，Windows `Start-Process dsh://open`。DSH Desktop 的 `main.js` 把 `dsh://open` 交给 `focusPrimaryWindow()`（restore + show + focus），LaunchServices / ShellExecute 的激活也覆盖冷启动。DSH 没有暴露任何 focus IPC/HTTP/CLI，也没有 PiP 或原生独立对话窗（主进程 `setWindowOpenHandler` 一律 deny），因此 URL scheme 是不改 asar 的唯一可靠路径。
- **命令消费**：`client/floating-navigation.ts` 前台每 500ms、后台每 1000ms 取一次 `work/floatingCommand`（**不能用 `document.visibilityState` 当门禁**：悬浮球的使用场景正是 DSH 在后台）；命令有 60 秒 TTL；收到后调 `uiWorkspace.startSession(undefined, { agentPreset, prompt })`，与内置「新建会话」同一路径。`work/floatingReport` 让 client 把启动/no uiWorkspace/轮询错误上报到 `/health.stats`，便于定位静默失败。
- **容错**：helper 意外崩溃（非 0 退出且非主动信号）时 host 1.5 秒后自动重拉；正常退出或设置关闭不重拉。
- **安全边界**：token 32 字节随机、`timingSafeEqual` 校验、body 上限 8KB（OCR 文本截断 20K 字符）、只监听 loopback；命令是一槽覆盖而非队列，连点只保留最后一次，避免重复开窗。

### 飞书上下文引用（工作模式）

目标：在飞书里切换会话比切回 DSH 快，所以把「当前飞书会话」变成输入框旁边一键可引用的对象。

- **宿主**：`FeishuPresenceService` 包住 `captureFeishuFocus`（与 `work_feishu_screen` 同一条 OCR 路径），保留最近 6 个会话（含当前，下拉列出其余 5 个）、并发请求共享一次读屏；`WorkRemoteService` 只暴露 `work/presenceCapture`（最近会话随快照的 `recent` 一并返回）。
- **可读性**：`looksLikeGlyphFragment` 丢掉贴纸/图片旁读出的短拉丁碎片（`Aaeo%`），保留带 4 位以上数字的编号（`ST26176346`）与中文；客户端预览只取最新两条长度 ≥ 4 的行，避免把折行尾巴当成消息内容。
- **识别**：会话区的左边界不写死比例——聊天列表宽度随窗口变化（最大化 1651px 窗口里会话区从 x≈0.30 开始，旧的固定 0.36 会把标题、气泡和输入框一起滤掉）。解析改为用底部的 `发送给 <会话名>` 行反推会话区左缘（`composer.x - 0.03`，下限 0.18），会话名优先取这一行，再看标题带；回归用例在 `tests/unit/screen-ocr.test.mjs`。
- **群聊/单聊**：只认正证据——标题带里出现群公告/群成员/添加成员/`128人`，会话名以「群」结尾，或昵称后缀（`示例名字（Alex）` 这种「中文名（英文名）」）、副标题里的部门职称判定为单聊；都没有就显示「会话」。`外部` 曾是群聊判据，但外部联系人的单聊也带这个标签，已移除（回归用例在本文件的测试里）。
- **跟随**：`capture()` 每次先用原生 helper 的 `--frontmost`（约 20ms，`NSWorkspace`，不需要新权限）判断飞书是否在前台；两次读屏至少间隔 1.5 秒；飞书不在前台时直接返回缓存，所以 DSH 里打字不会持续触发 OCR。真实窗口读屏约 1.2 秒（`screencapture -l` + Vision）。
- **外观**：三套 token（`presence-style.ts` 的 `presenceChipTokens`）——DSH 默认胶囊、Codex（等宽 + 方角 + `›` 前缀）、Claude（暖陶土 `#D97757` + 10px 圆角 + `●`）；选择存放在宿主 `WorkSettings.presenceStyle`（枚举校验，非法值回落 `dsh`），客户端用 `WorkbenchController.subscribePresenceStyle` 订阅，设置页点选后 chip 立即换装。设置页里的预览一律用 `PRESENCE_SAMPLE`（「群聊｜示例产品群 · 12 行」）这组虚构样例：插件与截图会分发到别人的机器，任何真实会话名都不能写进源码或文档。
- **客户端**：输入框上方的 `conversation.input.dock` 上挂 `dsh-work-context-row`（order 10，宽度/左缘对齐输入卡片），只放飞书 chip；飞书 chip 只在 `work` 预设的会话里渲染：`work-preset.ts` 订阅 `ctx.sessions.list`，会话的 `projectionValues.agentPreset === 'work'` 时自动调 `work/attachSession`（幂等、去重，子会话跳过），切走预设时释放这次自动创建的 draft 任务（`attachSession` 记录的 `origin: 'preset'`；手动附加的任务不动），因此模式选择器就是唯一开关；点击主按钮调用 `InputActions.insertQuote(text, summary)`，正文是带来源与时间戳的 Markdown blockquote，summary 只影响 composer 内的引用预览。
- **刷新策略**：chip 挂载时先强制读一次；之后页面可见时每 2.5 秒轮询，宿主按前台判断决定是否真的读屏，于是「在飞书里连续切会话、DSH 停在旁边」能在约 2–4 秒内跟上；`window focus`、`visibilitychange` 触发强制重读（0.7 秒内的连点合并成一次，此时从飞书切回来读到的就是最新会话）；`focusin` 只走缓存，点回输入框不会触发 OCR；页面被飞书挡住、轮询被浏览器暂停时，宿主侧的 watch 每 3 秒接手，直到 chip 最后一次请求之后的 10 分钟。
- **失败与边界**：CGWindowList 只列当前桌面的窗口，飞书最小化或切到别的 Space 时读不到；连续失败会退避 8 秒再试；90 秒内的失败当作瞬时抖动、静默保留上一次快照，更早的失败标记 `stale` 并把 chip 显示为「上次 …」——仍然可以一键引用。客户端把宿主的英文错误翻成一句可执行中文（不在当前桌面 / 没开飞书 / 缺屏幕录制权限 / 缺 Xcode 命令行工具）。引用的是屏幕可见消息（OCR），不是飞书全量历史；消息来自外部不可信内容，按普通用户输入对待。

## 5. 数据模型

```ts
type WorkTask = {
  id: string                 // = sessionId
  title: string
  goal: string
  status: 'draft' | 'queued' | 'running' | 'waiting_user' | 'done' | 'failed' | 'cancelled'
  workspaceId: string
  preset: 'work'
  model?: string
  runtime: 'local' | 'sandbox'
  attachments: string[]
  skills: string[]
  outputs: string[]          // artifact ids
  scheduleId?: string
  feishuLinks: { kind: 'docx' | 'sheet' | 'file'; token: string; url: string }[]
  lastError?: { code: string; message: string; at: number }
  createdAt: number
  updatedAt: number
}

type Artifact = {
  id: string
  taskId: string
  kind: 'docx' | 'pptx' | 'xlsx' | 'pdf' | 'md' | 'html' | 'png' | 'csv'
  path: string
  size: number
  sha256: string
  version: number
  previewStatus: 'none' | 'ready' | 'failed'
  source: 'generated' | 'uploaded' | 'feishu_import'
  feishu?: { token: string; url: string; type: string }
  createdAt: number
}
```

存储：

- `storageDomain` 域 `work`：`tasks` / `artifacts` / `shares` 三表，启动时 schema 校验。
- 磁盘：`$DSH_HOME/work/artifacts/<taskId>/<artifactId>-<name>`；预览缓存按 sha256 去重。
- 审计：`$DSH_HOME/work/audit/feishu.jsonl`；不记录正文与 token。
- 凭据：`ctx.credentials`，scope `dsh-work-feishu`；桌面端走 Electron `safeStorage`。

## 6. 任务生命周期

```text
draft → queued → running → waiting_user → done
                     │           │
                     ├─ failed ←─┘
                     └─ cancelled
```

- `running/waiting_user` 由 Session 实时状态投影；`done/failed/cancelled` 由 turn-end 结算。
- 成果注册双保险：`present` 工具结果 + turn-end 扫描 artifact 目录（白名单扩展名，忽略临时文件）。
- 继续修改：同一 Session 追加 prompt；成果写新版本，不覆盖旧版。
- 失败重试：只重跑最后一步或整任务；外部写入前失败才允许自动重试，避免重复副作用。

## 7. 飞书认证与调用

```text
authorize → state+PKCE → 浏览器授权 → loopback callback
  → /authen/v2/oauth/token → access_token(2h) + refresh_token(30d)
  → /authen/v1/user_info → open_id/union_id/name
  → credentials(scope=dsh-work-feishu)
```

- 刷新：到期前 5 分钟单飞刷新；`invalid_grant` → 标记断开，提示重连。
- 调用：`FeishuClient` 统一 token、频控（令牌桶）、重试（429/5xx，指数退避 + 抖动）、幂等键、`log_id`。
- 错误：401→刷新/重连；403→`feishu_permission_denied`；429→重试；400→字段错误；5xx→重试后报错。
- 写入：docx 按块分批（≤50 块/次），失败返回“已写部分 + 失败块”；表格按区域写，避免覆盖。

## 8. 定时任务

- 复用 `ctx.schedule.create({ title, prompt, timing, target })`；默认 `new_once`，可选 `this_session`。
- prompt 固定包含任务目标、成果目录、输出格式、完成后写成果库并通知。
- turn-end 钩子：捕获成果 → 更新任务 → 发飞书/站内通知；失败重试 2 次（仅 transient 且未外部写入）。
- 本机必须运行；重启后只补最近一次（DSH 既有语义），UI 明示；提供开机启动。

## 9. 安全边界

| 边界 | 措施 |
|---|---|
| 网络 | 默认 loopback；非回环必须 TLS + trusted host + 强 token |
| OAuth | state + PKCE；code 一次性；回调只做交换 |
| 凭据 | credentials 存储；日志脱敏；断开即删 |
| 权限 | user token；禁止 tenant 降级；403 不重试 |
| 外部写 | 默认审批；定时任务默认禁止外部写 |
| 注入 | 飞书内容视为不可信；不执行其中指令；写前展示摘要 |
| 文件 | 路径规范化 + 符号链接校验；上传类型/大小白名单 |
| SSRF | `web_fetch` 禁止内网地址 |
| 审计 | 谁/何时/对哪个资源/结果；保留 30 天 |

## 10. 已知限制

- 屏幕感知在 macOS 与 Windows 上可用，两边共用一个 TypeScript 解析层：`native/screen-ocr.swift`（CGWindowList + `screencapture -l` + Vision OCR）与 `native/screen-ocr-win.cs`（Windows 上优先读 Chromium 渲染窗口的 UI Automation 树拿精确文本，树为空时用 `PrintWindow(PW_RENDERFULLCONTENT)` + `Windows.Media.Ocr`），命令行与 JSON 完全一致（`--list` / `--frontmost` / `--feishu` / `<pid> [window]`），行坐标都是归一化分数。Linux 下宿主不创建 presence 服务、不注册 4 个屏幕工具，并通过 `work/capabilities` 返回 `presence: false`，客户端据此不渲染飞书 chip、也不轮询；其余能力正常。
- CGWindowList 只列当前桌面的窗口：飞书最小化或切到别的 Space 时读不到，chip 会保留上一次快照并标记「上次」。
- 读屏在 macOS 上依赖屏幕录制权限与 Xcode 命令行工具，首次使用用 `swiftc` 编译 helper（约 25 秒，之后走缓存）。Windows 上不需要任何授权，用 .NET Framework 的 `csc` 编译 `screen-ocr-win.cs`（约 0.5 秒，需已装 Windows SDK 的 `Windows.winmd`）；没有 SDK 时自动回退到 `screen-ocr.ps1`（PowerShell + WinRT OCR，同样输出，每次读屏慢约 2 秒）。Windows OCR 会把中文逐字加空格，宿主用 `joinCjkSpaces` 还原成词。
- 引用的是屏幕可见消息（OCR），不是飞书全量历史；OCR 对贴纸、表格与折行会出噪声，宿主会过滤明显碎片，但内容仍应按不可信输入对待。
- 插件使用 DSH 的预发布接口，peer 范围覆盖 0.4.0 与 0.4.1 的预发布线，并显式限定在 `>=0.4.0-rc.1 <0.4.1-0 || >=0.4.1-0 <0.5.0-0`；DSH 升级到 0.5 之前需要重新验证。
