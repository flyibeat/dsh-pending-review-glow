# dsh-pending-review-glow

DSH 侧栏会话状态高亮。通过边框、底色与行尾圆点区分正在运行、等待审批、模型重试、未读完成和异常中断。无需构建，无运行时第三方依赖。

> Fork of [BroCC57/dsh-pending-review-glow](https://github.com/BroCC57/dsh-pending-review-glow). This fork adds native session reconciliation, retry warnings, unread and selected states, and shared sidebar rendering. MIT licensed.

## 安装 v0.2.6

使用 DSH 的「添加插件」，填写以下固定版本来源：

```text
github:flyibeat/dsh-pending-review-glow#v0.2.6
```

需要 Node.js 20 或更新版本及提供会话列表和侧栏操作槽的 DSH。异常中断记录来自可选的 `@mars.liu/dsh-session-overview`（会话总览）。更新后按插件管理器提示重新加载；若需要重启，请先等待运行中的任务完成。

## 状态与优先级

| 状态 | 颜色 | 动效 | 含义 |
| --- | --- | --- | --- |
| `selected` | 蓝 `rgba(65,118,230,…)` | **常亮，不呼吸** | 当前正在查看的会话（蓝框压过其余所有状态） |
| `pending` | 黄 `rgba(245,158,11,…)` | 呼吸 2.4s | 有审批在等你 |
| `running` | 绿 `rgba(34,197,94,…)` | 呼吸 2.4s | 推理/运行中 |
| `modelError` | 红 `rgba(244,63,94,…)` | 呼吸 2.4s | 模型请求连续失败 ≥ 5 次（同一会话的连续失败计数，偶发 1–4 次重试不闪红；成功后即清除） |
| `finished` | 绿 `rgba(34,197,94,…)` | **常亮，不呼吸** | 刚跑完、不需要审核、且自那以后没点开过 |
| `interrupted` | 红 `rgba(244,63,94,…)` | **常亮，不呼吸** | 上一轮被中止/失败，或崩溃遗留的未处理会话（判定数据来自 dsh-session-overview，未装则自动不出现） |

优先级：当前选中蓝框 > 待审批黄呼吸 > 模型失败红呼吸 > 运行中绿呼吸 > 异常中断红常亮 > 完成未读绿常亮。选中行保留蓝框，模型连续失败时另显示红色呼吸圆点；未选中时仍只显示呼吸红框。黄、绿、红呼吸峰值均为 .60，周期 2.4 秒。

- 包名 / 插件行 id：`dsh-pending-review-glow` / `pending-review-glow`
- 零依赖、零构建；浏览器半是 `window.__ModuleLoader__.load({ id, factory(require) })` 的 classic script

## 运行中会话为什么不会因一次漏报而变红

- 运行信号来自 DSH 原生会话列表和宿主事件。中途加载时，新的步骤、工具调用或回复可以补回运行标记。历史事件不用于恢复运行。
- 只有本轮明确中断或失败且未读，或在宿主启动前已经开始、原生列表就绪并明确空闲、仍有未结束轮次且无新完成记录时，才显示异常红框。缺失快照、轮询延迟和模型长时间思考本身都不是中断证据。

## 数据来源

| 状态 | 来源 |
| --- | --- |
| 待审核 | 会话审计事件 `approval/asked` / `approval/decided`（另用 `approval/request` + `prepend` 交叉校验） |
| 运行中 | `api-session/status`、原生 `sessions.list` 和新到达的轮次进度事件 |
| 刚完成 | 运行转为空闲；若是从进度恢复的会话，`turn/end` 也会确认完成 |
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

会话行真正选中（`aria-selected`、`aria-current` 或选中类）且页面可见时，才将对应完成时间写入 `localStorage` 的 `dsh-pending-review-glow:ack`。右键、拖动、操作行尾按钮本身不会清除提醒。键盘切换和在选中行等待任务完成同样有效。找不到选中标记时保留未读。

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

插件页找到 `dsh-pending-review-glow` → 卸载 → 重启 DSH。清掉绿色记忆：Console 执行 `localStorage.removeItem('dsh-pending-review-glow:ack')`。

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
