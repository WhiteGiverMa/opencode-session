# opencode-session

[English](README.en.md) | 简体中文

面向 OpenCode v2（推荐 `v2.6.3+`，兼容 `>= 2.3.0`）的官方会话工具增强与 TUI 会话工作区插件（`o3p.session`）：直接收敛并增强官方 Code Mode `tools.opencode.session.*` 命名空间，同时把 `/btw` 升级为可流式追问、防误关丢失的平行时空分身，提供可拖拽调宽与全屏切换的右侧分屏子代理微操台与全树会话管理。

## 与 OpenCode 官方 `opencode.session.*` 的关系

插件不再另起炉灶暴露第二套会话命名空间，而是直接挂载到官方 `opencode.session` 命名空间之上，让模型在 Code Mode 中只面对一套统一工具：

| 分类 | 工具 | 说明 |
| --- | --- | --- |
| 原地增强（覆盖原生） | `create`、`interrupt`、`read`、`search` | 在官方同名工具上扩展惰性预铸、代理白名单、树级配额、分级管辖中断、正负索引切片、视图过滤与 `outFile` 导出；`read`/`search` 无需开启 `sqlite_fts` 即可使用 |
| 替代原生发信 | `send`（移除原生 `prompt`） | 用单一发信原语替代原生 `opencode.session.prompt`，补齐 `peers` 别名解析、内联 `create`、`wake`/`park` 双态投递、`maxWakeHops` 防乒乓熔断与零隐式上下文泄漏 |
| 增量扩展 | `peers`、`watch`、`unwatch`、`list`、`info`、`wait` | 补齐拓扑发现、非直属子会话完成订阅、定量元信息统计与脚本同步等待，并配套 TUI `/btw`、`/sub` 分屏与会话树管理 |
| 原样保留官方 | `rename`、`move` | 保持 OpenCode 官方原生实现不动；跨目录或 worktree 迁移可直接配合原生 `tools.opencode.session.move` |

## 核心能力

### `/btw` 平行时空分身（Forked Aside）

- 基于原生 `session.fork` 完整继承当前会话的已结算上下文、角色身份（兼容 `opencode-prompts`）与前缀缓存路由键。
- 自动标记 `archived: true` 从顶层 `/sessions` 列表隐身，由右侧分屏统一纳管，避免模态弹窗按错 `Esc` 丢失答案。
- 默认开启工作区只读锁（移除 `write`/`edit` 等写工具，保留 `read`/`grep`/`glob`/`shell`），可在面板顶栏一键解锁。

### `/sub` 人类直派专家与全树微操台

- 输入 `/sub [@agent] [任务]` 可不占主线轮次，直接召唤空白上下文子代理进右侧分屏单聊。
- 右侧分屏（`session.panel`）支持鼠标拖动分割线调宽、分屏/全屏切换、可展开的 `$ shell` 卡片与 `+ Thought` 思考流、防抢滚流式视口与按会话持久化草稿。
- 顶部自适应全树标签栏支持右键菜单（重命名、复制 ID、恢复最近关闭标签）以及滚轮/中键关闭。
- 点击 `原生视图` 查看重型代码 Diff 时，自动在原生子会话底部（`session.composer.top`）挂载默认 1 行收起、点击展开的图形化输入栏，支持运行中插队纠偏（`steer`）与一键返回分屏。
- 双档 **送回主线（Handoff）**：默认随轮模式（`park`）静默挂入主会话收件箱，也可立即唤醒主线（`wake`）。

### Code Mode `tools.opencode.session.*` 增强工具集

核心原语（`peers`、`send`、`read`、`create`、`watch`、`interrupt`）默认开启 `pinned: true`，完整 TypeScript 签名会直接内联在 `# Code Mode` 目录中，可在 `execute` 内用 JavaScript 并发编排。

#### 切片检视

- `tools.opencode.session.list` / `info`：列出或查看会话元数据、消息分类计数与 Token/费用统计（不含正文）。
- `tools.opencode.session.read`：原地增强原生 `read`，支持 1-based 正负数 `offset` 与 `limit` 正反向按条数切片，独立开关 `includeTools` / `includeReasoning` / `includeInjected` / `includeSystem` / `includeCompaction`，以及 `outFile` 整段 Markdown 导出；省略 `offset` 时自动锚定尾部（`limit > 0` 按正序返回最新 `limit` 条，默认 `20`；`limit < 0` 按倒序返回最新条）。
- `tools.opencode.session.search`：原地增强原生 `search`，提供跨会话或单会话字面子串检索、视图过滤与游标分页。

#### 创建、传呼与控制

- `tools.opencode.session.peers`：发现当前整棵会话树（根会话、子孙、`/btw`、`/sub`）及同项目外部活跃顶层会话，返回稳定别名与实时运行状态。
- `tools.opencode.session.create`：原地增强原生 `create`，默认惰性预铸合法 `ses_...` ID（首次 `send` 才落库，传 `immediate: true` 可立即持久化空会话）。
  - 兼容原生参数习惯：`model` 同时支持字符串（`"providerID/modelID"` 或 `"providerID/modelID#variant"`）与对象（`{ providerID, id, variant? }`）；支持可选 `prompt` 参数（传入后立即物化并按 `send` 的 `wake`/防环语义投递首条消息）；跨目录需求可配合同命名空间保留的原生 `tools.opencode.session.move`。
  - 必须显式指定非空 `agent`（`<o3p-session-os>` 会按当前代理角色自动列出可创建的 `agent` 名单，并拒绝未知或隐藏内部代理）；省略 `model` 时使用该 `agent` 在配置中设置的默认模型。
  - 创建门禁与树级配额：仅 `mode` 为 `primary` 或 `all` 的代理可创建 `primary` 代理会话；`subagent` 代理的创建受 `subagentCreateAllowlist` 白名单约束（默认仅 `general` 可派生 `explore`，目标支持通配符 `"*"` 以放行全部可见非 `primary` 代理，其他 `subagent` 不允许再创建），并受整棵根会话树的 `maxTreeSessions`（默认 `10`）总数约束。
- `tools.opencode.session.send`：替代原生 `opencode.session.prompt`，支持向已有/预铸会话全树网状发信（`to`），或一步创建并发送（`create: { agent, title, model?, parentID?, readonly? }`，共享 `create` 的必填 `agent`、字符串/对象 `model`、白名单与树级上限）。
  - 零隐式上下文泄漏：仅发送显式 `message` 文本，接收方按需用 `tools.opencode.session.read` 拉取记录。
  - 原生回报语义：直属子会话（`parentID === 当前会话`，含 `create` 默认与 `/sub`）结束轮次会自动向父会话回报最终回复并唤醒，无需重复 `send` 或 `watch`；独立会话（`parentID: null`）、`/btw` 分身、平级会话与 `ses_aut_*` 自动化子会话不会自动回报给发送方。
  - 投递模式与防循环：支持 `wake`（立即唤醒）与 `park`（随轮挂入）；连续自动 `wake` 超过 `maxWakeHops`（默认 `3`）自动降级为 `park`，不丢消息；引导中提醒对运行中会话避免高频 `read`/`send` 催促。
- `tools.opencode.session.interrupt`：原地增强原生 `interrupt`，支持 `target`（`sessionID` 或 `peers` 别名）并兼容原生 `{ sessionID }` 入参；默认 `cascade: true` 递归中断活跃子孙，对未落库的预铸 ID 直接丢弃。
  - 分层管辖：根会话可中断整棵自家会话树（含 `/btw`、`/sub`、各级子孙与树内派生的独立会话），中断外部顶层 `peer` 需显式传 `allowPeer: true`。
  - 子会话与旁路分身仅可中断自身直系后代或自己派生的独立会话，绝不触碰自身、祖先或平级兄弟。
- `tools.opencode.session.watch` / `unwatch` / `wait`：订阅独立会话、`/btw` 分身、平级或孙级会话的完成通知，或同步等待空闲；对直属子会话调用 `watch` 会安全空转并返回 `coveredByNativeReport: true`，避免重复通知。

#### Code Mode 调用示例

```js
// 1. 发现同树节点与外部活跃会话
const { peers } = await tools.opencode.session.peers({})

// 2. 创建并立即发送首条任务（兼容原生字符串 model 与 prompt）
const worker = await tools.opencode.session.create({
  agent: "explore",
  model: "openai/gpt-5.4#high",
  title: "Config Audit",
  prompt: "检查当前仓库的构建配置并汇报发现。",
})

// 3. 向已有/别名会话发送随轮消息（park），或按需中断（兼容 sessionID 与 target）
await tools.opencode.session.send({
  to: worker.sessionID,
  message: "顺便核对一下 tsconfig.json。",
  delivery: "park",
})
await tools.opencode.session.interrupt({ sessionID: worker.sessionID })
```

## 安装与构建

需要 Bun `>= 1.3` 与 OpenCode v2（推荐 `v2.6.3+`，类型基线 `@opencode/plugin` `2.3.0`，兼容 `>= 2.3.0`）。

```bash
bun install
bun run build
```

在 OpenCode v2 的 `opencode.jsonc` 中挂载本目录：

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

首次启用后，建议在 TUI 输入 `/plugins`，按 `Ctrl+A` 显示内部插件，将内置一次性弹窗插件 `opencode.btw` 设为 `disable`（本插件已通过高优先级快捷键层优先接管 `/btw`）。

## 常用命令与快捷键

| 入口 / 按键 | 作用 |
| --- | --- |
| `/btw [问题]` | 切出继承当前上下文与角色的平行时空分身并在右侧分屏流式作答；不带参数则打开分屏新建输入 |
| `/sub [@agent] [任务]` | 不占主线轮次，直接派生指定角色（如 `@explore`、`@oracle`）进入右侧分屏 |
| `/aside`（别名 `/pager`） | 展开或收起右侧分屏微操台（历史会话与草稿始终保留） |
| `/tree`（别名 `/aside-list`、`/sessions`）或 `Alt+T` | 打开统一会话树管理器：查看当前根会话的全部层级（含已收起的旁路会话），支持搜索、Enter 打开、`Alt+H`/`Alt+U`/`Alt+I` 收起/恢复/中断 |
| 分屏内 `Ctrl+X` + 第二键 | 原样进入 OpenCode 原生 `<leader>` 序列（如 `Ctrl+X L`、`Ctrl+X B`） |
| 分屏内 `Alt+X` | 中断当前旁路会话 |
| 鼠标拖动分屏竖线 | 自由调整左右分屏宽度（宿主自动记忆宽度） |
| 分屏内 `Enter` / `Alt+Enter` | 空闲时续接追问；运行中 `Enter` 插队纠偏（Steer），`Alt+Enter` 排队（Queue） |
| 分屏内 `Esc` | 关闭二级下拉抽屉或将焦点交还左侧主会话输入框，**绝不销毁会话内容** |

## 配置选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 是否启用本插件 |
| `maxWakeHops` | `3` | 模型间连续自动 `wake` 唤醒的最大跳数，超限自动降级为 `park` 进收件箱（人类发言重置为 `0`） |
| `maxTreeSessions` | `10` | 单棵根会话树下允许同时存在的未归档子会话总数上限（含已落库与预铸 ID；`0` 表示不限制） |
| `subagentCreateAllowlist` | `{ "general": ["explore"] }` | `subagent` 代理允许通过 `tools.opencode.session.create` / `send({ create })` 派生的目标代理白名单；目标数组支持 `"*"` 匹配全部可见非 `primary` 代理（未列出的 `subagent` 禁止创建） |
| `btwReadonlyByDefault` | `true` | `/btw` 分身创建时是否默认启用只读锁（锁写文件工具，保留 `shell`） |
| `readonlyBlockedTools` | `["write", "edit", "lsp_rename", ...]` | 只读锁激活时从模型上下文移除的工具名列表 |
| `enableSessionTools` | `true` | 是否在 Code Mode 中收敛并增强 `tools.opencode.session.*` 工具集 |
| `replaceNativeSubagentTool` | `false` | 设为 `true` 时隐藏原生 `subagent` 工具，统一由 `tools.opencode.session.*` 承担委托 |
| `dbPath` | 自动探测 | 可选显式指定 SQLite `opencode.db` 路径 |

## 许可

[MIT](LICENSE)
