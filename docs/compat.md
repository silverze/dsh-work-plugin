# DSH version compatibility

## `engines.dsh`

Every package declares:

```json
"dsh": ">=0.4.0-rc.1 <0.5.0-0"
```

Why these bounds:

- `>=0.4.0-rc.1` is the DSH release this plugin is validated against.
- `<0.5.0-0` is the next re-validation point: 0.x semver allows breaking changes
  in a minor release, and this plugin uses interfaces that are not covered by a
  stability promise (client slot names, `dsh.client.inject` service names, the
  `sessionController` / `schedule` / `credentials` / `tools` signatures, and the
  Typert remote descriptor format). DSH checks `engines.dsh` with semver's
  `includePrerelease` option, where a plain `<0.5.0` would still admit
  `0.5.0` pre-releases; the `-0` upper bound excludes the whole next minor.
- Host runtimes must use Node.js `^24.22.3 || >=26.13.1`, the same window DSH
  0.4 requires.

## Peer dependency ranges

Peer dependencies on `@deepseek-ai/*` are declared as:

```json
">=0.4.0-rc.1 <0.4.1-0 || >=0.4.1-0 <0.5.0-0"
```

The two segments exist because of the semver pre-release rule: a range only
accepts a pre-release when a comparator names the same `major.minor.patch` with a
pre-release tag. This window covers the 0.4.0 and 0.4.1 pre-release lines
(`0.4.0-rc.1`, `0.4.1-rc.1`, and so on); under standard semver resolution it does
not admit a later patch pre-release such as `0.4.2-rc.1`. Add another
`<next>-0 || >=next-0` segment when DSH publishes a pre-release on a new patch
line. DSH's own `engines.dsh` check uses `includePrerelease` and is wider than
these peer ranges, which are what package managers evaluate during installation.

`@deepseek-ai/cordis` stays at `~4.3.0`, and the client plugins peer on
`react` / `react-dom` `^19.3.1` because DSH 0.2.3+ runs React 19 in the Web and
Desktop clients.

## DSH 0.4 API notes

- `ToolsService.definitions()` and `schemas()` were removed by the tool-registry
  roots change. The host plugins now record the names they register through
  `ctx.tools.register` and never read the registry; the opt-in
  `DSH_FEISHU_MARKER` / `DSH_WORK_HOST_MARKER` smoke markers keep their previous
  format and list only the tool names registered by each host (the Feishu
  marker no longer includes unrelated tools from the root registry).
- DSH removed the workflow/Ralph engine. The `work` preset no longer mounts
  `@deepseek-ai/dsh-workflow-ptc` or `@deepseek-ai/dsh-tool-workflow`; delegation
  stays on the native subagent tools.
- `session/event` keeps the `(session, event)` shape and the turn-end reasons the
  host consumes. Client slots (`conversation.input.dock`,
  `sidebar.workspaces.session.row.action`, `sidebar.workspaces.session.menu.item`,
  `sidebar.right.pane.tab`, `settings.section`), service keys (`slots`,
  `sessions`, `uiWorkspace`, `sidebarRightTabs`, `sidebarRight`, `contextMenus`,
  `connection`), and the lazy-CJS
  `window.__ModuleLoader__.load({ id, factory })` bundle format are unchanged.
- DSH 0.4 ships built-in web presets `standard`, `chat`, `cordis`, `minimal` and
  `ptc`. The floating ball resolves the built-in `standard` entry when the host
  provides one and still falls back to the default composition when a host has
  no matching preset.

## What happens on a mismatch

DSH checks `engines.dsh` when a bundle is installed or enabled. On a mismatch you
get `incompatible-version` with the exact requirement, the plugin stays unloaded,
and DSH itself starts normally.

The real risk is a range that is too wide: writing `<1.0.0` would let the plugin
activate against a DSH that renamed a slot, failing silently at runtime instead of
being refused at install time.

## Checklist when DSH releases a new version

```bash
# 1. Record the version
dsh --version

# 2. Install into a throwaway profile and confirm the compatibility check passes
DSH_HOME=/tmp/probe dsh plugin --profile probe add ./packages/bundle

# 3. Boot it and confirm the plugins actually activate
DSH_HOME=/tmp/probe dsh --profile probe --no-open --port 3199
#    - the mode picker lists 工作模式 and 创造模式 (plus DSH's own presets)
#      and a new session with each preset gets the right persona
#    - the Feishu chip appears above the composer once the screen reader is on
#    - Settings has a 工作设置 section
#    - the session menu has a work-task entry

# 4. Unit tests and typecheck
pnpm test && pnpm -r typecheck
```

When everything passes, move the lower bound to the new version and keep the upper
bound at `<0.5.0-0` until the next minor is evaluated.
