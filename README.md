# dsh-pending-review-glow

DSH 侧栏会话状态高亮。通过边框、底色与行尾圆点区分正在运行、等待回答或审批、模型重试、未读完成和异常中断。无需构建，无运行时第三方依赖。

> Fork of [BroCC57/dsh-pending-review-glow](https://github.com/BroCC57/dsh-pending-review-glow). This fork adds native session reconciliation, retry warnings, unread and selected states, and shared sidebar rendering. MIT licensed.

## 预发布版 v0.2.9-alpha.1

基于 v0.2.8，修复重启后中断未读会话漏标。此版本用于验证重启恢复逻辑；如需稳定版，请使用下面的 v0.2.8。

在 DSH 的「添加插件」中指定测试版：

```text
github:flyibeat/dsh-pending-review-glow#v0.2.9-alpha.1
```

## 安装 v0.2.8

在 DSH 的「添加插件」中填写以下固定版本来源：

```text
github:flyibeat/dsh-pending-review-glow#v0.2.8
```

需要 Node.js 20 或更新版本。此版使用 DSH 的 `uiSession.sessionStatus`、`sessions.list` 和侧栏行操作槽，已在 DSH 0.3.0-rc.5 桌面版验证这套接口。可选的 `@mars.liu/dsh-session-overview`（会话总览）补充异常中断与崩溃遗留记录。

## 状态与优先级

| 状态 | 颜色 | 动效 | 含义 |
| --- | --- | --- | --- |
| `selected` | 蓝 `rgba(65,118,230,…)` | **常亮，不呼吸** | 当前正在查看的会话（蓝框压过其余所有状态） |
| `pending` | 黄 `rgba(245,158,11,…)` | 呼吸 2.4s | 等待你回答问题、选择选项、确认方案或审批操作 |
| `running` | 绿 `rgba(34,197,94,…)` | 呼吸 2.4s | 推理/运行中 |
| `modelError` | 红 `rgba(244,63,94,…)` | 呼吸 2.4s | 模型请求连续失败 ≥ 5 次（同一会话的连续失败计数，偶发 1–4 次重试不闪红；成功后即清除） |
| `finished` | 绿 `rgba(34,197,94,…)` | **常亮，不呼吸** | 成功完成且原生侧栏标为未读 |
| `interrupted` | 红 `rgba(244,63,94,…)` | **常亮，不呼吸** | 原生未读失败、会话总览记录的未读中断或失败，或经交叉确认的崩溃遗留 |

优先级：当前选中蓝框 > 待答复或审批黄呼吸 > 模型失败红呼吸 > 运行中绿呼吸 > 异常中断红常亮 > 完成未读绿常亮。选中行保留蓝框，待答复或审批时另有黄色呼吸点，模型连续失败时另显示红色呼吸圆点；未选中时仍只显示呼吸红框。黄、绿、红呼吸峰值均为 .60，周期 2.4 秒。

- 包名 / 插件行 id：`dsh-pending-review-glow` / `pending-review-glow`
- 零依赖、零构建；浏览器半是 `window.__ModuleLoader__.load({ id, factory(require) })` 的 classic script

## 重启后恢复中断未读提示

- 运行信号来自 DSH 原生会话列表和宿主事件。中途加载时，新的步骤、工具调用或回复可以补回运行标记。历史事件不用于恢复运行。
- 明确的中断或失败未读仍亮红框。重启后，等原生会话列表就绪、会话明确空闲、实时状态和总览均已返回，且没有新的完成记录，才判断遗留中断：总览仍记录着上次进程的运行，或总览缺少对应轮次而 DSH 留有未结束的轮次，均可恢复红框。
- 按会话和轮次核对总览结果；同轮已读或成功结果会阻止旧提醒复活，重新运行和等待答复优先。未收到总览数据不等于总览返回空表，本插件只读，不写入总览或 DSH 的已读记录。

## 数据来源

| 状态 | 来源 |
| --- | --- |
| 等待操作 | 原生侧栏 `pendingInteraction.kind` 为 `question`、`plan-review` 或 `approval`；另保留原审批事件。宿主的 `pending` 列表只含审批，不含普通提问。 |
| 运行中 | `api-session/status`、原生 `sessions.list` 和新到达的轮次进度事件 |
| 完成未读 | 原生状态流就绪后，以 `completionUnread` 和 `completionFailed` 为准；失败不亮绿框。缺少原生读状态时，才依赖插件自己看到的完成事件。 |
| 模型请求失败（`modelError`） | `api-session/error` 与带 `failure` 的 `llm/retry`；每会话、每次连续失败期间按 `(retryId, retry)` 判重。第 5 次报警。成功消息、轮次边界、真正切换运行状态、会话新增或移除时清理；重复的运行中通知不会中断计数。 |

`approval/request` 监听器始终 `next()` 透传，不认领、不改写、不改超时任何审批。

## 路由

```
GET /pending-review-glow/state
{"revision":7,"seen":1,"asks":2,"count":1,
 "pending":[{"sessionId":"demo-a","count":1,"tool":"sample","since":1760000001000}],
 "running":["demo-a"],
 "finished":[{"sessionId":"demo-b","at":1760000000000}],
 "modelError":[],"instance":"example","hostStartedAt":1759999999000}
```

- `asks`：累计 `approval/asked` 次数；`decided`：累计 `approval/decided` 次数；`seen`：`approval/request` 监听器执行次数；`count`：当前待审核会话数
- `recent`：最近 10 条与审批相关的事件类型（`approval/asked`、`approval/decided`、`turn/end`），排查"红色不灭"时看它
- 兜底：收到 `turn/end` 时强制清空该会话的 `asks` / `live` —— 审批是回合内封闭的，回合结束不可能还有未结审批
- 同一宿主实例按 `revision` 缓存序列化快照；主接口支持 `If-None-Match`，未变返回 `304`。

## 已读与高亮

插件跟随 DSH 原生未读标记。已读会熄灭，手动标回未读会重新亮起；旧的本地确认时间不覆盖原生状态。原生读状态缺失时，沿用宿主完成时间和本地 `dsh-pending-review-glow:ack` 兜底：只在页面可见且行真正选中时确认。

## 渲染与轮询

- 客户端在 `sidebar.workspaces.session.row.action` 注册探针。每页共用一份样式、一个 MutationObserver 和一个每 2 秒检查行挂载的兜底定时器，不再监听全页指针按下。状态差异只更新受影响的会话。
- 主状态：可见且有任务、待审批或模型告警时每 400 ms，空闲 2 秒，隐藏 3 秒。可选会话总览：可见 5 秒、隐藏 20 秒。切回前台补查；每一路请求互斥，8 秒超时，异常退避，卸载即取消。
- `prefers-reduced-motion: reduce` 同时停用行框和圆点的呼吸动画，保留颜色。

## 自检

```js
await (await fetch('/pending-review-glow/state')).json()
```

```js
document.querySelectorAll('[data-dsh-session-state]').length
```

## 卸载

替换前保留原安装来源。停用或切换来源请用插件管理器，不要清除浏览器数据；原生未读不由本插件写入。

## 正式版 v0.2.8

- 修复新版 DSH 下审批事件被先处理时，侧栏可能漏掉等待提示的问题。只观察审批，不改变审批决定。
- 使用 DSH 0.3.0-rc.5 和 0.4.0-rc.1 对应的事件框架做了隔离回归；保留已有颜色、动效与未读逻辑。

## 正式版 v0.2.7

- 选择题、方案确认和审批都使用黄色呼吸框。当前选中行保留蓝框，等待操作时配黄点。答复后按实际运行状态恢复。
- 完成绿框跟随 DSH 的原生未读状态。即使插件没收到任务结束事件，也能在未读状态同步后恢复高亮。
- 不读取问题或答案，不代替用户标记已读。无需修改权限设置。

## 正式版 v0.2.6

- 修复会话误红：原生运行状态优先于历史结果；补回漏接的运行事件，确认崩溃遗留需要来自不同来源的一致证据。
- 纠正模型失败计数，处理重复重试和并行审批。选中行保留蓝框，同时显示模型失败红点。
- 右键和拖动不再直接清除未读，减少动态效果同时覆盖圆点与边框。
- 共用页面监听和样式，按需刷新并支持条件请求与超时恢复。

## 回归测试

在仓库根目录运行 `node --test`。测试使用内存事件和模拟的侧栏环境，不连接模型，也不需要真实对话。

## 历史记录（下列旧配色和判定方式不代表当前行为）

## 实测记录（2026-10-17）

| 检查 | 结果 |
| --- | --- |
| 安装（插件页填本地目录） | 成功（链接到 `plugins/dsh-pending-review-glow`） |
| 无审批时 `/state` | `{revision:0,seen:0,asks:0,count:0,pending:[]}` |
| 审批悬置时 `/state` | `{revision:2,seen:1,asks:1,count:1,pending:[1]}` |
| 红色呼吸 + 行尾红点 | 用户确认生效 |
| 绿色呼吸 + 点击清除 | 用户确认生效 |

**踩过的坑（已修）**：三态改造时把 `running` 的会话 id 混进了 `pending` 列表，导致**运行中的行一律显示红色**。证据是那一刻的路由快照：`asks:0, decided:0, seen:0` 却 `count:1`，且 `pending` 那条记录的 `count` 是 0。现已把 `running` 从 `pending` 的 id 集合中移除，`running` 只出现在自己的字段里。


**已实测**：两条审批数据源、红色状态。
**待实测**（本轮新增）：黄色常亮（运行中）、绿色呼吸（跑完未点开）、点击后绿色消失、审批结算后红色熄灭。
**数据源风险**：`api-session/status` 若在某些装配下不广播，黄/绿不会出现——用下面的自检命令能立刻看出。

## Fork 变更（0.2.1）

- **选中行蓝框常亮**：当前正在查看的会话行挂 `data-dsh-session-state="selected"`（主色蓝，内描边 2px + 轻微外发光，无动画）。原生选中只有与 hover 相同的淡底色，蓝框使其一眼可辨；点击切换时通过 document 级 `pointerdown` 监听即时跟随，不再等 2s 重assert。
- **异常中断红框常亮**：浏览器半轮询 `GET /session-overview/state`（可见 5s / 后台 20s），复用 `@mars.liu/dsh-session-overview`（会话总览插件） 持久化的回合结局：未读的 `interrupted`/`failed`，以及「表中 `running` 残留但宿主实时并不在跑」的崩溃孤儿，都会标红。打开该会话即由 overview 自动确认（unread→false），红框随轮询熄灭；overview 未安装或禁用时静默降级，不影响原有三色。
- **配色重排**：待审核=黄呼吸（原红呼吸）、运行中=绿呼吸（原黄常亮）、刚完成=绿常亮（原绿呼吸）。呼吸/常亮语义 = 需要即时处理/进行中 vs 等待查看的结果状态。
- 无头less-motion（prefers-reduced-motion）下降级规则同步改为黄/绿常亮；idle 行探针也挂载样式表，保证纯选中行的蓝框始终可用。
- 运行中的呼吸绿按使用者口味压淡到初版的约 40%（峰值边框 `rgba(34,197,94,.40)`、外发光 .10、底色 .06）；完成的常亮绿保持初版强度，「淡呼吸=进行中、亮常亮=已完成」对比拉得更开。
- 宿主半（`lib/index.js`）未改动。

## Fork 变更（0.2.4）

- **模型请求失败红呼吸**：宿主半监听 `api-session/error`、`llm/retry`（带 failure）与 `assistant/attempt`（`finish.reason.kind=error`），经 `/pending-review-glow/state` 输出 `modelError`；浏览器半新增 `modelError` 状态（`data-dsh-session-state="model-error"`），红色呼吸，优先于运行绿、低于待审批与当前选中蓝框。
- **恢复即熄灭**：出现 `assistant/message` 成功输出、`turn/start`、`turn/end`、`api-session/added`、`api-session/status(running=true)` 或更新后的 `turn/end` 时清除旧失败，避免历史重试错误常驻；`prefers-reduced-motion` 下退化为静态红常亮。
- **呼吸一致**：待审批黄、运行中绿、模型请求失败红的行框与小圆点呼吸周期统一为 2.4s；红色波谷压淡到与绿色同量级（边框 .13、底色 .02），峰值保持 .95 / .18，起伏清晰且区别于 `interrupted` 红常亮。

## Fork 变更（0.2.5）

- **连续失败 5 次才红**：宿主半按会话统计连续模型请求失败（以 `llm/retry` 的 `(retryId, retry)` 去重，避免同一重试号的重复事件重复计数），达到 5 次才进入 `modelError`；偶发 1–4 次重试且恢复的不闪红。
- **恢复即熄灭**：出现 `assistant/message`、`turn/start`、`turn/end`、`api-session/added`、`api-session/status(running=true)` 或完成时间戳更新时，清除红状态与连续计数。
