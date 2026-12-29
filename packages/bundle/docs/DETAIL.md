![DSH Work: tracked tasks, an artifact library, and Feishu sharing](preview.svg)

# DSH Work

Turn a stated goal into a tracked work task. DSH Work adds a work mode to a
DeepSeek Harness session: the task keeps its plan, its deliverables and its
schedule after the conversation ends, and can hand results to Feishu.

## What it adds

- **Work mode is a native preset.** Pick it in the mode picker when starting a
  session and the session attaches to a work task automatically; other sessions
  and the default preset stay untouched.
- **Workbench panel.** The right sidebar shows the current task, its artifact
  library and its schedules.
- **Artifact library.** Every deliverable is indexed with size, hash and version,
  and opens from the panel later.
- **Schedules.** A task can rerun on an RRULE; the host triggers it while DSH runs.
- **Feishu tools.** 21 model-facing tools for docs, sheets, wiki, IM, drive, tasks,
  calendar, minutes and artifact sharing, using a Feishu user token. Writes take
  `dryRun`, and `feishu_api` reads the endpoints the typed tools do not cover.
- **Feishu conversation context (macOS and Windows 10+).** A composer chip quotes
  the Feishu chat currently on screen, follows the focused chat while Feishu is in
  front, and offers three appearances (DSH default, Codex, Claude).
- **Desktop floating ball (macOS and Windows).** An always-on-top ball outside
  the DSH window starts a new session in 标准 / 工作 / 创造 mode, stages the
  interactive screenshot (截图提问) as a real composer attachment, docks to a screen edge, and can be hidden
  temporarily or until restart. 工作 and 创造 are native presets registered by
  this bundle; 标准 uses DSH's built-in standard preset (falling back to the
  default composition when the host has none). On by default; turn it off
  in 设置 → 工作设置 → 偏好.
- **Seven skills.** Research, weekly report, meeting minutes, data analysis, deck,
  document polish and screen awareness.

## Requirements

- DeepSeek Harness `>= 0.4.0-rc.1 < 0.5.0-0`
- macOS 13+ (Screen Recording permission, Xcode Command Line Tools for the first
  compile) or Windows 10+ (no permission prompt, OCR fallback) for screen reading;
  Linux supports everything else
- Xcode Command Line Tools are required for the macOS floating ball (compiled
  on first use); Windows uses the built-in PowerShell + WPF and needs no build
- Set `floating: false` on the host plugin config to disable the ball entirely
- A Feishu self-built app for the Feishu tools

## Privacy

OCR runs locally and its text goes only to the current session; nothing is
uploaded by the plugin. Feishu credentials live in the DSH credential store. See
the repository's `SECURITY.md`.

## Install

```bash
dsh plugin add @dsh-work-plugin/bundle
```

or **Settings → Plugins → search “DSH Work”** in the desktop app, then restart.
