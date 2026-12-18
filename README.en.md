# opencode-session

English | [简体中文](README.md)

Native session tool enhancer and TUI session workspace plugin (`o3p.session`) for OpenCode v2 (built for `v2.6.3+`, compatible with `>= 2.3.0`): converges directly onto OpenCode's official `tools.opencode.session.*` Code Mode namespace, upgrades `/btw` into persistent streaming forked asides, and adds a resizable split/fullscreen TUI console with full-tree session management.

## Relationship to Official `opencode.session.*`

Instead of exposing a parallel second session namespace, this plugin builds directly on OpenCode's native `opencode.session` namespace so models work with a single unified toolset inside Code Mode:

| Category | Tools | Behavior |
| --- | --- | --- |
| In-place enhancements (overrides native) | `create`, `interrupt`, `read`, `search` | Extends the official tools with lazy staging, agent allowlists, tree-wide session caps, hierarchical interrupt jurisdiction, 1-based transcript slicing, view filters, and `outFile` export; `read`/`search` work without enabling `sqlite_fts` |
| Replaces native messaging | `send` (removes native `prompt`) | Replaces native `opencode.session.prompt` with a single messaging primitive supporting `peers` alias resolution, inline `create`, `wake`/`park` delivery, `maxWakeHops` anti-ping-pong downgrade, and zero implicit context leakage |
| Additive extensions | `peers`, `watch`, `unwatch`, `list`, `info`, `wait` | Adds topology discovery, completion watches for non-direct-child sessions, quantitative session stats, and script-level idle waiting, paired with the TUI `/btw`, `/sub` split pane and session tree manager |
| Preserved native tools | `rename`, `move` | Left untouched as OpenCode's native implementations; pair with native `tools.opencode.session.move` when relocating a session to another directory or worktree |

## Highlights

### Persistent Streaming `/btw` Asides

- Uses native `session.fork` to inherit settled context, active agent identity (compatible with `opencode-prompts`), and prompt-cache affinity.
- Marks forked asides `archived: true` so they stay out of the top-level `/sessions` picker while remaining live under their root session.
- Starts with a workspace read-only lock (`write`/`edit` removed while keeping `read`/`grep`/`glob`/`shell`), with a one-click unlock toggle in the panel header.

### `/sub` Direct Spawning & Full-Tree TUI Console

- Run `/sub [@agent] [task]` to spawn a fresh specialist session directly into the right split pane without spending a main-session turn.
- Built on `session.panel` with mouse drag-to-resize, split/fullscreen toggle, expandable `$ shell` & `+ Thought` timeline blocks, stick-to-bottom streaming, and per-session draft persistence.
- Adaptive full-tree tab strip supports a right-click menu (rename, copy ID, reopen closed tabs) plus wheel and middle-click close.
- Clicking `Native View` opens the full native session route for heavy diffs while injecting a 1-row collapsible composer via `session.composer.top` for live steering and one-click return to split view.
- Two-tier **Handoff** sends conclusions back to the main session either along-with-next-turn (`park`, default) or with immediate wake (`wake`).

### Enhanced Code Mode `tools.opencode.session.*` Toolset

Core primitives (`peers`, `send`, `read`, `create`, `watch`, `interrupt`) use `pinned: true` so their TypeScript signatures appear inline in the `# Code Mode` catalog for concurrent JS orchestration inside `execute`.

#### Inspection

- `tools.opencode.session.list` / `info`: List sessions or inspect metadata, per-type message counts, and token/cost totals without dumping transcripts.
- `tools.opencode.session.read`: Overrides native `read` to slice transcripts forward or backward with 1-based positive/negative `offset` and `limit`, `includeTools` / `includeReasoning` / `includeInjected` / `includeSystem` / `includeCompaction` switches, and `outFile` Markdown export; omitting `offset` anchors to the tail (`limit > 0` returns the newest `limit` messages chronologically, default `20`; `limit < 0` returns newest-first).
- `tools.opencode.session.search`: Overrides native `search` with literal substring search across one or all sessions, view filters, and cursor pagination.

#### Lifecycle, Messaging & Control

- `tools.opencode.session.peers`: Discover the full current session tree (root, descendants, `/btw`, `/sub`) and active top-level peers in the project with stable aliases and live status.
- `tools.opencode.session.create`: Overrides native `create`; stages a valid `ses_...` ID in memory and materializes into the store only upon its first `send` (pass `immediate: true` to persist empty immediately).
  - Native parameter compatibility: `model` accepts either a string (`"providerID/modelID"` or `"providerID/modelID#variant"`) or an object (`{ providerID, id, variant? }`); optional `prompt` materializes the session and immediately delivers the initial message via `send` (`wake`/hop-cap semantics). To relocate a session to another directory or worktree, pair with the preserved native `tools.opencode.session.move`.
  - Requires an explicit non-empty `agent` (`<o3p-session-os>` advertises creatable agent IDs for the current caller and rejects unknown or hidden internal agents); omitting `model` uses that agent's configured default model.
  - Creation gate & tree budget: only callers whose agent mode is `primary` or `all` may create a `primary`-agent session; `subagent` callers follow `subagentCreateAllowlist` (default: `general` may spawn `explore`; target arrays also accept `"*"` to allow all visible non-`primary` agents, while unlisted subagents cannot create), bounded by the tree-wide `maxTreeSessions` cap (default `10`).
- `tools.opencode.session.send`: Replaces native `opencode.session.prompt`; mesh-messages any existing/staged session (`to`), or spawns inline (`create: { agent, title, model?, parentID?, readonly? }`, enforcing the same explicit `agent`, string/object `model`, allowlist, and tree cap rules).
  - Zero implicit context leakage: transmits only the explicit `message` string; recipients pull transcripts on demand via `tools.opencode.session.read`.
  - Native reporting semantics: direct children (`parentID === currentSession`, including `create` defaults and `/sub`) auto-report their final reply to the parent and wake it at turn end, so neither `watch` nor a manual child `send` is needed; detached sessions (`parentID: null`), `/btw` forks, peers, and `ses_aut_*` automation runs do not auto-report to the sender.
  - Delivery & loop protection: supports `wake` and `park` delivery; consecutive automatic wakes beyond `maxWakeHops` (default `3`) downgrade cleanly to `park` without dropping messages; prompt guidance discourages repetitive `read`/`send` progress nagging while a target is running.
- `tools.opencode.session.interrupt`: Overrides native `interrupt`; stops a running session by `target` (`sessionID` or `peers` alias) and also accepts native `{ sessionID }`, recursively stops active descendants when `cascade` is true (default), and discards unmaterialized staged IDs.
  - Hierarchical jurisdiction: the root session governs its entire tree (including `/btw`, `/sub`, descendants, and detached sessions spawned from it) and requires `allowPeer: true` for external top-level peers.
  - Child and aside sessions may only interrupt their own descendants or detached sessions they spawned, never self, ancestors, or siblings.
- `tools.opencode.session.watch` / `unwatch` / `wait`: Subscribe to detached, `/btw`, peer, or grandchild completion, or synchronously wait for idle; calling `watch` on a direct child is a safe no-op returning `coveredByNativeReport: true` instead of registering a duplicate.

#### Code Mode Example

```js
// 1. Discover sessions in the current tree and active project peers
const { peers } = await tools.opencode.session.peers({})

// 2. Create and immediately prompt a child session (native string model + prompt supported)
const worker = await tools.opencode.session.create({
  agent: "explore",
  model: "openai/gpt-5.4#high",
  title: "Config Audit",
  prompt: "Inspect the build configuration and report findings.",
})

// 3. Park a follow-up note or interrupt using native-compatible sessionID (or target alias)
await tools.opencode.session.send({
  to: worker.sessionID,
  message: "Also check tsconfig.json.",
  delivery: "park",
})
await tools.opencode.session.interrupt({ sessionID: worker.sessionID })
```

## Installation & Build

Requires Bun `>= 1.3` and OpenCode v2 (`v2.6.3+` recommended; `@opencode/plugin` `2.3.0` types, compatible with `>= 2.3.0`).

```bash
bun install
bun run build
```

Add the plugin directory to `opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-session",
      "options": {
        "maxWakeHops": 3,
        "btwReadonlyByDefault": true,
        "enableSessionTools": true,
        "replaceNativeSubagentTool": false
      }
    }
  ]
}
```

Disable the built-in modal `/btw` plugin once via `/plugins` -> `Ctrl+A` -> toggle `opencode.btw` off.

## Commands and Shortcuts

| Entry / key | Action |
| --- | --- |
| `/btw [question]` | Fork a persistent aside and stream its answer in the right pane |
| `/sub [@agent] [task]` | Spawn a named subagent directly into the right pane |
| `/aside` (alias `/pager`) | Toggle the right-pane aside console; history and drafts are preserved |
| `/tree` (aliases `/aside-list`, `/sessions`) or `Alt+T` | Open the session tree manager for the whole root family, including hidden asides; search, `Enter` to unhide/open, `Alt+H`/`Alt+U`/`Alt+I` to hide/unhide/interrupt |
| `Ctrl+X` + secondary key in the pane | Reaches OpenCode's native `<leader>` sequences (e.g. `Ctrl+X L`, `Ctrl+X B`) unchanged |
| `Alt+X` in the pane | Interrupt the current aside session |

## Options

| Option | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Enable or disable this plugin |
| `maxWakeHops` | `3` | Maximum consecutive automatic `wake` hops before downgrading to `park` (reset to `0` on human prompt) |
| `maxTreeSessions` | `10` | Maximum non-archived child/staged sessions allowed under one root tree (`0` = unlimited) |
| `subagentCreateAllowlist` | `{ "general": ["explore"] }` | Per-subagent allowlist of target agents permitted in `tools.opencode.session.create` / `send({ create })`; target arrays accept `"*"` to match all visible non-`primary` agents (unlisted subagents cannot create) |
| `btwReadonlyByDefault` | `true` | Lock workspace write tools on newly created `/btw` asides while keeping `shell` |
| `readonlyBlockedTools` | `["write", "edit", "lsp_rename", ...]` | Tools stripped from model context while the read-only lock is active |
| `enableSessionTools` | `true` | Converge and enhance the Code Mode `tools.opencode.session.*` namespace |
| `replaceNativeSubagentTool` | `false` | Hide the native `subagent` tool so delegation goes solely through `tools.opencode.session.*` |
| `dbPath` | Auto-detected | Optional explicit path to SQLite `opencode.db` |

## License

[MIT](LICENSE)
