import { describe, expect, it } from "bun:test"
import { RGBA } from "@opentui/core"
import type { HubItem } from "../src/contract.ts"
import { panelKeybindingCommands } from "../src/tui/commands.ts"
import {
  adaptiveAsideTabLayout,
  buildSessionTreeRows,
  clampScrollOffset,
  collapseShellPreview,
  defaultSubagent,
  errorMessage,
  filterSessionTree,
  formatAsideTabTitle,
  formatFooterBadge,
  formatMessageRows,
  formatSessionTreeMeta,
  formatSessionTreeTitle,
  hiddenHubItems,
  hubItemsEqual,
  isAwayFromBottom,
  maximumScrollTop,
  mergeHubItems,
  nextTabID,
  parseBtwArguments,
  parseSubArguments,
  readDraft,
  readO3pHubAsideIDs,
  readO3pSessionMeta,
  resolveSelectedID,
  rootSessionIDFor,
  sessionTreeKindBadge,
  shouldFollowStreaming,
  stabilizeHubItems,
  visibleHubItems,
  writeDraft,
  type SessionInfo,
  type SessionMessage,
  type SubagentChoice,
} from "../src/tui/state.ts"
import {
  deriveKnightRiderTrail,
  KNIGHT_RIDER_TOTAL_FRAMES,
  KNIGHT_RIDER_WIDTH,
  knightRiderCellsAt,
  normalizeKnightRiderIndex,
  normalizeSpinnerIndex,
  SPINNER_FRAMES,
  spinnerFrameAt,
} from "../src/tui/spinner.ts"

const agents: readonly SubagentChoice[] = [
  { id: "build", mode: "primary" },
  { id: "secret", mode: "subagent", hidden: true },
  { id: "explore", mode: "subagent" },
  { id: "general", mode: "all" },
]

function hub(sessionID: string, overrides: Partial<HubItem> = {}): HubItem {
  return {
    sessionID,
    rootSessionID: "root",
    parentID: null,
    kind: "btw",
    depth: 0,
    index: 1,
    alias: "#1",
    title: sessionID,
    label: sessionID,
    agent: "explore",
    model: null,
    readonly: true,
    hidden: false,
    archived: true,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

describe("slash command argument parsing", () => {
  it("normalizes /btw without inventing a modal prompt", () => {
    expect(parseBtwArguments(undefined)).toBe("")
    expect(parseBtwArguments("  \n ")).toBe("")
    expect(parseBtwArguments("  why did the test fail?  ")).toBe("why did the test fail?")
  })

  it("accepts @agent and bare available agent prefixes", () => {
    expect(parseSubArguments("@general inspect src", agents)).toEqual({
      agentID: "general",
      task: "inspect src",
      explicitAgent: true,
    })
    expect(parseSubArguments("explore inspect src", agents)).toEqual({
      agentID: "explore",
      task: "inspect src",
      explicitAgent: true,
    })
  })

  it("uses an available default without consuming an unmatched task token", () => {
    expect(parseSubArguments("inspect src", agents)).toEqual({
      agentID: "explore",
      task: "inspect src",
      explicitAgent: false,
    })
    expect(parseSubArguments("@missing inspect src", agents).task).toBe("@missing inspect src")
    expect(parseSubArguments("", agents)).toEqual({ agentID: "explore", task: "", explicitAgent: false })
  })

  it("excludes primary and hidden agents from defaults", () => {
    expect(defaultSubagent([{ id: "build", mode: "primary" }, { id: "general", mode: "all" }])).toBe("general")
    expect(defaultSubagent([{ id: "secret", mode: "subagent", hidden: true }])).toBe("explore")
  })
})

describe("stable tabs and non-destructive history", () => {
  const first = hub("a", { index: 1, alias: "#1", createdAt: 10 })
  const second = hub("b", { index: 2, alias: "#2", createdAt: 20, kind: "sub" })
  const third = hub("c", { index: 3, createdAt: 30, kind: "subagent" })

  it("deduplicates live family entries with authoritative remote metadata", () => {
    const stale = hub("b", { label: "stale", createdAt: 20, kind: "subagent" })
    const merged = mergeHubItems([first, second], [stale, third])
    expect(merged.map((item) => item.sessionID)).toEqual(["a", "b", "c"])
    expect(merged[1]?.label).toBe("b")
    expect(merged[1]?.kind).toBe("sub")
  })

  it("sorts by creation order and never by running status", () => {
    const merged = mergeHubItems([third, first], [second])
    expect(merged.map((item) => item.sessionID)).toEqual(["a", "b", "c"])
  })

  it("filters hidden tabs and cycles only through visible tabs", () => {
    const items = [first, { ...second, hidden: true }, third]
    expect(visibleHubItems(items).map((item) => item.sessionID)).toEqual(["a", "c"])
    expect(hiddenHubItems(items).map((item) => item.sessionID)).toEqual(["b"])
    expect(nextTabID(items, "a", 1)).toBe("c")
    expect(nextTabID(items, "c", 1)).toBe("a")
    expect(nextTabID(items, "a", -1)).toBe("c")
    expect(resolveSelectedID(items, "b")).toBe("a")
    expect(resolveSelectedID(items, "c")).toBe("c")
  })
})

describe("draft and smart-scroll state", () => {
  it("keeps drafts independent and removes only the cleared key", () => {
    const drafts = { a: "first", b: "second" }
    const changed = writeDraft(drafts, "a", "changed")
    expect(changed).toEqual({ a: "changed", b: "second" })
    expect(drafts.a).toBe("first")
    expect(readDraft(changed, "a")).toBe("changed")
    expect(writeDraft(changed, "a", "")).toEqual({ b: "second" })
  })

  it("sticks at the bottom but releases as soon as the reader scrolls up", () => {
    const bottom = { scrollTop: 80, viewportHeight: 20, scrollHeight: 100 }
    expect(maximumScrollTop(bottom)).toBe(80)
    expect(isAwayFromBottom(bottom)).toBe(false)
    expect(shouldFollowStreaming(isAwayFromBottom(bottom))).toBe(true)
    expect(isAwayFromBottom({ ...bottom, scrollTop: 79 })).toBe(false)
    expect(isAwayFromBottom({ ...bottom, scrollTop: 70 })).toBe(true)
    expect(shouldFollowStreaming(true)).toBe(false)
  })

  it("handles short transcripts and clamps restored offsets", () => {
    const short = { scrollTop: 0, viewportHeight: 20, scrollHeight: 10 }
    expect(isAwayFromBottom(short)).toBe(false)
    expect(clampScrollOffset({ ...short, scrollTop: 50 })).toBe(0)
    expect(clampScrollOffset({ scrollTop: 500, viewportHeight: 20, scrollHeight: 100 })).toBe(80)
    expect(clampScrollOffset({ scrollTop: -4, viewportHeight: 20, scrollHeight: 100 })).toBe(0)
  })
})

describe("safe metadata resolution", () => {
  it("uses a validated o3p root before the native root fallback", () => {
    const metadata = {
      o3pSession: {
        version: 1,
        rootSessionID: "actual-root",
        kind: "btw",
        readonly: true,
        hidden: false,
        label: "question",
        createdAt: 1,
      },
    }
    const session = { id: "aside", metadata } as Pick<SessionInfo, "id" | "metadata">
    expect(readO3pSessionMeta(metadata)?.rootSessionID).toBe("actual-root")
    expect(rootSessionIDFor(session, "native-root")).toBe("actual-root")
    let fallbackCalls = 0
    expect(rootSessionIDFor(session, () => {
      fallbackCalls += 1
      return "native-root"
    })).toBe("actual-root")
    expect(fallbackCalls).toBe(0)
    expect(rootSessionIDFor({ id: "child", metadata: { o3pSession: { version: 2 } } }, "native-root")).toBe("native-root")
  })

  it("reads only well-formed aside IDs from root hub metadata", () => {
    expect(
      readO3pHubAsideIDs({ o3pSessionHub: { version: 1, asideIDs: ["a", "b"], watches: [] } }),
    ).toEqual(["a", "b"])
    expect(readO3pHubAsideIDs({ o3pSessionHub: { version: 2, asideIDs: ["a"] } })).toEqual([])
    expect(readO3pHubAsideIDs({ o3pSessionHub: { version: 1, asideIDs: ["a", 3, ""] } })).toEqual(["a"])
    expect(readO3pHubAsideIDs({ o3pSessionHub: "bad" })).toEqual([])
    expect(readO3pHubAsideIDs(undefined)).toEqual([])
  })
})

describe("transcript formatting", () => {
  it("formats users, reasoning, tools, assistant text, and a reply copy payload", () => {
    const user: SessionMessage = {
      id: "u1",
      type: "user",
      text: "please inspect",
      time: { created: 1 },
    }
    const assistant: SessionMessage = {
      id: "a1",
      type: "assistant",
      agent: "explore",
      model: { providerID: "p", id: "m" },
      time: { created: 2 },
      content: [
        {
          type: "reasoning",
          text: "first line\nfinal thought",
          time: { created: 2, completed: 1202 },
        },
        {
          type: "tool",
          id: "call1",
          name: "read",
          state: {
            status: "completed",
            input: { path: "src/index.ts" },
            content: [{ type: "text", text: "ok" }],
          },
          time: { created: 3, ran: 4, completed: 204 },
        },
        { type: "text", text: "Here is the answer." },
      ],
    }
    const rows = formatMessageRows([user, assistant])
    expect(rows.map((row) => row.kind)).toEqual(["user", "reasoning", "tool", "assistant", "copy"])
    expect(rows[1]).toMatchObject({ preview: "final thought", elapsedMs: 1200 })
    expect(rows[2]).toMatchObject({ text: "✓ read · src/index.ts (0.2s)", status: "completed" })
    expect(rows[4]).toMatchObject({ text: "Here is the answer." })
  })

  it("shows compact tool errors with their expanded error payload available", () => {
    const assistant: SessionMessage = {
      id: "a2",
      type: "assistant",
      agent: "general",
      model: { providerID: "p", id: "m" },
      time: { created: 1 },
      content: [{
        type: "tool",
        id: "call2",
        name: "shell",
        state: {
          status: "error",
          input: { command: "git status" },
          error: { type: "command_failed", message: "exit 1" },
        },
        time: { created: 1 },
      }],
    }
    expect(formatMessageRows([assistant])[0]).toMatchObject({
      kind: "tool",
      text: "✗ shell · git status · exit 1",
      error: "exit 1",
    })
  })
})

describe("footer status", () => {
  it("summarizes aside count without decorative glyphs", () => {
    const items = [hub("a"), hub("b", { index: 2 })]
    expect(formatFooterBadge(items)).toBe("2 btw")
    expect(formatFooterBadge([...items, hub("c", { kind: "sub", index: 3 })])).toBe("3 asides")
    expect(formatFooterBadge([hub("a", { kind: "subagent" })])).toBe("1 agents")
    expect(formatFooterBadge([])).toBe("")
  })
})

describe("error message extraction", () => {
  it("unwraps Error, RPC, Effect, and HTTP error shapes", () => {
    expect(errorMessage(new Error("plain failure"))).toBe("plain failure")
    expect(errorMessage("string failure")).toBe("string failure")
    expect(errorMessage({ type: "rpc.internal", message: "RPC call failed" })).toBe("RPC call failed")
    expect(errorMessage({ message: "top level" })).toBe("top level")
    expect(errorMessage({ data: { message: "nested data" } })).toBe("nested data")
    expect(errorMessage({ error: { message: "nested error" } })).toBe("nested error")
    expect(errorMessage({ cause: new Error("caused by network") })).toBe("caused by network")
    expect(errorMessage({ body: { error: "body failure" } })).toBe("body failure")
    expect(errorMessage({ error: { cause: { data: { message: "deep" } } } })).toBe("deep")
    expect(errorMessage({ _tag: "Cause", reasons: [{ _tag: "Fail", error: { message: "effect failure" } }] })).toBe(
      "effect failure",
    )
    expect(errorMessage({ type: "handoffNoReply", message: "当前会话还没有已完成的助手回复，无法送回主线" })).toBe(
      "当前会话还没有已完成的助手回复，无法送回主线",
    )
  })

  it("never renders an object as [object Object]", () => {
    const cyclic: Record<string, unknown> = { type: "rpc.internal" }
    cyclic.self = cyclic
    const values: readonly unknown[] = [
      {},
      { type: "rpc.internal" },
      { foo: "bar" },
      { data: { code: 1 } },
      Object.create(null) as unknown,
      cyclic,
      [1, 2, 3],
    ]
    for (const value of values) {
      const message = errorMessage(value)
      expect(message).not.toBe("[object Object]")
      expect(message.length).toBeGreaterThan(0)
    }
    expect(errorMessage({ foo: "bar" })).toContain("bar")
    expect(errorMessage({ message: "[object Object]" })).toBe("未知错误")
    expect(errorMessage(new Error("[object Object]"))).toBe("未知错误")
  })
})

describe("braille spinner", () => {
  it("cycles the same six-dot frames OpenCode uses natively", () => {
    expect([...SPINNER_FRAMES]).toEqual(["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"])
    expect(spinnerFrameAt(0)).toBe("⠋")
    expect(spinnerFrameAt(1)).toBe("⠙")
    expect(spinnerFrameAt(9)).toBe("⠏")
    expect(spinnerFrameAt(10)).toBe("⠋")
    expect(spinnerFrameAt(-1)).toBe("⠏")
    expect(normalizeSpinnerIndex(9)).toBe(9)
    expect(normalizeSpinnerIndex(10)).toBe(0)
    expect(normalizeSpinnerIndex(-1)).toBe(9)
  })

  it("replicates OpenCode's Knight Rider block scanner frames and trail alpha", () => {
    const accent = RGBA.fromHex("#e06c75")
    const trail = deriveKnightRiderTrail(accent)
    expect(trail).toHaveLength(6)
    expect(trail[0]?.a).toBe(1)
    expect(trail[1]?.a).toBeCloseTo(0.9, 2)
    expect(trail[5]?.a).toBeLessThan(trail[2]!.a)

    expect(KNIGHT_RIDER_TOTAL_FRAMES).toBe(54)
    expect(normalizeKnightRiderIndex(-1)).toBe(53)
    expect(normalizeKnightRiderIndex(54)).toBe(0)

    // Frame 0: leading block at index 0, remaining cells inactive dots
    const f0 = knightRiderCellsAt(0, accent, trail)
    expect(f0).toHaveLength(KNIGHT_RIDER_WIDTH)
    expect(f0.map((c) => c.char).join("")).toBe("■⬝⬝⬝⬝⬝⬝⬝")
    expect(f0[0]?.fg).toBe(trail[0])

    // Frame 5: 6 active trailing blocks from 0..5, lead at index 5
    const f5 = knightRiderCellsAt(5, accent, trail)
    expect(f5.map((c) => c.char).join("")).toBe("■■■■■■⬝⬝")
    expect(f5[5]?.fg).toBe(trail[0])
    expect(f5[4]?.fg).toBe(trail[1])
    expect(f5[0]?.fg).toBe(trail[5])

    // Backward sweep (frame 17 = first backward step, active at index 6 with trail to the right)
    const f17 = knightRiderCellsAt(17, accent, trail)
    expect(f17.map((c) => c.char).join("")).toBe("⬝⬝⬝⬝⬝⬝■■")
    expect(f17[6]?.fg).toBe(trail[0])
    expect(f17[7]?.fg).toBe(trail[1])

    // Deep into start hold (frame 40): all trail faded out, all inactive dots with dimmed alpha
    const f40 = knightRiderCellsAt(40, accent, trail)
    expect(f40.map((c) => c.char).join("")).toBe("⬝⬝⬝⬝⬝⬝⬝⬝")
    expect(f40[0]?.fg.a).toBeLessThan(0.6)
    expect(f40[0]?.fg.a).toBeGreaterThanOrEqual(0.18 - 1e-6)
  })
})

describe("adaptive tab layout and shell preview collapsing", () => {
  it("distributes widths adaptively and reports overflow windows when crowded", () => {
    const tabs = [hub("t1"), hub("t2"), hub("t3"), hub("t4"), hub("t5"), hub("t6")]
    const roomy = adaptiveAsideTabLayout(tabs.slice(0, 2), "t1", 60, 0)
    expect(roomy.tabs.map((t) => t.sessionID)).toEqual(["t1", "t2"])
    expect(roomy.before).toBe(0)
    expect(roomy.after).toBe(0)
    expect(roomy.widths).toEqual([30, 30])

    const crowded = adaptiveAsideTabLayout(tabs, "t5", 48, 0)
    expect(crowded.tabs.some((t) => t.sessionID === "t5")).toBe(true)
    expect(crowded.before).toBeGreaterThan(0)
    const activeIdx = crowded.tabs.findIndex((t) => t.sessionID === "t5")
    expect(crowded.widths[activeIdx]!).toBeGreaterThan(crowded.widths[0]!)
  })

  it("collapses multi-line shell output and counts hidden lines", () => {
    const longOut = Array.from({ length: 15 }, (_, i) => `line ${i + 1}`).join("\n")
    const collapsed = collapseShellPreview("$ git log --oneline", longOut, 6, 80)
    expect(collapsed.commandLine).toBe("$ git log --oneline")
    expect(collapsed.overflow).toBe(true)
    expect(collapsed.hiddenLines).toBe(9)
    expect(collapsed.previewOutput.split("\n")).toHaveLength(6)
  })
})

describe("session tree manager", () => {
  const btw = hub("btw", { kind: "btw", alias: "btw-1", createdAt: 10, title: "Fork question", agent: "build" })
  const parent = hub("sa-parent", {
    kind: "subagent",
    alias: "explore-1",
    parentID: "root",
    createdAt: 20,
    title: "Explore repo",
    agent: "explore",
  })
  const childA = hub("sa-a", {
    kind: "subagent",
    alias: "general-1",
    parentID: "sa-parent",
    createdAt: 30,
    title: "Child A",
    agent: "general",
  })
  const grand = hub("sa-g", {
    kind: "subagent",
    alias: "general-2",
    parentID: "sa-a",
    createdAt: 40,
    title: "Grandchild",
    agent: "general",
  })
  const childB = hub("sa-b", {
    kind: "subagent",
    alias: "general-3",
    parentID: "sa-parent",
    createdAt: 50,
    title: "Child B",
    agent: "general",
    hidden: true,
  })
  const sub = hub("sub", { kind: "sub", alias: "sub-1", createdAt: 60, title: "Research sub", agent: "build" })
  const family = [sub, grand, childB, parent, btw, childA]

  it("builds the full depth-first tree with connectors and keeps hidden sessions", () => {
    const rows = buildSessionTreeRows(family)
    expect(rows.map((row) => row.item.sessionID)).toEqual([
      "btw",
      "sa-parent",
      "sa-a",
      "sa-g",
      "sa-b",
      "sub",
    ])
    expect(rows.map((row) => row.depth)).toEqual([1, 1, 2, 3, 2, 1])
    expect(rows.map((row) => row.prefix)).toEqual(["├─ ", "├─ ", "│  ├─ ", "│  │  └─ ", "│  └─ ", "└─ "])
    expect(rows.find((row) => row.item.sessionID === "sa-b")?.item.hidden).toBe(true)
    expect(rows.find((row) => row.item.sessionID === "sa-g")?.path).toEqual(["Explore repo", "Child A"])
  })

  it("promotes orphans and cycle members instead of dropping them", () => {
    const orphan = hub("orphan", { parentID: "missing", createdAt: 70 })
    const a = hub("cycle-a", { parentID: "cycle-b", createdAt: 80 })
    const b = hub("cycle-b", { parentID: "cycle-a", createdAt: 90 })
    const rows = buildSessionTreeRows([orphan, a, b])
    expect(rows.map((row) => row.item.sessionID).sort()).toEqual(["cycle-a", "cycle-b", "orphan"])
    expect(rows.every((row) => row.depth === 1)).toBe(true)
  })

  it("keeps path context for a deep match and whole subtrees for a parent match", () => {
    const deep = filterSessionTree([...family], "child b")
    expect(deep.rows.map((row) => row.item.sessionID)).toEqual(["sa-parent", "sa-b"])
    expect(deep.matched).toEqual(new Set(["sa-b"]))
    expect(deep.context).toEqual(new Set(["sa-parent"]))
    expect(deep.rows[1]?.prefix).toBe("   └─ ")

    const parentMatch = filterSessionTree([...family], "explore")
    expect(parentMatch.rows.map((row) => row.item.sessionID)).toEqual(["sa-parent", "sa-a", "sa-g", "sa-b"])
    expect(parentMatch.matched).toEqual(new Set(["sa-parent"]))
    expect(parentMatch.context).toEqual(new Set(["sa-a", "sa-g", "sa-b"]))

    const hiddenMatch = filterSessionTree([...family], "sa-b")
    expect(hiddenMatch.matched).toEqual(new Set(["sa-b"]))
    expect(hiddenMatch.rows.some((row) => row.item.hidden)).toBe(true)

    const hiddenSearch = filterSessionTree([...family], "hidden")
    expect(hiddenSearch.rows.some((row) => row.item.sessionID === "sa-b")).toBe(true)

    expect(filterSessionTree([...family], "   ").rows).toHaveLength(family.length)
  })

  it("formats kind badges, status, and hidden indicators", () => {
    const rows = buildSessionTreeRows(family)
    const hiddenRow = rows.find((row) => row.item.sessionID === "sa-b")!
    const parentRow = rows.find((row) => row.item.sessionID === "sa-parent")!
    expect(sessionTreeKindBadge(parentRow.item)).toBe("subagent")
    expect(sessionTreeKindBadge(btw)).toBe("btw")
    expect(sessionTreeKindBadge(sub)).toBe("sub")
    expect(formatSessionTreeTitle(hiddenRow)).toContain("已收起")
    expect(formatSessionTreeTitle(parentRow)).toContain("subagent Explore repo")
    expect(formatSessionTreeMeta(parentRow)).toContain("@explore")
    expect(formatSessionTreeMeta(rows.find((row) => row.item.sessionID === "sa-g")!)).toContain(
      "Explore repo › Child A",
    )

    // Closed/idle state is carried by the row badge and spinner, not repeated
    // in the right-hand metadata.
    for (const row of rows) {
      const meta = formatSessionTreeMeta(row)
      const title = formatSessionTreeTitle(row)
      expect(meta).not.toContain("已收起")
      expect(meta).not.toContain("已打开")
      expect(meta).not.toContain("空闲")
      expect(title).not.toContain("●")
      expect(`${title} ${meta}`).not.toMatch(/[✦◈]/)
    }
  })

  it("keeps tab labels free of decorative kind glyphs", () => {
    expect(formatAsideTabTitle(btw)).toBe("btw #1 Fork question")
    expect(formatAsideTabTitle(sub)).toBe("@build Research sub")
    expect(formatAsideTabTitle(parent)).toBe("@explore Explore repo")
    expect(formatAsideTabTitle({ ...btw, title: "Fork question (fork #2)", label: "Short btw" })).toBe(
      "btw #1 Short btw",
    )
    for (const item of [btw, sub, parent, childA, grand]) {
      expect(formatAsideTabTitle(item)).not.toMatch(/[✦◈]/)
    }
  })

  it("reuses unchanged HubItem objects across refreshes", () => {
    const next = family.map((item) => ({ ...item }))
    const stable = stabilizeHubItems(family, next)
    expect(stable).toBe(family)

    const changed = next.map((item) => (item.sessionID === "sa-a" ? { ...item, title: "Renamed" } : item))
    const mixed = stabilizeHubItems(family, changed)
    expect(mixed).not.toBe(family)
    expect(mixed.find((item) => item.sessionID === "sa-parent")).toBe(parent)
    expect(mixed.find((item) => item.sessionID === "sa-a")?.title).toBe("Renamed")
    expect(hubItemsEqual(parent, next.find((item) => item.sessionID === "sa-parent")!)).toBe(true)
  })
})

describe("aside keybindings", () => {
  const commands = panelKeybindingCommands({
    cycleTab: () => undefined,
    handoff: () => undefined,
    interrupt: () => undefined,
    escape: () => undefined,
    toggleFullscreen: () => undefined,
    openTree: () => undefined,
  })

  it("never binds OpenCode's ctrl+x leader key", () => {
    const bindings = commands.flatMap((command) =>
      typeof command.bind === "string" ? command.bind.split(",").map((binding) => binding.trim()) : [],
    )
    expect(bindings).not.toContain("ctrl+x")
  })

  it("uses alt+x for interrupt and exposes the tree manager shortcut", () => {
    expect(commands.find((command) => command.title === "Interrupt aside")?.bind).toBe("alt+x")
    expect(commands.find((command) => command.title === "Open session tree")?.bind).toBe("alt+t")
  })
})
