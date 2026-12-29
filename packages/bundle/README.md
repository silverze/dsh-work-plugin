# @dsh-work-plugin/bundle

The bundle that installs DSH Work into a DeepSeek Harness profile: work mode, the
right-side workbench, task artifacts, schedules, Feishu tools and the Feishu
conversation chip.

```bash
dsh plugin add @dsh-work-plugin/bundle
```

Installing the bundle also installs its four parts:

| Package | Role |
| --- | --- |
| `@dsh-work-plugin/host` | work tasks, artifacts, schedules, presence tools |
| `@dsh-work-plugin/client` | workbench panel, composer chip, settings |
| `@dsh-work-plugin/feishu` | Feishu OAuth and 15 Feishu tools |
| `@dsh-work-plugin/skills` | seven bundled work skills |

Requires DeepSeek Harness `>= 0.4.0-rc.1 < 0.5.0-0`. Restart the app after installing.
The workbench and chip read the screen on macOS 13+ and Windows 10+; the rest also
runs on Linux.

Documentation, screenshots and the setup guide:
<https://github.com/silverze/dsh-work-plugin>

MIT licensed.
