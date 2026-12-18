#!/usr/bin/env node
/**
 * qa/e2e.mjs — Isolated end-to-end QA driver for opencode-session (o3p.session)
 * against the official OpenCode v2 binary with a loopback mock provider.
 *
 * Uses isolated HOME/XDG/DB/port in /tmp/opencode; never touches running services or user config.
 */
import assert from "node:assert/strict"
import { execFileSync, spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import http from "node:http"
import net from "node:net"
import { join, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as pause } from "node:timers/promises"

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const binary = process.env.OPENCODE_V2_BINARY ?? "opencode"

async function waitFor(label, check, timeoutMs = 30_000, intervalMs = 250) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await check().catch(() => false)
    if (value) return value
    if (Date.now() >= deadline) throw new Error(`timeout waiting for ${label}`)
    await pause(intervalMs)
  }
}

const captures = []
const plans = new Map()
const hangingGates = new Map()

const mock = http.createServer(async (req, res) => {
  try {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"))
    const messages = body.messages ?? []
    const textOf = (content) =>
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content.map((part) => part?.text ?? "").join("\n")
          : JSON.stringify(content)
    const system = messages
      .filter((m) => m.role === "system")
      .map((m) => textOf(m.content))
      .join("\n")
    const tools = (body.tools ?? []).map((t) => t?.function?.name).filter(Boolean)
    const kind = system.includes("You are a title generator.") ? "title" : "primary"
    const allUserText = messages
      .filter((m) => m.role === "user" || m.role === "tool")
      .map((m) => textOf(m.content))
      .join("\n")
    const caseMatches = [...allUserText.matchAll(/QA_CASE=([a-z0-9_-]+)/g)]
    const caseName = caseMatches.at(-1)?.[1] ?? null

    const capture = { seq: captures.length, kind, caseName, tools, system, messages, stream: Boolean(body.stream) }
    captures.push(capture)

    if (kind === "title") {
      return respond(res, body, { text: "QA Session Title" })
    }
    const queue = caseName ? plans.get(caseName) : undefined
    const step = queue?.shift()
    if (!step) {
      return respond(res, body, { text: `DEFAULT_REPLY_FOR_${caseName ?? "UNKNOWN"}` })
    }
    const resolved = typeof step === "function" ? step(capture) : step
    if (resolved?.hang) {
      let settled = false
      const gate = {
        aborted: false,
        release: () => {
          if (settled) return
          settled = true
          res.end()
        },
      }
      hangingGates.set(resolved.hang, gate)
      req.on("close", () => {
        if (!settled) {
          gate.aborted = true
          settled = true
        }
      })
      res.writeHead(200, { "content-type": "text/event-stream" })
      res.write(
        `data: ${JSON.stringify({
          id: "qa-hang-chunk",
          object: "chat.completion.chunk",
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: { role: "assistant", content: "working..." }, finish_reason: null }],
        })}\n\n`,
      )
      return
    }
    return respond(res, body, resolved)
  } catch (err) {
    res.writeHead(500, { "content-type": "text/plain" })
    res.end(String(err))
  }
})

function respond(res, body, answer) {
  const calls = answer.calls?.map((call, index) => ({
    index,
    id: `call_${randomUUID().replaceAll("-", "")}`,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
  }))
  const usage = { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 }
  if (!body.stream) {
    res.writeHead(200, { "content-type": "application/json" })
    res.end(
      JSON.stringify({
        id: `chatcmpl_${randomUUID()}`,
        object: "chat.completion",
        model: body.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content: answer.text ?? null, ...(calls ? { tool_calls: calls } : {}) },
            finish_reason: calls ? "tool_calls" : "stop",
          },
        ],
        usage,
      }),
    )
    return
  }
  res.writeHead(200, { "content-type": "text/event-stream" })
  const emit = (delta, finish = null) =>
    res.write(
      `data: ${JSON.stringify({
        id: "qa-chunk",
        object: "chat.completion.chunk",
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason: finish }],
        ...(finish ? { usage } : {}),
      })}\n\n`,
    )
  emit({ role: "assistant" })
  emit(calls ? { tool_calls: calls } : { content: answer.text ?? "" })
  emit({}, calls ? "tool_calls" : "stop")
  res.end("data: [DONE]\n\n")
}

async function main() {
  mkdirSync("/tmp/opencode", { recursive: true })
  const sandbox = mkdtempSync("/tmp/opencode/qa-o3p-session-")
  let serverProc
  try {
    const dirs = Object.fromEntries(
      ["home", "config", "data", "state", "cache", "tmp", "project"].map((n) => [n, join(sandbox, n)]),
    )
    for (const d of Object.values(dirs)) mkdirSync(d, { recursive: true })
    execFileSync("git", ["init", "-q"], { cwd: dirs.project })

    mock.listen(0, "127.0.0.1")
    await once(mock, "listening")
    const mockPort = mock.address().port

    const dbPath = join(dirs.data, "qa.db")
    const config = {
      $schema: "https://opencode.ai/config.json",
      model: "mock/qa-model",
      permission: "allow",
      update: "disable",
      snapshots: false,
      plugins: [
        {
          package: repo,
          options: {
            maxWakeHops: 3,
            btwReadonlyByDefault: true,
            enableSessionTools: true,
            dbPath,
          },
        },
      ],
      provider: {
        mock: {
          name: "Mock",
          id: "mock",
          env: [],
          npm: "@ai-sdk/openai-compatible",
          models: {
            "qa-model": {
              id: "qa-model",
              name: "qa-model",
              attachment: false,
              reasoning: false,
              temperature: false,
              tool_call: true,
              release_date: "2026-01-01",
              limit: { context: 128000, output: 16000 },
              cost: { input: 0, output: 0 },
              options: {},
            },
          },
          options: {
            apiKey: "qa-key",
            baseURL: `http://127.0.0.1:${mockPort}/v1`,
          },
        },
      },
    }
    writeFileSync(join(dirs.config, "opencode.json"), JSON.stringify(config, null, 2))

    const freeSrv = net.createServer().listen(0, "127.0.0.1")
    await once(freeSrv, "listening")
    const port = freeSrv.address().port
    await new Promise((r) => freeSrv.close(r))

    const password = randomUUID()
    const env = {
      PATH: process.env.PATH,
      HOME: dirs.home,
      USERPROFILE: dirs.home,
      OPENCODE_TEST_HOME: dirs.home,
      XDG_CONFIG_HOME: dirs.config,
      XDG_DATA_HOME: dirs.data,
      XDG_STATE_HOME: dirs.state,
      XDG_CACHE_HOME: dirs.cache,
      TMPDIR: dirs.tmp,
      OPENCODE_CONFIG_DIR: dirs.config,
      OPENCODE_DB: dbPath,
      OPENCODE_PASSWORD: password,
      OPENCODE_SERVER_PASSWORD: password,
      OPENCODE_DISABLE_EXTERNAL_SKILLS: "1",
      OPENCODE_DISABLE_CLAUDE_CODE_SKILLS: "1",
      OPENCODE_DISABLE_AUTOUPDATE: "1",
      OPENCODE_DISABLE_MODELS_FETCH: "1",
      OPENCODE_AUTH_CONTENT: "{}",
      NO_COLOR: "1",
    }

    const version = execFileSync(binary, ["--version"], { env, encoding: "utf8" }).trim()
    console.log(`[qa] host version: ${version}`)

    let hostLogs = ""
    serverProc = spawn(binary, ["serve", "--hostname", "127.0.0.1", "--port", String(port)], {
      env,
      cwd: dirs.project,
      stdio: ["ignore", "pipe", "pipe"],
    })
    serverProc.stdout.on("data", (c) => (hostLogs += c.toString()))
    serverProc.stderr.on("data", (c) => (hostLogs += c.toString()))

    const api = async (endpoint, method = "GET", body, allowError = false) => {
      const url = new URL(endpoint, `http://127.0.0.1:${port}`)
      url.searchParams.set("location[directory]", dirs.project)
      const res = await fetch(url, {
        method,
        headers: {
          authorization: `Basic ${Buffer.from(`opencode:${password}`).toString("base64")}`,
          "content-type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      const text = await res.text()
      let json = null
      try {
        json = text ? JSON.parse(text) : null
      } catch {
        json = text
      }
      if (!allowError && !res.ok) {
        throw new Error(`${method} ${endpoint} failed (${res.status}): ${text.slice(0, 300)}\nHost logs:\n${hostLogs.slice(-800)}`)
      }
      return { status: res.status, ok: res.ok, json }
    }

    await waitFor("server up", async () => (await api("/api/plugin", "GET", undefined, true)).ok)
    const plugins = await waitFor("o3p.session active", async () => {
      const list = (await api("/api/plugin")).json.data
      const hit = list.find((p) => p.id === "o3p.session" && p.state?.status === "active")
      return hit ? list : false
    })
    const ourPlugin = plugins.find((p) => p.id === "o3p.session")
    assert.equal(ourPlugin.features.server, true, "server feature should be true")
    assert.equal(ourPlugin.features.tui, true, "tui feature should be true")
    console.log("[pass] 1. plugin activated with server=true & tui=true")

    // Case 2: Main session sees pinned Code Mode tools.opencode.session.* inline + <o3p-session-os>
    // AND executes Code Mode script calling create -> send -> watch -> peers -> read!
    const rootSession = (await api("/api/session", "POST", { location: { directory: dirs.project }, title: "Root Main" })).json.data

    plans.set("direct_child_worker", [{ text: "DIRECT_CHILD_AUTO_REPORT_99" }])
    plans.set("direct_child_inline", [{ text: "DIRECT_CHILD_INLINE_77" }])
    plans.set("child_worker", [{ text: "CHILD_DELEGATED_RESULT_42" }])
    plans.set("codemode_e2e", [
      {
        calls: [
          {
            name: "execute",
            args: {
              code: `
                // 1) Habitual UNGUARDED create -> watch -> send -> wait on a direct child.
                const direct = await tools.opencode.session.create({ agent: "explore", title: "QA Direct Staged" });
                const directWatch = await tools.opencode.session.watch({ target: direct.sessionID, once: true });
                const directSend = await tools.opencode.session.send({
                  to: direct.sessionID,
                  message: "QA_CASE=direct_child_worker Report staged child",
                  delivery: "wake"
                });
                await tools.opencode.session.wait({ sessionID: direct.sessionID });

                // 2) Inline send({ create }) -> watch -> wait: direct child watch is still a covered no-op.
                const inline = await tools.opencode.session.send({
                  create: { agent: "explore", title: "QA Direct Inline" },
                  message: "QA_CASE=direct_child_inline Report inline child",
                  delivery: "wake"
                });
                const inlineWatch = await tools.opencode.session.watch({ target: inline.toSessionID, once: true });
                await tools.opencode.session.wait({ sessionID: inline.toSessionID });

                // 3) Detached session (parentID: null): watch delivers a real completion notice.
                const detached = await tools.opencode.session.create({ agent: "explore", title: "QA Detached", parentID: null });
                const detachedWatch = await tools.opencode.session.watch({ target: detached.sessionID, once: true, delivery: "park" });
                const sent = await tools.opencode.session.send({
                  to: detached.sessionID,
                  message: "QA_CASE=child_worker Compute 6*7",
                  delivery: "wake"
                });
                await tools.opencode.session.wait({ sessionID: detached.sessionID });

                const peerInfo = await tools.opencode.session.peers({});
                const sliced = await tools.opencode.session.read({ sessionID: detached.sessionID, offset: -5, limit: 5 });
                const listOut = await tools.opencode.session.list({});
                return {
                  directCovered: directWatch.coveredByNativeReport,
                  inlineCovered: inlineWatch.coveredByNativeReport,
                  detachedCovered: detachedWatch.coveredByNativeReport,
                  directSendMethod: directSend.method,
                  inlineSendMethod: inline.method,
                  createdID: detached.sessionID,
                  sentMethod: sent.method,
                  peersCount: peerInfo.peers.length,
                  slicedCount: sliced.totalMessages,
                  listedCount: listOut.items.length
                };
              `,
            },
          },
        ],
      },
      { text: "MAIN_CODEMODE_COMPLETED" },
    ])

    await api(`/api/session/${rootSession.id}/prompt`, "POST", { text: "QA_CASE=codemode_e2e Run orchestration" })
    await api(`/api/experimental/session/${rootSession.id}/wait`, "POST")

    const mainCap = captures.find((c) => c.caseName === "codemode_e2e")
    assert(mainCap, "captured main session request")
    for (const pinnedName of [
      "tools.opencode.session.peers",
      "tools.opencode.session.send",
      "tools.opencode.session.read",
      "tools.opencode.session.create",
      "tools.opencode.session.watch",
      "tools.opencode.session.interrupt",
    ]) {
      assert(mainCap.system.includes(pinnedName), `Code Mode catalog should inline pinned signature ${pinnedName}`)
    }
    assert(mainCap.system.includes("<o3p-session-os>"), "system prompt should include <o3p-session-os> guidance")
    console.log("[pass] 2. pinned tools.opencode.session.* signatures & <o3p-session-os> exposed inline in Code Mode")

    const mainSecondCap = captures.filter((c) => c.caseName === "codemode_e2e").at(-1)
    const toolResultMsg = mainSecondCap.messages.find((m) => m.role === "tool")
    const toolText = typeof toolResultMsg?.content === "string" ? toolResultMsg.content : JSON.stringify(toolResultMsg?.content)
    assert(toolText.includes("directCovered"), `Code Mode result should succeed, got: ${toolText}`)
    for (const expected of [
      '"directCovered":true',
      '"inlineCovered":true',
      '"detachedCovered":false',
      '"sentMethod":"prompt"',
    ]) {
      assert(
        toolText.includes(expected) || toolText.includes(expected.replace(":", ": ")),
        `Code Mode result should contain ${expected}, got: ${toolText}`,
      )
    }

    const messageText = (m) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content))
    const mainTexts = mainSecondCap.messages.map(messageText)
    const backgroundReports = mainTexts.filter((t) => t.includes('<background-result kind="subagent"'))
    const watchNotices = mainTexts.filter((t) => t.includes("<session_watch_notice"))
    assert.equal(
      backgroundReports.filter((t) => t.includes("DIRECT_CHILD_AUTO_REPORT_99")).length,
      1,
      "direct child final text must arrive in exactly one <background-result kind=\"subagent\"> report",
    )
    assert.equal(
      watchNotices.filter((t) => t.includes("DIRECT_CHILD_AUTO_REPORT_99")).length,
      0,
      "direct child must never also deliver a duplicate <session_watch_notice>",
    )
    assert.equal(
      watchNotices.filter((t) => t.includes("CHILD_DELEGATED_RESULT_42")).length,
      1,
      "detached session result must arrive in exactly one <session_watch_notice>",
    )

    const directChildCap = captures.find((c) => c.caseName === "direct_child_worker")
    const directChildTexts = (directChildCap?.messages ?? []).map(messageText).join("\n")
    assert(directChildTexts.includes("<session_message_notice>"), "Direct child envelope must carry a session_message_notice")
    assert(
      directChildTexts.includes(
        "Your final assistant response at the end of this turn is automatically reported back to your parent session",
      ),
      "Direct child envelope must state automatic parent reporting",
    )
    const inlineChildCap = captures.find((c) => c.caseName === "direct_child_inline")
    assert(
      (inlineChildCap?.messages ?? []).map(messageText).join("\n").includes("automatically reported back to your parent session"),
      "Inline-created direct child envelope must state automatic parent reporting",
    )
    const detachedCap = captures.find((c) => c.caseName === "child_worker")
    const detachedTexts = (detachedCap?.messages ?? []).map(messageText).join("\n")
    assert(detachedTexts.includes("<session_message_notice>"), "Detached session envelope must carry a session_message_notice")
    assert(detachedTexts.includes("NOT sent back automatically"), "Detached session envelope must state non-automatic reporting")
    console.log(
      "[pass] 3. unguarded create/inline-send -> watch -> send -> wait works for direct children (coveredByNativeReport=true); detached watch returns false",
    )
    console.log(
      "[pass] 4. exact-once delivery: direct child auto-report only in <background-result>, detached result only in <session_watch_notice>",
    )

    // Case 3: Forked /btw aside + RPC registerAside + Readonly Lock + Unlock + Handoff
    const forked = (await api(`/api/session/${rootSession.id}/fork`, "POST", {})).json.data
    const callPluginRpc = async (method, input) => {
      const r1 = await api(`/api/rpc/o3p.session/${method}`, "POST", { input }, true)
      if (r1.ok) return r1
      const r2 = await api(`/api/rpc/o3p.session/${method}`, "POST", input, true)
      assert(r2.ok, `RPC ${method} failed: ${JSON.stringify(r2.json)}`)
      return r2
    }

    await callPluginRpc("registerAside", {
      sessionID: forked.id,
      rootSessionID: rootSession.id,
      kind: "btw",
      label: "Check auth middleware",
    })
    // Mirror TUI's `client.session.update({ archived: true })` (upstream server plugin host.ts ignores `archived`)
    await api(`/api/session/${forked.id}`, "PATCH", { archived: true })
    console.log("[pass] 5a. Plugin RPC registerAside + HTTP archive succeeded")

    // Verify forked session is archived (hidden from top-level archived=false list)
    const activeTopSessions = (await api("/api/session?archived=false&parentID=null")).json.data
    assert(!activeTopSessions.some((s) => s.id === forked.id), "forked /btw aside must be hidden from top-level session list")
    console.log("[pass] 5b. forked /btw aside hidden from top-level /sessions list via archived=true")

    // Prompt the forked aside while readonly=true: verify write/edit stripped, shell/read kept!
    plans.set("btw_readonly", [{ text: "BTW_READONLY_CONCLUSION" }])
    await api(`/api/session/${forked.id}/prompt`, "POST", { text: "QA_CASE=btw_readonly Inspect git status" })
    await api(`/api/experimental/session/${forked.id}/wait`, "POST")

    const btwCap = captures.find((c) => c.caseName === "btw_readonly")
    assert(btwCap, "captured /btw aside model request")
    assert(!btwCap.tools.includes("write"), "write tool must be blocked in readonly /btw aside")
    assert(!btwCap.tools.includes("edit"), "edit tool must be blocked in readonly /btw aside")
    assert(btwCap.tools.includes("shell") || btwCap.tools.includes("bash"), "shell tool must remain available in readonly /btw aside")
    assert(btwCap.tools.includes("read"), "read tool must remain available in readonly /btw aside")
    assert(btwCap.system.includes("<o3p-aside-readonly>"), "readonly system notice must be injected")
    console.log("[pass] 6. /btw aside readonly lock blocks write/edit while keeping shell & read")

    // Case 4: Unlock readonly -> verify write & edit tools return!
    await callPluginRpc("setReadonly", { sessionID: forked.id, readonly: false })
    plans.set("btw_unlocked", [{ text: "BTW_UNLOCKED_DONE" }])
    await api(`/api/session/${forked.id}/prompt`, "POST", { text: "QA_CASE=btw_unlocked Now fix typo" })
    await api(`/api/experimental/session/${forked.id}/wait`, "POST")
    const unlockedCap = captures.find((c) => c.caseName === "btw_unlocked")
    assert(unlockedCap.tools.includes("write") && unlockedCap.tools.includes("edit"), "unlocked aside restores write & edit")
    console.log("[pass] 7. unlocking /btw aside restores write & edit tools immediately")

    // Case 5: While rootSession is IDLE, call handoff(delivery='park') -> sits quietly in inbox with 0 model calls!
    const modelCallsBeforeHandoff = captures.length
    await callPluginRpc("handoff", {
      fromSessionID: forked.id,
      toSessionID: rootSession.id,
      delivery: "park",
    })
    await pause(400)
    assert.equal(captures.length, modelCallsBeforeHandoff, "park handoff on idle root must NOT wake model")
    const idleInbox = (await api(`/api/session/${rootSession.id}/inbox`)).json.data
    assert(
      idleInbox.some((item) => JSON.stringify(item).includes("BTW_UNLOCKED_DONE")),
      "park handoff must sit in idle rootSession's inbox waiting for next user turn",
    )
    console.log("[pass] 8. handoff(delivery='park') queues into idle root inbox with 0 extra model turns")

    // Case 6: tools.opencode.session.interrupt stops a live streaming subagent child via alias & delivers cancelled report!
    const interruptRoot = (await api("/api/session", "POST", { location: { directory: dirs.project }, title: "Interrupt Main" })).json.data
    plans.set("hanging_subagent", [{ hang: "subagent_1" }])
    plans.set("interrupt_driver", [
      {
        calls: [
          {
            name: "subagent",
            args: {
              agent: "explore",
              description: "Long running explore",
              prompt: "QA_CASE=hanging_subagent Investigate forever",
            },
          },
        ],
      },
      { text: "SPAWNED_SUBAGENT_ACK" },
      {
        calls: [
          {
            name: "execute",
            args: {
              code: `
                const tree = await tools.opencode.session.peers({});
                const child = tree.peers.find((p) => p.relation === "subagent");
                const out = await tools.opencode.session.interrupt({ target: child.alias });
                await tools.opencode.session.wait({ sessionID: child.sessionID });
                return { alias: child.alias, statusBefore: child.status, out };
              `,
            },
          },
        ],
      },
      { text: "INTERRUPT_DRIVER_DONE" },
    ])

    await api(`/api/session/${interruptRoot.id}/prompt`, "POST", { text: "QA_CASE=interrupt_driver Launch child" })
    await waitFor("hanging_subagent stream started", async () => hangingGates.has("subagent_1"))
    await api(`/api/experimental/session/${interruptRoot.id}/wait`, "POST")

    await api(`/api/session/${interruptRoot.id}/prompt`, "POST", { text: "QA_CASE=interrupt_driver Now cancel it" })
    await api(`/api/experimental/session/${interruptRoot.id}/wait`, "POST")

    const interruptCaps = captures.filter((c) => c.caseName === "interrupt_driver")
    const finalInterruptCap = interruptCaps.at(-1)
    const finalInterruptTexts = (finalInterruptCap?.messages ?? []).map(messageText).join("\n")
    assert(
      finalInterruptTexts.includes('"interrupted":true') || finalInterruptTexts.includes('"interrupted": true'),
      `tools.opencode.session.interrupt should report interrupted=true, got: ${finalInterruptTexts}`,
    )
    const rootInboxOrHistory = [
      finalInterruptTexts,
      JSON.stringify((await api(`/api/session/${interruptRoot.id}/inbox`)).json.data),
      JSON.stringify((await api(`/api/session/${interruptRoot.id}/context`)).json.data),
    ].join("\n")
    assert(
      rootInboxOrHistory.includes('state="cancelled"') || rootInboxOrHistory.includes("Subagent cancelled"),
      "interrupted subagent must settle as cancelled without hanging",
    )
    console.log("[pass] 9. tools.opencode.session.interrupt aborts a live streaming subagent by alias & settles state=\"cancelled\"")

    // Case 7: Guardrails on creation (create & send({ create })) — missing agent rejected,
    // subagent allowlist (general -> explore allowed, general -> general/build denied),
    // tail-anchored read({ limit: 1 }), creatable agents advertised in <o3p-session-os>,
    // and mesh send({ to: "root" }) from subagent to an existing primary session stays allowed.
    const guardRoot = (await api("/api/session", "POST", { location: { directory: dirs.project }, title: "Guard Root" })).json.data
    plans.set("sub_guard_probe", [
      {
        calls: [
          {
            name: "execute",
            args: {
              code: `
                let missingErr = null;
                try {
                  await tools.opencode.session.send({ create: { title: "Missing Agent" }, message: "nope" });
                } catch (err) {
                  missingErr = String(err?.message ?? err);
                }
                let spawnPrimaryErr = null;
                try {
                  await tools.opencode.session.create({ agent: "build", title: "Sub Spawn Build" });
                } catch (err) {
                  spawnPrimaryErr = String(err?.message ?? err);
                }
                let inlinePrimaryErr = null;
                try {
                  await tools.opencode.session.send({ create: { agent: "build", title: "Sub Inline Build" }, message: "nope" });
                } catch (err) {
                  inlinePrimaryErr = String(err?.message ?? err);
                }
                let spawnGeneralErr = null;
                try {
                  await tools.opencode.session.create({ agent: "general", title: "Sub Spawn General" });
                } catch (err) {
                  spawnGeneralErr = String(err?.message ?? err);
                }
                // general IS allowed to create explore (default allowlist)
                const subExplore = await tools.opencode.session.create({ agent: "explore", title: "Allowed Explore" });
                const toRoot = await tools.opencode.session.send({ to: "root", message: "mesh ping to root", delivery: "park" });
                return { missingErr, spawnPrimaryErr, inlinePrimaryErr, spawnGeneralErr, subExploreAgent: subExplore.agent, toRootSessionID: toRoot.toSessionID };
              `,
            },
          },
        ],
      },
      { text: "SUB_GUARD_PROBE_DONE" },
    ])
    plans.set("guard_driver", [
      {
        calls: [
          {
            name: "execute",
            args: {
              code: `
                let primaryMissingErr = null;
                try {
                  await tools.opencode.session.create({ title: "No Agent" });
                } catch (err) {
                  primaryMissingErr = String(err?.message ?? err);
                }
                // Primary caller CAN create another primary-agent session (e.g. build -> build).
                const peerPrimary = await tools.opencode.session.create({ agent: "build", parentID: null, title: "Peer Primary" });
                // Spawn a general subagent (which has execute) to verify allowlist, primary block, and mesh send({ to: "root" }).
                const sub = await tools.opencode.session.send({
                  create: { agent: "general", title: "Guard Probe Sub" },
                  message: "QA_CASE=sub_guard_probe Run guardrail checks",
                  delivery: "wake"
                });
                await tools.opencode.session.wait({ sessionID: sub.toSessionID });
                // Omitted offset with limit=1 must return the newest message (SUB_GUARD_PROBE_DONE), not the opening message.
                const tailOne = await tools.opencode.session.read({ sessionID: sub.toSessionID, limit: 1 });
                const subSlice = await tools.opencode.session.read({ sessionID: sub.toSessionID, offset: -4, limit: 4, includeTools: true });
                return {
                  primaryMissingErr,
                  peerPrimaryAgent: peerPrimary.agent,
                  tailOneTexts: tailOne.messages.flatMap((m) => m.blocks.map((b) => b.text)),
                  subToolTexts: subSlice.messages.flatMap((m) => m.blocks.map((b) => b.text))
                };
              `,
            },
          },
        ],
      },
      { text: "GUARD_DRIVER_DONE" },
    ])

    await api(`/api/session/${guardRoot.id}/prompt`, "POST", { text: "QA_CASE=guard_driver Verify guardrails" })
    await api(`/api/experimental/session/${guardRoot.id}/wait`, "POST")

    const guardCaps = captures.filter((c) => c.messages.some((m) => messageText(m).includes("QA_CASE=guard_driver")))
    assert(
      guardCaps[0]?.system.includes("Available `agent` values for `create`:"),
      "primary <o3p-session-os> must advertise creatable agent IDs",
    )
    const subGuardCap = captures.find((c) => c.caseName === "sub_guard_probe")
    assert(
      subGuardCap?.system.includes("Available `agent` values for `create`: `explore` (subagent)."),
      `general <o3p-session-os> should advertise only explore as creatable, got: ${subGuardCap?.system}`,
    )
    const guardToolMsg = guardCaps.flatMap((c) => c.messages).find((m) => m.role === "tool")
    const guardToolText = typeof guardToolMsg?.content === "string" ? guardToolMsg.content : JSON.stringify(guardToolMsg?.content ?? "")
    const guardResult = JSON.parse(guardToolText)
    assert.equal(guardResult.peerPrimaryAgent, "build", `primary should be able to create primary: ${guardToolText}`)
    assert(guardResult.primaryMissingErr && guardResult.primaryMissingErr.includes("agent"), `missing agent on primary create must fail: ${guardToolText}`)
    assert(
      guardResult.tailOneTexts.some((t) => t.includes("SUB_GUARD_PROBE_DONE")),
      `read({ limit: 1 }) without offset must return the newest tail message, got: ${JSON.stringify(guardResult.tailOneTexts)}`,
    )
    const subJoined = guardResult.subToolTexts.join("\n")
    assert(subJoined.includes("create.agent: Missing key"), `missing agent on send({create}) must fail schema validation: ${subJoined}`)
    assert(subJoined.includes("tools.opencode.session.create denied: caller general (mode=subagent)"), `subagent creating primary via create must be denied: ${subJoined}`)
    assert(subJoined.includes("tools.opencode.session.send denied: caller general (mode=subagent)"), `subagent creating primary via send({create}) must be denied: ${subJoined}`)
    assert(subJoined.includes('subagent general cannot create'), `general creating general must be denied by allowlist: ${subJoined}`)
    assert(subJoined.includes('subExploreAgent') && subJoined.includes('explore'), `general creating explore must succeed: ${subJoined}`)
    assert(subJoined.includes(guardRoot.id), `subagent mesh send({ to: "root" }) must remain allowed: ${subJoined}`)
    console.log("[pass] 10. allowlist, tree cap, creatable-agent prompt discovery & tail-anchored read verified live")

    console.log("\nALL E2E SERVER & CODEMODE CHECKS PASSED!")
  } finally {
    if (serverProc) {
      serverProc.kill("SIGTERM")
      await once(serverProc, "exit").catch(() => undefined)
    }
    mock.close()
    rmSync(sandbox, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error("[FAIL]", err)
  process.exit(1)
})
