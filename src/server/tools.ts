import type { Location, Plugin } from "@opencode/plugin"
import type { Registration } from "@opencode/plugin/promise/registration"
import { Schema } from "effect"
import {
  AsideKind,
  DeliveryMode,
  META_KEY_SPAWNED_BY,
  type ModelRefInfo,
  ModelRefSchema,
  O3pSessionMetaSchema,
  type PluginConfig,
  type SqliteSessionReader,
} from "../contract.ts"
import { isSessionRunning, parseSessionMeta, resolveNativeAutoReportParentID, type SessionHub } from "./hub.ts"
import type { SessionMessenger } from "./messenger.ts"

export interface RegisterSessionToolsOptions {
  readonly tool: Plugin.Context["tool"]
  readonly session: Plugin.Context["session"]
  readonly agent?: Pick<Plugin.Context["agent"], "list" | "get">
  readonly location: Location.Info
  readonly config: PluginConfig
  readonly hub: SessionHub
  readonly messenger: SessionMessenger
  readonly getReader: () => Promise<SqliteSessionReader>
}

export function createLazySqliteReader(
  config: PluginConfig,
  injectedReader?: SqliteSessionReader,
): () => Promise<SqliteSessionReader> {
  let cachedPromise: Promise<SqliteSessionReader> | undefined
  return async () => {
    if (injectedReader) return injectedReader
    if (!cachedPromise) {
      cachedPromise = import("../store/sqlite-reader.ts").then((mod) =>
        mod.createSqliteReader(config.dbPath ? { dbPath: config.dbPath } : undefined),
      )
    }
    return cachedPromise
  }
}

const PeerItemSchema = Schema.Struct({
  sessionID: Schema.String,
  alias: Schema.String,
  relation: Schema.Literals(["self", "root", "btw", "sub", "subagent", "peer"]),
  title: Schema.String,
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(ModelRefSchema),
  status: Schema.Literals(["idle", "running"]),
  depth: Schema.Number,
  readonly: Schema.Boolean,
  hidden: Schema.Boolean,
  archived: Schema.Boolean,
  parentID: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

const PeersInputSchema = Schema.Struct({
  includeOtherProjects: Schema.optional(Schema.Boolean),
})

const PeersOutputSchema = Schema.Struct({
  currentSessionID: Schema.String,
  rootSessionID: Schema.String,
  peers: Schema.Array(PeerItemSchema),
})

export const SESSION_NAMESPACE = "opencode.session"
export const NATIVE_PROMPT_TOOL_ID = "opencode_session_prompt"

const ModelInputSchema = Schema.Union([ModelRefSchema, Schema.String])
type ModelInput = typeof ModelInputSchema.Type

function parseModelInput(raw: ModelInput | undefined): ModelRefInfo | null {
  if (raw === undefined) return null
  if (typeof raw !== "string") return raw
  const trimmed = raw.trim()
  const slash = trimmed.indexOf("/")
  if (slash <= 0 || slash === trimmed.length - 1) {
    throw new Error(
      `Invalid model reference "${raw}": expected "providerID/modelID", "providerID/modelID#variant", or { providerID, id, variant? }`,
    )
  }
  const providerID = trimmed.slice(0, slash).trim()
  const rest = trimmed.slice(slash + 1).trim()
  const hash = rest.indexOf("#")
  const id = (hash === -1 ? rest : rest.slice(0, hash)).trim()
  const variant = hash === -1 ? undefined : rest.slice(hash + 1).trim()
  if (!providerID || !id) {
    throw new Error(
      `Invalid model reference "${raw}": expected "providerID/modelID", "providerID/modelID#variant", or { providerID, id, variant? }`,
    )
  }
  return {
    providerID,
    id,
    ...(variant ? { variant } : {}),
  }
}

const InlineCreateSpecSchema = Schema.Struct({
  agent: Schema.String,
  model: Schema.optional(ModelInputSchema),
  title: Schema.optional(Schema.String),
  parentID: Schema.optional(Schema.NullOr(Schema.String)),
  readonly: Schema.optional(Schema.Boolean),
})

const SendInputSchema = Schema.Struct({
  to: Schema.optional(Schema.String),
  create: Schema.optional(InlineCreateSpecSchema),
  message: Schema.String,
  delivery: Schema.optional(DeliveryMode),
})

const SendOutputSchema = Schema.Struct({
  messageID: Schema.String,
  fromSessionID: Schema.String,
  toSessionID: Schema.String,
  requestedDelivery: DeliveryMode,
  effectiveDelivery: DeliveryMode,
  hop: Schema.Number,
  maxWakeHops: Schema.Number,
  downgradedToPark: Schema.Boolean,
  reason: Schema.optional(Schema.String),
  method: Schema.Literals(["prompt", "synthetic"]),
})

const ReadInputSchema = Schema.Struct({
  sessionID: Schema.String,
  offset: Schema.optional(Schema.Number),
  limit: Schema.optional(Schema.Number),
  includeTools: Schema.optional(Schema.Boolean),
  includeReasoning: Schema.optional(Schema.Boolean),
  includeInjected: Schema.optional(Schema.Boolean),
  includeSystem: Schema.optional(Schema.Boolean),
  includeCompaction: Schema.optional(Schema.Boolean),
  outFile: Schema.optional(Schema.String),
})

const ReadContentBlockSchema = Schema.Struct({
  kind: Schema.Literals(["text", "reasoning", "tool", "injected", "system", "compaction", "shell"]),
  partIndex: Schema.optional(Schema.Number),
  callID: Schema.optional(Schema.String),
  toolName: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  text: Schema.String,
})

const ReadMessageItemSchema = Schema.Struct({
  index: Schema.Number,
  seq: Schema.Number,
  messageID: Schema.String,
  type: Schema.String,
  role: Schema.String,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(ModelRefSchema),
  createdAt: Schema.Number,
  completedAt: Schema.optional(Schema.Number),
  blocks: Schema.Array(ReadContentBlockSchema),
})

const ReadOutputSchema = Schema.Struct({
  db: Schema.String,
  sessionID: Schema.String,
  title: Schema.String,
  totalMessages: Schema.Number,
  range: Schema.Struct({
    start: Schema.Number,
    end: Schema.Number,
    reverse: Schema.Boolean,
  }),
  hasMoreBefore: Schema.Boolean,
  hasMoreAfter: Schema.Boolean,
  exportedFile: Schema.optional(Schema.String),
  messages: Schema.Array(ReadMessageItemSchema),
})

const CreateInputSchema = Schema.Struct({
  agent: Schema.String,
  model: Schema.optional(ModelInputSchema),
  title: Schema.optional(Schema.String),
  parentID: Schema.optional(Schema.NullOr(Schema.String)),
  readonly: Schema.optional(Schema.Boolean),
  immediate: Schema.optional(Schema.Boolean),
  prompt: Schema.optional(Schema.String),
})

const CreateOutputSchema = Schema.Struct({
  sessionID: Schema.String,
  parentID: Schema.NullOr(Schema.String),
  title: Schema.String,
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(ModelRefSchema),
  readonly: Schema.Boolean,
  staged: Schema.Boolean,
})

const WatchInputSchema = Schema.Struct({
  target: Schema.String,
  delivery: Schema.optional(DeliveryMode),
  once: Schema.optional(Schema.Boolean),
})

const WatchOutputSchema = Schema.Struct({
  watcherID: Schema.String,
  targetID: Schema.String,
  delivery: DeliveryMode,
  once: Schema.Boolean,
  coveredByNativeReport: Schema.Boolean,
})

const InterruptInputSchema = Schema.Struct({
  target: Schema.optional(Schema.String),
  sessionID: Schema.optional(Schema.String),
  cascade: Schema.optional(Schema.Boolean),
  resume: Schema.optional(Schema.Boolean),
  allowPeer: Schema.optional(Schema.Boolean),
})

const InterruptOutputSchema = Schema.Struct({
  targetID: Schema.String,
  interrupted: Schema.Boolean,
  interruptedSessionIDs: Schema.Array(Schema.String),
  stagedDiscarded: Schema.Boolean,
})

const ListInputSchema = Schema.Struct({
  project: Schema.optional(Schema.String),
  parentID: Schema.optional(Schema.NullOr(Schema.String)),
  includeArchived: Schema.optional(Schema.Boolean),
  includeAsides: Schema.optional(Schema.Boolean),
  from: Schema.optional(Schema.Number),
  until: Schema.optional(Schema.Number),
  order: Schema.optional(Schema.Literals(["asc", "desc"])),
  limit: Schema.optional(Schema.Number),
  cursor: Schema.optional(Schema.String),
})

const SessionSummaryRowSchema = Schema.Struct({
  sessionID: Schema.String,
  projectID: Schema.String,
  directory: Schema.String,
  parentID: Schema.NullOr(Schema.String),
  forkSessionID: Schema.NullOr(Schema.String),
  title: Schema.String,
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(ModelRefSchema),
  archived: Schema.Boolean,
  isAside: Schema.Boolean,
  asideKind: Schema.NullOr(AsideKind),
  rootSessionID: Schema.NullOr(Schema.String),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
})

const ListOutputSchema = Schema.Struct({
  db: Schema.String,
  items: Schema.Array(SessionSummaryRowSchema),
  nextCursor: Schema.NullOr(Schema.String),
})

const InfoInputSchema = Schema.Struct({
  sessionID: Schema.String,
})

const InfoOutputSchema = Schema.Struct({
  db: Schema.String,
  sessionID: Schema.String,
  projectID: Schema.String,
  directory: Schema.String,
  parentID: Schema.NullOr(Schema.String),
  forkSessionID: Schema.NullOr(Schema.String),
  title: Schema.String,
  agent: Schema.NullOr(Schema.String),
  model: Schema.NullOr(ModelRefSchema),
  archived: Schema.Boolean,
  isAside: Schema.Boolean,
  asideMeta: Schema.NullOr(O3pSessionMetaSchema),
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
  cost: Schema.Number,
  tokens: Schema.Struct({
    input: Schema.Number,
    output: Schema.Number,
    reasoning: Schema.Number,
    cacheRead: Schema.Number,
    cacheWrite: Schema.Number,
  }),
  messageCounts: Schema.Struct({
    total: Schema.Number,
    user: Schema.Number,
    assistant: Schema.Number,
    synthetic: Schema.Number,
    system: Schema.Number,
    skill: Schema.Number,
    shell: Schema.Number,
    compaction: Schema.Number,
  }),
})

const SearchInputSchema = Schema.Struct({
  query: Schema.String,
  sessionID: Schema.optional(Schema.String),
  project: Schema.optional(Schema.String),
  caseSensitive: Schema.optional(Schema.Boolean),
  includeArchived: Schema.optional(Schema.Boolean),
  includeTools: Schema.optional(Schema.Boolean),
  includeReasoning: Schema.optional(Schema.Boolean),
  includeInjected: Schema.optional(Schema.Boolean),
  includeSystem: Schema.optional(Schema.Boolean),
  includeCompaction: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Number),
  cursor: Schema.optional(Schema.String),
})

const SearchHitSchema = Schema.Struct({
  sessionID: Schema.String,
  sessionTitle: Schema.String,
  messageID: Schema.String,
  messageSeq: Schema.Number,
  messageType: Schema.String,
  blockKind: Schema.Literals(["text", "reasoning", "tool", "injected", "system", "compaction", "shell"]),
  partIndex: Schema.optional(Schema.Number),
  callID: Schema.optional(Schema.String),
  createdAt: Schema.Number,
  snippet: Schema.String,
})

const SearchOutputSchema = Schema.Struct({
  db: Schema.String,
  query: Schema.String,
  hits: Schema.Array(SearchHitSchema),
  nextCursor: Schema.NullOr(Schema.String),
})

const UnwatchInputSchema = Schema.Struct({
  target: Schema.String,
})

const UnwatchOutputSchema = Schema.Struct({
  watcherID: Schema.String,
  removed: Schema.Number,
})

const WaitInputSchema = Schema.Struct({
  sessionID: Schema.String,
})

const WaitOutputSchema = Schema.Struct({
  sessionID: Schema.String,
  idle: Schema.Boolean,
})

export async function registerSessionTools(options: RegisterSessionToolsOptions): Promise<Registration> {
  const { tool: toolDomain, session: sessionApi, agent: agentApi, location, config, hub, messenger, getReader } =
    options

  const canSpawnPrimaryAgent = (mode: string | undefined): boolean => mode === "primary" || mode === "all"

  const lookupAgent = async (agentID: string) => {
    if (!agentApi) return null
    const res = await agentApi.get({ agentID }).catch(() => null)
    return res?.data ?? null
  }

  const listAgents = async () => {
    if (!agentApi) return []
    const res = await agentApi.list().catch(() => null)
    return res?.data ?? []
  }

  const resolveCallerAgentInfo = async (callerAgentID: string | undefined, callerSessionID: string) => {
    if (!agentApi) return null
    const id = callerAgentID?.trim()
    if (id) {
      const direct = await lookupAgent(id)
      if (direct) return direct
    }
    const callerSession = await sessionApi.get({ sessionID: callerSessionID }).catch(() => null)
    const sessionAgentID = callerSession?.agent?.trim()
    if (sessionAgentID) {
      const fromSession = await lookupAgent(sessionAgentID)
      if (fromSession) return fromSession
    }
    // Session.agent === undefined falls back to OpenCode's default primary agent.
    const all = await listAgents()
    return all.find((item) => item.mode !== "subagent" && !item.hidden) ?? null
  }

  const assertTreeSessionBudget = async (
    callerSessionID: string,
    action: "create" | "send",
  ): Promise<void> => {
    const cap = config.maxTreeSessions
    if (cap <= 0) return
    const callerSession = await sessionApi.get({ sessionID: callerSessionID }).catch(() => null)
    const rootSessionID = callerSession ? await hub.resolveRootSessionID(callerSession) : callerSessionID
    const hubItems = await hub.listHub(rootSessionID)
    const counted = new Set<string>()
    for (const item of hubItems) {
      if (!item.archived) {
        counted.add(item.sessionID)
      }
    }
    for (const staged of hub.listStagedSessions()) {
      if (counted.has(staged.sessionID)) continue
      const stagedRoot =
        staged.parentID !== null
          ? await hub.resolveRootSessionIDByID(staged.parentID)
          : await hub.resolveRootSessionIDByID(staged.spawnedBy)
      if (stagedRoot === rootSessionID) {
        counted.add(staged.sessionID)
      }
    }
    if (counted.size >= cap) {
      throw new Error(
        `tools.opencode.session.${action} denied: session tree ${rootSessionID} reached maxTreeSessions limit (${counted.size}/${cap}); reuse an existing session or discard unused staged sessions`,
      )
    }
  }

  const validateRequestedAgent = async (
    rawAgent: string | undefined,
    callerAgentID: string | undefined,
    callerSessionID: string,
    action: "create" | "send",
  ): Promise<string> => {
    const trimmed = typeof rawAgent === "string" ? rawAgent.trim() : ""
    if (trimmed.length === 0) {
      throw new Error(
        `tools.opencode.session.${action} requires an explicit non-empty \`agent\` (e.g. "explore", "general", "oracle")`,
      )
    }
    if (!agentApi) return trimmed

    const targetInfo = await lookupAgent(trimmed)
    if (!targetInfo) {
      const all = await listAgents()
      const available = all
        .filter((item) => !item.hidden)
        .map((item) => item.id)
        .join(", ")
      throw new Error(
        `tools.opencode.session.${action} rejected unknown agent "${trimmed}"${available ? ` (available: ${available})` : ""}`,
      )
    }
    if (targetInfo.hidden) {
      throw new Error(`tools.opencode.session.${action} cannot spawn hidden internal agent "${trimmed}"`)
    }

    const callerInfo = await resolveCallerAgentInfo(callerAgentID, callerSessionID)
    const callerIsPrimaryOrAll = Boolean(callerInfo && canSpawnPrimaryAgent(callerInfo.mode))

    if (targetInfo.mode === "primary" && !callerIsPrimaryOrAll) {
      const callerLabel = callerInfo ? `${callerInfo.id} (mode=${callerInfo.mode})` : (callerAgentID ?? "unknown")
      throw new Error(
        `tools.opencode.session.${action} denied: caller ${callerLabel} cannot create primary agent "${targetInfo.id}"; only agents with mode "primary" or "all" may create primary-agent sessions`,
      )
    }

    if (!callerIsPrimaryOrAll && callerInfo) {
      const allowedTargets = config.subagentCreateAllowlist[callerInfo.id] ?? []
      const allowsAllSubagents = allowedTargets.includes("*")
      if (!allowsAllSubagents && !allowedTargets.includes(targetInfo.id)) {
        const allowNote =
          allowedTargets.length > 0
            ? `allowed targets for "${callerInfo.id}": ${allowedTargets.join(", ")}`
            : `agent "${callerInfo.id}" is not allowed to create child sessions`
        throw new Error(
          `tools.opencode.session.${action} denied: subagent ${callerInfo.id} cannot create "${targetInfo.id}" (${allowNote})`,
        )
      }
    }

    return targetInfo.id
  }

  return toolDomain.transform((editor) => {
    if (config.replaceNativeSubagentTool) {
      editor.remove("subagent")
    }

    if (!config.enableSessionTools) {
      return
    }

    // Converge onto OpenCode's native `opencode.session` namespace:
    // - `create`, `interrupt`, `read`, `search` override native `opencode_session_*` tools with our extended versions.
    // - `opencode_session_prompt` is removed so `opencode.session.send` is the single messaging primitive (with hop cap & park).
    // - Native `opencode.session.rename` and `opencode.session.move` remain untouched.
    editor.remove(NATIVE_PROMPT_TOOL_ID)

    editor.namespace({
      name: SESSION_NAMESPACE,
      description: "Inter-session pager, child/aside lifecycle, and transcript inspection OS",
    })

    // --- Pinned Core Primitives ---

    editor.add({
      name: "peers",
      description:
        "Discover communicable sessions: full current session tree (root, descendants, /btw and /sub asides) plus active top-level sessions in the same project, with stable aliases and live status.",
      input: PeersInputSchema,
      output: PeersOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        const current = await sessionApi.get({ sessionID: context.sessionID })
        const rootSessionID = await hub.resolveRootSessionID(current)
        const [rootSession, hubItems, topLevel] = await Promise.all([
          rootSessionID === current.id
            ? Promise.resolve(current)
            : sessionApi.get({ sessionID: rootSessionID }).catch(() => null),
          hub.listHub(rootSessionID),
          hub.listAllNonArchivedSessions(input.includeOtherProjects ? undefined : current.projectID, null),
        ])

        const liveByID = new Map<string, Awaited<ReturnType<typeof sessionApi.get>>>()
        liveByID.set(current.id, current)
        if (rootSession) liveByID.set(rootSession.id, rootSession)
        for (const s of topLevel) {
          liveByID.set(s.id, s)
        }

        const getStatus = async (id: string): Promise<"idle" | "running"> => {
          const cached = liveByID.get(id)
          if (cached) return isSessionRunning(cached) ? "running" : "idle"
          const fetched = await sessionApi.get({ sessionID: id }).catch(() => null)
          if (fetched) {
            liveByID.set(id, fetched)
            return isSessionRunning(fetched) ? "running" : "idle"
          }
          return "idle"
        }

        const peers: Array<typeof PeerItemSchema.Type> = []

        if (rootSession) {
          peers.push({
            sessionID: rootSession.id,
            alias: "root",
            relation: rootSession.id === context.sessionID ? "self" : "root",
            title: rootSession.title ?? rootSession.id,
            agent: rootSession.agent ?? null,
            model: rootSession.model
              ? {
                  providerID: rootSession.model.providerID,
                  id: rootSession.model.id,
                  ...(rootSession.model.variant !== undefined ? { variant: rootSession.model.variant } : {}),
                }
              : null,
            status: isSessionRunning(rootSession) ? "running" : "idle",
            depth: 0,
            readonly: false,
            hidden: false,
            archived: rootSession.time.archived !== undefined,
            parentID: rootSession.parentID ?? null,
            createdAt: rootSession.time.created,
            updatedAt: rootSession.time.updated,
          })
        }

        const treeStatuses = await Promise.all(hubItems.map((item) => getStatus(item.sessionID)))
        for (let i = 0; i < hubItems.length; i += 1) {
          const item = hubItems[i]
          if (!item) continue
          peers.push({
            sessionID: item.sessionID,
            alias: item.alias,
            relation: item.sessionID === context.sessionID ? "self" : item.kind,
            title: item.title,
            agent: item.agent,
            model: item.model,
            status: treeStatuses[i] ?? "idle",
            depth: item.depth,
            readonly: item.readonly,
            hidden: item.hidden,
            archived: item.archived,
            parentID: item.parentID,
            createdAt: item.createdAt,
            updatedAt: item.updatedAt,
          })
        }

        const externalPeers = topLevel
          .filter((s) => s.id !== rootSessionID && !parseSessionMeta(s.metadata))
          .sort((a, b) => a.time.created - b.time.created || a.id.localeCompare(b.id))

        externalPeers.forEach((s, idx) => {
          peers.push({
            sessionID: s.id,
            alias: `peer-${idx + 1}`,
            relation: s.id === context.sessionID ? "self" : "peer",
            title: s.title ?? s.id,
            agent: s.agent ?? null,
            model: s.model
              ? {
                  providerID: s.model.providerID,
                  id: s.model.id,
                  ...(s.model.variant !== undefined ? { variant: s.model.variant } : {}),
                }
              : null,
            status: isSessionRunning(s) ? "running" : "idle",
            depth: 0,
            readonly: false,
            hidden: false,
            archived: s.time.archived !== undefined,
            parentID: s.parentID ?? null,
            createdAt: s.time.created,
            updatedAt: s.time.updated,
          })
        })

        return {
          output: {
            currentSessionID: context.sessionID,
            rootSessionID,
            peers,
          },
          content: `Found ${peers.length} peer(s) in tree/project (root=${rootSessionID}).`,
        }
      },
    })

    editor.add({
      name: "send",
      description:
        "Send a one-way message envelope to an existing/staged session (`to`: sessionID or alias) or spawn on the fly (`create`: { agent, title, ... }), with delivery 'wake' (default) or 'park'. When using `create`, `create.agent` is required (see `<o3p-session-os>` for creatable agent IDs; omit `create.model` to use that agent's configured default model), primary-agent creation is restricted to `primary`/`all` callers, and subagent creation follows `subagentCreateAllowlist` (default: `general` -> `explore`) plus the tree-wide `maxTreeSessions` cap. Avoid repeated `read`/`send` progress nags while a target is running unless delivering concrete new instructions. Direct children (`parentID === currentSession`, the default for `create`) auto-report their final assistant reply to the current session when a turn finishes; targets with another parent, detached (`parentID: null`), `/btw` forks, peers, and `ses_aut_*` automation runs do not report to the current session. Transmits ONLY the explicit message string.",
      input: SendInputSchema,
      output: SendOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        let toSessionID: string
        if (input.to !== undefined && input.to.trim().length > 0) {
          toSessionID = await hub.resolveTargetSessionID(context.sessionID, input.to)
        } else if (input.create !== undefined) {
          const agent = await validateRequestedAgent(input.create.agent, context.agent, context.sessionID, "send")
          await assertTreeSessionBudget(context.sessionID, "send")
          const parentID = input.create.parentID === undefined ? context.sessionID : input.create.parentID
          const staged = hub.stageSession({
            parentID,
            spawnedBy: context.sessionID,
            agent,
            model: parseModelInput(input.create.model),
            title: input.create.title ?? null,
            readonly: input.create.readonly === true,
          })
          toSessionID = staged.sessionID
        } else {
          throw new Error("tools.opencode.session.send requires either `to` (target sessionID/alias) or `create` (new session spec)")
        }
        const result = await messenger.deliverSessionMessage({
          fromSessionID: context.sessionID,
          toSessionID,
          message: input.message,
          delivery: input.delivery ?? "wake",
        })
        return {
          output: result,
          content: result.downgradedToPark
            ? `Delivered to ${result.toSessionID} via ${result.method} (downgraded to park: ${result.reason}).`
            : `Delivered to ${result.toSessionID} (${result.effectiveDelivery} via ${result.method}, hop ${result.hop}/${result.maxWakeHops}).`,
        }
      },
    })

    editor.add({
      name: "read",
      description:
        "Read messages from a session transcript by 1-based positive or negative message index slice (like file read). Omitting `offset` anchors to the tail (`limit > 0` returns the newest `limit` messages chronologically, default 20; `limit < 0` returns newest-first). Tool calls and reasoning blocks are omitted unless includeTools/includeReasoning are true.",
      input: ReadInputSchema,
      output: ReadOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        const sessionID = await hub.resolveTargetSessionID(context.sessionID, input.sessionID)
        const reader = await getReader()
        const output = reader.read({
          ...input,
          sessionID,
        })
        return {
          output,
          content: `Read ${output.messages.length} of ${output.totalMessages} message(s) from ${sessionID} (${output.range.start}..${output.range.end}).`,
        }
      },
    })

    editor.add({
      name: "create",
      description:
        "Stage a new session ID in memory (materialized into the session store only upon its first tools.opencode.session.send, matching TUI new-session behavior; pass immediate=true to persist empty immediately). Requires an explicit `agent` (see `<o3p-session-os>` for creatable agent IDs; omit `model` to use that agent's configured default model, or inspect `tools.opencode.models({})` for overrides). Only `primary`/`all` callers may create a `primary`-agent session; subagent callers follow `subagentCreateAllowlist` (default: `general` -> `explore`), bounded by the tree-wide `maxTreeSessions` cap.",
      input: CreateInputSchema,
      output: CreateOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        const agent = await validateRequestedAgent(input.agent, context.agent, context.sessionID, "create")
        await assertTreeSessionBudget(context.sessionID, "create")
        const parentID = input.parentID === undefined ? context.sessionID : input.parentID
        const model = parseModelInput(input.model)
        const initialPrompt = input.prompt !== undefined && input.prompt.trim().length > 0 ? input.prompt : undefined

        if (initialPrompt !== undefined) {
          const staged = hub.stageSession({
            parentID,
            spawnedBy: context.sessionID,
            agent,
            model,
            title: input.title ?? null,
            readonly: input.readonly === true,
          })
          const delivered = await messenger.deliverSessionMessage({
            fromSessionID: context.sessionID,
            toSessionID: staged.sessionID,
            message: initialPrompt,
            delivery: "wake",
          })
          const materialized = await sessionApi.get({ sessionID: staged.sessionID }).catch(() => null)
          return {
            output: {
              sessionID: staged.sessionID,
              parentID: materialized?.parentID ?? staged.parentID,
              title: materialized?.title ?? staged.title ?? staged.sessionID,
              agent: materialized?.agent ?? staged.agent,
              model: materialized?.model
                ? {
                    providerID: materialized.model.providerID,
                    id: materialized.model.id,
                    ...(materialized.model.variant !== undefined ? { variant: materialized.model.variant } : {}),
                  }
                : staged.model,
              readonly: staged.readonly,
              staged: false,
            },
            content: delivered.downgradedToPark
              ? `Created session ${staged.sessionID}${staged.agent ? ` (agent=${staged.agent})` : ""} and delivered initial prompt (downgraded to park: ${delivered.reason}).`
              : `Created session ${staged.sessionID}${staged.agent ? ` (agent=${staged.agent})` : ""} and delivered initial prompt (${delivered.effectiveDelivery} via ${delivered.method}, hop ${delivered.hop}/${delivered.maxWakeHops}).`,
          }
        }

        if (input.immediate !== true) {
          const staged = hub.stageSession({
            parentID,
            spawnedBy: context.sessionID,
            agent,
            model,
            title: input.title ?? null,
            readonly: input.readonly === true,
          })
          return {
            output: {
              sessionID: staged.sessionID,
              parentID: staged.parentID,
              title: staged.title ?? staged.sessionID,
              agent: staged.agent,
              model: staged.model,
              readonly: staged.readonly,
              staged: true,
            },
            content: `Staged session ${staged.sessionID}${staged.agent ? ` (agent=${staged.agent})` : ""}; will materialize on first send.`,
          }
        }

        const created = await sessionApi.create({
          parentID,
          agent,
          model,
          title: input.title ?? null,
          metadata: {
            [META_KEY_SPAWNED_BY]: context.sessionID,
          },
        })
        hub.markNewlyCreatedEmptySession(created.id)

        let readonly = false
        if (input.readonly === true) {
          const res = await hub.setReadonly({ sessionID: created.id, readonly: true })
          readonly = res.readonly
        }

        return {
          output: {
            sessionID: created.id,
            parentID: created.parentID ?? null,
            title: created.title ?? created.id,
            agent: created.agent ?? null,
            model: created.model
              ? {
                  providerID: created.model.providerID,
                  id: created.model.id,
                  ...(created.model.variant !== undefined ? { variant: created.model.variant } : {}),
                }
              : null,
            readonly,
            staged: false,
          },
          content: `Created session ${created.id}${created.agent ? ` (agent=${created.agent})` : ""}.`,
        }
      },
    })

    editor.add({
      name: "watch",
      description:
        "Subscribe to completion (experimental.idle) of a detached (`parentID: null`), `/btw`, peer, grandchild, or `ses_aut_*` session. Direct children (`parentID === currentSession`) already auto-report their final reply to the current session when idle, so a watch on a direct child is a safe no-op returning `coveredByNativeReport: true` instead of registering a duplicate watch.",
      input: WatchInputSchema,
      output: WatchOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        const targetID = await hub.resolveTargetSessionID(context.sessionID, input.target)
        const staged = hub.getStagedSession(targetID)
        const targetParentID = staged
          ? staged.parentID
          : ((await sessionApi.get({ sessionID: targetID }).catch(() => null))?.parentID ?? null)
        if (resolveNativeAutoReportParentID(targetID, targetParentID) === context.sessionID) {
          // OpenCode already reports this child to us natively. Purge any watch
          // persisted by an older version instead of delivering twice.
          await hub.removeWatch({ watcherID: context.sessionID, targetID }).catch(() => 0)
          return {
            output: {
              watcherID: context.sessionID,
              targetID,
              delivery: input.delivery ?? "wake",
              once: input.once ?? false,
              coveredByNativeReport: true,
            },
            content: `Direct child ${targetID} already auto-reports its final reply to ${context.sessionID} natively when idle; skipped duplicate watch registration.`,
          }
        }
        const record = await hub.addWatch({
          watcherID: context.sessionID,
          targetID,
          delivery: input.delivery ?? "wake",
          once: input.once ?? false,
        })
        return {
          output: {
            watcherID: record.watcherID,
            targetID: record.targetID,
            delivery: record.delivery,
            once: record.once,
            coveredByNativeReport: false,
          },
          content: `Watching ${record.targetID} (delivery=${record.delivery}, once=${record.once}).`,
        }
      },
    })

    editor.add({
      name: "interrupt",
      description:
        "Interrupt a running subagent, `/btw` aside, `/sub` specialist, or peer session (`target`: sessionID or alias from `tools.opencode.session.peers`). Hierarchy jurisdiction: the root session governs its entire tree (descendants, `/btw`, `/sub`, and detached sessions spawned from it) and only touches external top-level peers when `allowPeer: true`; child and aside sessions may ONLY interrupt their own descendants or detached sessions they spawned. Recursively stops active descendants when `cascade` is true (default), discards unmaterialized staged IDs, and never interrupts self or ancestors.",
      input: InterruptInputSchema,
      output: InterruptOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true, pinned: true },
      execute: async (input, context) => {
        const rawTarget = input.target?.trim() || input.sessionID?.trim() || ""
        if (rawTarget.length === 0) {
          throw new Error("tools.opencode.session.interrupt requires `target` (or `sessionID`)")
        }
        const targetID = await hub.resolveTargetSessionID(context.sessionID, rawTarget)

        // 1. Walk caller's ancestor chain to enforce self/ancestor guard and determine caller's root.
        if (targetID === context.sessionID) {
          throw new Error("tools.opencode.session.interrupt cannot interrupt the calling session itself or any of its ancestors")
        }
        const callerSession = await sessionApi.get({ sessionID: context.sessionID }).catch(() => null)
        const callerRootID = callerSession ? await hub.resolveRootSessionID(callerSession) : context.sessionID
        const isRootCaller = context.sessionID === callerRootID

        const callerVisited = new Set<string>([context.sessionID])
        let cursor = callerSession
        if (cursor) {
          const callerMeta = parseSessionMeta(cursor.metadata)
          if (callerMeta?.rootSessionID === targetID) {
            throw new Error("tools.opencode.session.interrupt cannot interrupt the calling session itself or any of its ancestors")
          }
        }
        while (cursor?.parentID && !callerVisited.has(cursor.parentID)) {
          if (cursor.parentID === targetID) {
            throw new Error("tools.opencode.session.interrupt cannot interrupt the calling session itself or any of its ancestors")
          }
          callerVisited.add(cursor.parentID)
          cursor = await sessionApi.get({ sessionID: cursor.parentID }).catch(() => null)
          if (cursor) {
            const meta = parseSessionMeta(cursor.metadata)
            if (meta?.rootSessionID === targetID) {
              throw new Error(
                "tools.opencode.session.interrupt cannot interrupt the calling session itself or any of its ancestors",
              )
            }
          }
        }

        // Helper: check whether `candidateID` has `ancestorID` strictly above it via `parentID`.
        const isStrictDescendantOf = async (
          initialParentID: string | null | undefined,
          ancestorID: string,
        ): Promise<boolean> => {
          const visited = new Set<string>()
          let pid = initialParentID ?? null
          while (pid && !visited.has(pid)) {
            if (pid === ancestorID) return true
            visited.add(pid)
            const parent = await sessionApi.get({ sessionID: pid }).catch(() => null)
            pid = parent?.parentID ?? null
          }
          return false
        }

        // 2. Unmaterialized staged session handling (subject to the same jurisdiction rules).
        const stagedSpec = hub.getStagedSession(targetID)
        if (stagedSpec) {
          const stagedOwnedByCaller =
            stagedSpec.spawnedBy === context.sessionID ||
            (await isStrictDescendantOf(stagedSpec.parentID, context.sessionID))
          if (!stagedOwnedByCaller) {
            if (!isRootCaller) {
              throw new Error(
                `tools.opencode.session.interrupt denied: child/aside session ${context.sessionID} may only interrupt its own descendants or sessions it spawned (target=${targetID})`,
              )
            }
            const inCallerTree =
              (await isStrictDescendantOf(stagedSpec.parentID, callerRootID)) ||
              (await hub.resolveRootSessionIDByID(stagedSpec.spawnedBy)) === callerRootID
            if (!inCallerTree && input.allowPeer !== true) {
              throw new Error(
                `tools.opencode.session.interrupt denied: staged session ${targetID} belongs to another session tree; pass allowPeer: true to interrupt external peers`,
              )
            }
          }

          hub.discardStagedSession(targetID)
          await hub.removeWatch({ watcherID: context.sessionID, targetID }).catch(() => 0)
          return {
            output: {
              targetID,
              interrupted: false,
              interruptedSessionIDs: [],
              stagedDiscarded: true,
            },
            content: `Discarded unmaterialized staged session ${targetID}.`,
          }
        }

        // 3. Materialized session: verify existence and enforce hierarchy jurisdiction.
        const targetSession = await sessionApi.get({ sessionID: targetID })
        const spawnedBy =
          typeof targetSession.metadata?.[META_KEY_SPAWNED_BY] === "string"
            ? (targetSession.metadata[META_KEY_SPAWNED_BY] as string)
            : null

        if (!isRootCaller) {
          const allowedForNonRoot =
            spawnedBy === context.sessionID || (await isStrictDescendantOf(targetSession.parentID, context.sessionID))
          if (!allowedForNonRoot) {
            throw new Error(
              `tools.opencode.session.interrupt denied: child/aside session ${context.sessionID} may only interrupt its own descendants or sessions it spawned (target=${targetID})`,
            )
          }
        } else {
          const targetRootID = await hub.resolveRootSessionID(targetSession)
          let belongsToRootTree = targetRootID === callerRootID
          if (!belongsToRootTree && spawnedBy) {
            belongsToRootTree =
              spawnedBy === callerRootID || (await hub.resolveRootSessionIDByID(spawnedBy)) === callerRootID
          }
          if (!belongsToRootTree && input.allowPeer !== true) {
            throw new Error(
              `tools.opencode.session.interrupt denied: target ${targetID} belongs to an external session tree (root=${targetRootID}); pass allowPeer: true to interrupt external peers`,
            )
          }
        }

        const cascade = input.cascade !== false
        const interruptedSessionIDs: string[] = []
        const seen = new Set<string>()

        const stopSubtree = async (sessionID: string, isRootTarget: boolean): Promise<boolean> => {
          if (seen.has(sessionID)) return false
          seen.add(sessionID)
          const res = await sessionApi.interrupt({
            sessionID,
            ...(isRootTarget && input.resume !== undefined ? { resume: input.resume } : {}),
          })
          if (res.interrupted) {
            interruptedSessionIDs.push(sessionID)
          }
          if (cascade) {
            const children = await hub.listAllNonArchivedSessions(undefined, sessionID)
            await Promise.all(children.map((child) => stopSubtree(child.id, false)))
          }
          return res.interrupted
        }

        const rootInterrupted = await stopSubtree(targetID, true)
        const interrupted = rootInterrupted || interruptedSessionIDs.length > 0

        return {
          output: {
            targetID,
            interrupted,
            interruptedSessionIDs,
            stagedDiscarded: false,
          },
          content: interrupted
            ? `Interrupted ${interruptedSessionIDs.length} session(s) starting at ${targetID}: ${interruptedSessionIDs.join(", ")}.`
            : `Session ${targetID} was already idle (0 active executions interrupted).`,
        }
      },
    })

    // --- Standard Code Mode Tools ---

    editor.add({
      name: "list",
      description:
        "List sessions from the SQLite store with filtering by project (defaults to current project; pass '*' for all projects), parentID, archive/aside visibility, time bounds, and cursor pagination.",
      input: ListInputSchema,
      output: ListOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true },
      execute: async (input) => {
        const reader = await getReader()
        const project = input.project === "*" ? undefined : (input.project ?? location.directory)
        const output = reader.list({
          ...(project !== undefined ? { project } : {}),
          ...(input.parentID !== undefined ? { parentID: input.parentID } : {}),
          ...(input.includeArchived !== undefined ? { includeArchived: input.includeArchived } : {}),
          ...(input.includeAsides !== undefined ? { includeAsides: input.includeAsides } : {}),
          ...(input.from !== undefined ? { from: input.from } : {}),
          ...(input.until !== undefined ? { until: input.until } : {}),
          ...(input.order !== undefined ? { order: input.order } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        })
        return {
          output,
          content: `Listed ${output.items.length} session(s).`,
        }
      },
    })

    editor.add({
      name: "info",
      description:
        "Get quantitative overview of a session (metadata, lineage, aside info, message counts by type, token usage, and cost) without dumping transcript body.",
      input: InfoInputSchema,
      output: InfoOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true },
      execute: async (input, context) => {
        const sessionID = await hub.resolveTargetSessionID(context.sessionID, input.sessionID)
        const reader = await getReader()
        const output = reader.info(sessionID)
        return {
          output,
          content: `Session ${output.sessionID} (${output.title}): ${output.messageCounts.total} message(s).`,
        }
      },
    })

    editor.add({
      name: "search",
      description:
        "Literal substring search across session transcripts with view filters (includeTools, includeReasoning, includeInjected, includeSystem, includeCompaction) and cursor pagination.",
      input: SearchInputSchema,
      output: SearchOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true },
      execute: async (input, context) => {
        const reader = await getReader()
        const resolvedSessionID =
          input.sessionID !== undefined
            ? await hub.resolveTargetSessionID(context.sessionID, input.sessionID)
            : undefined
        const resolvedProject =
          input.project === "*"
            ? undefined
            : input.project !== undefined
              ? input.project
              : resolvedSessionID === undefined
                ? location.directory
                : undefined

        const output = reader.search({
          query: input.query,
          ...(resolvedSessionID !== undefined ? { sessionID: resolvedSessionID } : {}),
          ...(resolvedProject !== undefined ? { project: resolvedProject } : {}),
          ...(input.caseSensitive !== undefined ? { caseSensitive: input.caseSensitive } : {}),
          ...(input.includeArchived !== undefined ? { includeArchived: input.includeArchived } : {}),
          ...(input.includeTools !== undefined ? { includeTools: input.includeTools } : {}),
          ...(input.includeReasoning !== undefined ? { includeReasoning: input.includeReasoning } : {}),
          ...(input.includeInjected !== undefined ? { includeInjected: input.includeInjected } : {}),
          ...(input.includeSystem !== undefined ? { includeSystem: input.includeSystem } : {}),
          ...(input.includeCompaction !== undefined ? { includeCompaction: input.includeCompaction } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
          ...(input.cursor !== undefined ? { cursor: input.cursor } : {}),
        })
        return {
          output,
          content: `Found ${output.hits.length} hit(s) for "${input.query}".`,
        }
      },
    })

    editor.add({
      name: "unwatch",
      description:
        "Remove completion watches registered by the current session for a target sessionID (or '*' to remove all watches for the current session).",
      input: UnwatchInputSchema,
      output: UnwatchOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true },
      execute: async (input, context) => {
        const targetID =
          input.target === "*"
            ? "*"
            : await hub.resolveTargetSessionID(context.sessionID, input.target).catch(() => input.target)
        const removed = await hub.removeWatch({
          watcherID: context.sessionID,
          targetID,
        })
        return {
          output: {
            watcherID: context.sessionID,
            removed,
          },
          content: `Removed ${removed} watch(es) for ${targetID}.`,
        }
      },
    })

    editor.add({
      name: "wait",
      description:
        "Synchronously wait until a target session becomes idle. Useful in Code Mode when a script needs downstream results before continuing.",
      input: WaitInputSchema,
      output: WaitOutputSchema,
      options: { namespace: SESSION_NAMESPACE, codemode: true },
      execute: async (input, context) => {
        const sessionID = await hub.resolveTargetSessionID(context.sessionID, input.sessionID)
        await sessionApi.wait({ sessionID })
        return {
          output: {
            sessionID,
            idle: true,
          },
          content: `Session ${sessionID} is now idle.`,
        }
      },
    })
  })
}
