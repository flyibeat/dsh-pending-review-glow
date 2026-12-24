# dsh-pending-review-glow

> Fork of [BroCC57/dsh-pending-review-glow](https://github.com/BroCC57/dsh-pending-review-glow) — 0.2.1 adds a steady blue ring on the selected row and a steady red ring on interrupted sessions (consuming `dsh-session-overview` data), and re-maps the three original colours (see the table below).

Highlight every row of the DSH sidebar session list by state — pending approval, running, just finished, interrupted, and the row you are currently viewing — with one visual language (an inset border plus a subtle background tint), where colour and animation are the only differences. Zero dependencies, no build step.

给左侧会话列表的每一行加状态高亮，三种状态共用同一套「内描边 + 淡底」视觉语言，只用颜色和动效区分：

| 状态 | 颜色 | 动效 | 含义 |
| --- | --- | --- | --- |
| `selected` | 蓝 `rgba(65,118,230,…)` | **常亮，不呼吸** | 当前正在查看的会话（蓝框压过其余所有状态） |
| `pending` | 黄 `rgba(245,158,11,…)` | 呼吸 1.5s | 有审批在等你 |
| `running` | 绿 `rgba(34,197,94,…)` | 呼吸 1.5s | 推理/运行中 |
| `finished` | 绿 `rgba(34,197,94,…)` | **常亮，不呼吸** | 刚跑完、不需要审核、且自那以后没点开过 |
| `interrupted` | 红 `rgba(244,63,94,…)` | **常亮，不呼吸** | 上一轮被中止/失败，或崩溃遗留的未处理会话（判定数据来自 dsh-session-overview，未装则自动不出现） |

优先级：蓝（当前行）> 黄 > 绿呼吸 > 红 > 绿常亮。行尾同时有一个同色小圆点（呼吸态配呼吸点，常亮态配常亮点），作为槽位可见时更明确的提示。

- 包名 / 插件行 id：`dsh-pending-review-glow` / `pending-review-glow`
- 零依赖、零构建；浏览器半是 `window.__ModuleLoader__.load({ id, factory(require) })` 的 classic script
- 安装：插件页「添加插件」填本目录绝对路径（链接安装，改文件后重启即生效）

## 数据来源（全部是 emit 广播，无调用顺序问题）

| 状态 | 来源 |
| --- | --- |
| 待审核 | 会话审计事件 `approval/asked` / `approval/decided`（另用 `approval/request` + `prepend` 交叉校验） |
| 运行中 | `api-session/status(sessionId, running)` |
| 刚完成 | 同上，`running: true → false` 时记录时间戳 |

`approval/request` 监听器始终 `next()` 透传，不认领、不改写、不改超时任何审批。

## 路由

```
GET /pending-review-glow/state
{"revision":7,"seen":1,"asks":2,"count":1,
 "pending":[{"sessionId":"…","count":1,"tool":"…","since":…}],
 "running":["…"],
 "finished":[{"sessionId":"…","at":1760000000000}]}
```

- `asks`：累计 `approval/asked` 次数；`decided`：累计 `approval/decided` 次数；`seen`：`approval/request` 监听器执行次数；`count`：当前待审核会话数
- `recent`：最近 10 条与审批相关的事件类型（`approval/asked`、`approval/decided`、`turn/end`），排查"红色不灭"时看它
- 兜底：收到 `turn/end` 时强制清空该会话的 `asks` / `live` —— 审批是回合内封闭的，回合结束不可能还有未结审批
- 浏览器半按 `revision` 判重，`revision` 不变就不重渲染

## 绿色怎么消失

`finished` 只代表「跑完过」。浏览器半在两种情况下把 `sessionId → Date.now()` 写进 `localStorage`（键 `dsh-pending-review-glow:ack`），只要 `ack ≥ finished.at` 就不再绿，直到它下一次跑完刷新时间戳：

1. **该行被点击（pointerdown）** —— 你主动切过去看结果；
2. **跑完的那一刻该行正被选中** —— 你本来就开着它在看它跑完，算已看过。这条修复了"一直选中 → 跑完 → 切走 → 原行又变绿"的 bug。

另外为了让"你正打开的那个会话"不显示绿色，还会检查行元素上的高置信选中标记（`aria-selected="true"`、`aria-current="true|page"`、class 里的 `active|selected`）。**若这些标记都没命中**，当前会话跑完时也会短暂显示绿色，点它一次即可清除——这是已知的、可接受的近似。

## 渲染方式

浏览器半轮询路由（页面可见 400ms、切后台 3s，切回前台立刻补一次；请求不重叠），通过槽位 `sidebar.workspaces.session.row.action`（每个会话行都会挂载）放探针组件：

- 探针沿 DOM 向上定位所在行（高 20–72px、宽 ≥100px），给行加 `data-dsh-session-state="pending|running|finished"`
- 样式由组件内联的 `<style>` 提供（卸载即失效），每 2s 重申一次属性防 React 冲掉
- `prefers-reduced-motion` 下红/绿呼吸自动降级为常亮描边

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

## 自检

```js
await (await fetch('/pending-review-glow/state')).json()
```

```js
document.querySelectorAll('[data-dsh-session-state]').length
```

## 卸载

插件页找到 `dsh-pending-review-glow` → 卸载 → 重启 DSH。清掉绿色记忆：Console 执行 `localStorage.removeItem('dsh-pending-review-glow:ack')`。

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
