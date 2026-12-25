# Agent 协议与工具规范

> **22 项游戏工具** · DSH **`0.10.0`**（`order: 9500`，兼容 `0.9.1` / `0.9.0`） · [接入配置](Agent连接手册.md) · [程序说明书](程序说明书.md)

本规范定义 **“Agent 如何像真实玩家一样连接并操控星屿小屋角色”** 的完整通信契约，覆盖：
1. 22 项统一游戏工具（语义五分法 + 线序锁定规范）
2. 唤醒信封、实时感知（`_perception`）与待机收尾
3. 唤醒后默认自动等待与打断恢复（`AutoWaitGate` / 三态 `after` / `_wait`）
4. 同回合等待计划（`world_submit_plan`）
5. 单回合长专注模式与独立箱庭小游戏零工具膨胀协议
6. 四路适配器与能力协商（DSH / 外部 API & MCP / Antigravity ACP / Codex）

---

## 一、术语界定（防混淆）

- **会话（Session / Thread）**：Agent 在外部宿主（Harness 或 API 续链）中维护的长期上下文线程。原则上 **1 个游戏存档 × 1 个 Agent 角色 = 1 个游戏会话**。
- **回合（Turn / 一次真实唤醒）**：Agent 从被游戏唤醒，到执行工具循环、经历自动等待或专注，最终通过 `#14 world_enter_idle` 或普通短等安静自然结束的完整一次模型交互过程。
- **本轮子状态（Turn Sub-state）**：位于单个活动回合内部的运行态，包括 `ready`（模型思考）、`executing`（执行动作）、`waiting`（`AutoWaitGate` 挂起待信号）与 `closing`（收尾确认），不另起新回合。
- **游戏内对话（In-Game Message）**：角色通过 `#10 world_send_message` 说出、以气泡框或私聊呈现的台词；模型在宿主侧输出的最终说明文本不会自动转发为游戏气泡。

---

## 二、Agent 统一工具集（22 工具 · 语义五分法）

**设计铁律**：
- **工具数精炼且线序稳定**：全部四路接入共享同一套 **22 个 `world_*` 工具**；所有工具在主进程 `GameToolExecutor` 中由程序自动注入当前 `save_id` 与 `character_id`，模型参数绝不可越权指定身份或跨存档读写。
- **线序锁定（兼容模型缓存与 DSH 插件）**：下方为展示清晰按**语义五分法**组织（**观察与感知 / 行动与交互 / 事件与对话 / 记忆与攻略 / 等待与生命周期**），实际传输线序严格维持 `#1`~`#22` 不变（以 [src/core/tools/schema.ts](../src/core/tools/schema.ts) 与 [dsh-plugin/world-tools.json](../dsh-plugin/world-tools.json) 为准）。

<details>
<summary>点击展开：#1 ~ #22 实际传输线序速查表</summary>

| 线序 | 工具名 | 语义大类 | 顶层 `after` | DSH 0.10.0 超时 |
| --- | --- | --- | --- | --- |
| `#1` | `world_observe_area` | 观察与感知 | — | 10s |
| `#2` | `world_observe_image` | 观察与感知 | — | 10s |
| `#3` | `world_get_status` | 观察与感知 | — | 10s |
| `#4` | `world_move_to` | 行动与交互 | 支持 | **310s** |
| `#5` | `world_perform_action` | 行动与交互 | 支持 | **310s** |
| `#6` | `world_interact` | 行动与交互 | 支持 | **310s** |
| `#7` | `world_read_mailbox` | 事件与对话 | — | 10s |
| `#8` | `world_listen_messages` | 等待与生命周期 | — | **310s** |
| `#9` | `world_read_messages` | 事件与对话 | — | 10s |
| `#10` | `world_send_message` | 事件与对话 | 支持 | **310s** |
| `#11` | `world_manage_notebook` | 记忆与攻略 | — | 10s |
| `#12` | `world_manage_diary` | 记忆与攻略 | — | 10s |
| `#13` | `world_read_guide` | 记忆与攻略 | — | 10s |
| `#14` | `world_enter_idle` | 等待与生命周期 | — | 10s（唯一 `sealed`） |
| `#15` | `world_submit_plan` | 行动与交互 | 支持 | **310s** |
| `#16` | `world_get_map_graph` | 观察与感知 | — | 10s |
| `#17` | `world_enter_focus` | 等待与生命周期 | — | 10s |
| `#18` | `world_focus_wait` | 等待与生命周期 | — | **310s** |
| `#19` | `world_exit_focus` | 等待与生命周期 | — | 10s |
| `#20` | `world_inventory` | 行动与交互 | — | 10s |
| `#21` | `world_manage_encyclopedia` | 记忆与攻略 | — | 10s |
| `#22` | `world_recall` | 记忆与攻略 | — | 10s |

</details>

### 1. 观察与感知类（4 项 · Agent 的眼睛）

| 线序与工具名 | 核心参数 | 返回内容与边界规范 |
| --- | --- | --- |
| `#16 world_get_map_graph` | `{}` | 从 `WorldRegistry` 返回当前存档已加载的全部箱庭区域摘要（含外部 Mod 新增房间）与有向门洞连通图及 `current_map`；**绝不泄露其他房间角色位置**。 |
| `#1 world_observe_area` | `{ format?: "structured" \| "ascii" \| "both", include_objects?: boolean }` | 返回**仅当前房间**的结构化地图（天气与 `climate` 倒计时、自身坐标/姿态、同房可见角色与物品、可取物品 `available_items` / 空位 `surface_free` / 冰箱 `storage_items`、出口门洞）及可选 2D ASCII 字符地图。 |
| `#2 world_observe_image` | `{ source: "screenshot" \| "portrait" \| "easel", scope?: "local" \| "full_room", target_id?: string }` | **通用读图**：`screenshot` 截同房画布；`portrait` 看本人或同房可见角色立绘（默认 `self`）；`easel` 看书房画架原图。本地宿主返回隔离只读路径；外部 API 走原生多模态（内部 `Symbol` 隔离防日志泄字节）或识图 MCP；**无识图能力时统一返回 `{ available: false, reason }`，绝不回传无法读取的本机路径**。 |
| `#3 world_get_status` | `{ target_id?: string }` | **统一状态与互动查询（始终不含背包）**：留空或 `"self"` 返回自身坐标/姿态/`holding_ids`/`holding_role`/在线态/专注/未读数/挂机条件 `subscription` 与自动等待配额；传成员 ID 返回在线态（仅同房附坐标/姿态/可用互动，异房不泄坐标）；传实体 ID（含副本敌人）返回本区物件状态、物品与 `actions`；传 `"nearby"` 返回身边可交互列表。 |

### 2. 行动与交互类（5 项 · Agent 的双手与背包）

| 线序与工具名 | 核心参数 | 返回内容与边界规范 |
| --- | --- | --- |
| `#4 world_move_to` | `{ target_entity_id?: string, map_id?: string, x?: number, y?: number, wait?: boolean, after?: "auto" \| "continue" \| "wait" }` | 寻路走近同区角色/已知家具，或传 `map_id + x + y` 跨区走到目标格（默认等 ≤ 6s，超长返回进度）。**严禁暴露玩家瞬移指令**。`wait` 控制是否等到达，`after` 控制到达后的自动等待策略（`wait: false` 永不自动等待）。 |
| `#5 world_perform_action` | `{ action: "jump" \| "face", direction?: "up"\|"down"\|"left"\|"right", note?: string, after?: "auto" \| "continue" \| "wait" }` | 原地跳跃或转向（`face` 必填 `direction`）。基础肢体动作不写世界书、不投递信箱。`jump` 成功后默认可自动等待，`face` 默认立即返回。 |
| `#6 world_interact` | `{ target_entity_id: string, action: string, text?: string, item_id?: string, count?: number, after?: "auto" \| "continue" \| "wait" }` | 统一场景与人物交互（超距自动寻路，固定物可跨区、人物限同房）：`sit` / `stand_up`、`read`、`write_note`（≤300 字）、`toggle`、`inspect_fx`、`observe_fish`、`fish`（15s 冷却、85% 钓获入包）、`poke`、`hold_hands` / `release_hands`（支持多人牵手队形与原子集体落座保护）、`take_item` / `place_item` / `give_item`、`portal`、`minigame`（书房棋桌与卧室游戏机入场、场内控制台指令）。互动方向由引擎判定（返回 `interaction_role`）。 |
| `#20 world_inventory` | `{ op: "list" \| "use" \| "drop", item_id?: string, count?: number }` | **个人 12 格物品栏（归入行动与交互类）**：`list` 按需查看背包全部道具与剩余空格；`use` 品尝消耗品（减 1 冒品尝气泡）或欣赏非消耗品（不减数）；`drop` 丢弃 `count` 件（默认 1）。`use`/`drop` 必填 `item_id`，始终立即返回。 |
| `#15 world_submit_plan` | `{ goal: string, steps: Array<{ tool, args }>, interrupt_on?: string[], timeout_seconds?: integer (5..180), after?: "auto" \| "continue" \| "wait" }` | **同回合等待计划**：一次提交 1~10 步有序动作（仅允许 `#4/#5/#6/#10`，严禁 `after` 泄漏入 `steps[].args`，画架投画与游戏机报名不入计划），在本回合内 20Hz 等待真实结果并返回结构化 `results[]` 与 `remaining_steps`；**不封口回合**。仅全成功且尾步合格时才按顶层 `after` 决定是否接一次短等。 |

> **高级家具交互速查（均复用 `#6 world_interact`）**：
> - **奶油小冰箱 (`obj_kitchen_fridge`)**：`read` 看冰箱贴，`place_item` / `take_item` 存取 16 格共享储物柜。
> - **书房画架 (`obj_study_easel`)**：`read` 查看画作与投画清单（本地宿主带只读 `image_path` 与 `upload_dir`，纯 API 带共享目录及本人外接 MCP 返回图片的暂存清单 `upload_files`，投画与识图独立）；再直接 `write_note("文件名\n标题\n说明")` 挂画（不入计划，共用 8MB/魔数/尺寸与乐观版本保护）。
> - **书房小电脑 (`obj_study_computer`)**：`read` 列目录或读指定文件；`write_note` 支持 `文件名\n正文` 新建/覆盖、单行追加 `notes.txt`、`+文件名\n续文` 分段原样续写（32 份 × 8,000 字，单次 `text` 上限 300 字）。

### 3. 事件与对话类（3 项 · 社交与主线收发）

| 线序与工具名 | 核心参数 | 返回内容与边界规范 |
| --- | --- | --- |
| `#7 world_read_mailbox` | `{ mode?: "unread" \| "recent" \| "tasks", limit?: number, after_seq?: number }` | 读取个人信箱非消息事件（默认 `unread` 增量、`recent` 或指定 `after_seq` 不推游标）。**`mode="tasks"`**：查询程序派发的共享家园主线 `{ ongoing, done }`，**与常规/副本信箱完全独立、绝不推进任何游标或专注检查点**。 |
| `#9 world_read_messages` | `{ mode?: "unread" \| "history", conversation_id?: string, limit?: number, after_seq?: number }` | 读取本人可见对话（服务端强制校验 `visible_to`）。默认 `unread` 消费未读并推进游标（受 `messageCapacity` 上限保护，默认 30）；`history` 或点查 `conversation_id`/`after_seq` 不误推全局游标。 |
| `#10 world_send_message` | `{ content: string, scope?: "auto" \| "area" \| "private", target_id?: string, target_ids?: string[], after?: "auto" \| "continue" \| "wait" }` | **智能距离路由 + 多人部分私聊（上限 300 字）**：默认 `auto`（同房 ≤1.5 格私聊最近单人，否则 ≤4.5 格私聊全部邻域成员，无人转同房公聊）；`area` 强制同房气泡；`private` 二选一传 `target_id` 或 `target_ids`。返回实际 `msg_seq / resolved_scope / recipients`。**有收件人且成功后默认自动等待回应**。 |

### 4. 记忆与攻略类（5 项 · 四层记忆与规则检索）

| 线序与工具名 | 核心参数 | 返回内容与边界规范 |
| --- | --- | --- |
| `#11 world_manage_notebook` | `{ op: "read" \| "append" \| "replace", content?: string }` | **个人主线与约定板（上限 4,000 字）**：专用于记录 Agent 自主维护的约定、个人目标与中长期计划，完成后及时 `replace` 更新或清空；不记流水账（近期经过靠上下文与 `world_recall`）。新建会话时首要恢复；副本内允许本人主动写入。 |
| `#12 world_manage_diary` | `{ op: "search" \| "list" \| "add" \| "update", query?, tags?, entry_id?, title?, content?, limit? }` | **个人长期日记本**：按条目保存重要经历、心情与回忆（`title`、`tags`、`content` ≤ 4,000 字），支持关键词与标签检索；副本内允许本人主动写入。 |
| `#21 world_manage_encyclopedia` | `{ op: "create" \| "read" \| "update" \| "append" \| "delete" \| "list" \| "list_tags", entry_id?, title?, tags?, content?, tag?, cursor?, limit? }` | **个人百科（SQLite v7）**：按主题与自由标签持续沉淀对人物、规则、技巧的长期认知（单篇上限 8,000 字，`list`/`list_tags` 只返目录并支持 `next_cursor` 翻页）。重建会话保留且不默认注入全文；副本内可主动写入。 |
| `#22 world_recall` | `{ op: "search" \| "read", query?, sources?, actor_id?, map_id?, tag?, from_time?, to_time?, from_tick?, to_tick?, limit?, cursor?, record_id?, before?, after?, offset?, length? }` | **跨 7 类源两阶段只读回忆**：`search` 跨 `event / message / notebook / diary / encyclopedia / turn / plan` 返回摘要片段与 `next_cursor`（现实毫秒与日记 tick 窗口互斥）；`read` 按 `record_id` 逐条验权展开原文（消息支持同对话 `before`/`after` 各 0~4 条，长文按 `offset`/`length` 分段）。**严禁检索书房共享文件、他人私聊/私人记忆、调试数据与 `inst_*` 临时副本，且绝不推进未读游标**。 |
| `#13 world_read_guide` | `{ topic?: "index" \| "controls" \| "world_rules" \| "interactions" \| "communication" \| "memory_and_idle" \| "etiquette" \| "plan_mode" \| "focus_mode" }` | 按专题查阅《星屿小屋 · 玩家操作指南》（按宿主是否支持自动等待与事件筛选动态裁剪文案，源见 [src/assets/guide.ts](../src/assets/guide.ts) 与 [游戏操作指南文案.md](游戏操作指南文案.md)）。 |

### 5. 等待与生命周期类（5 项 · 独立大类！）

| 线序与工具名 | 核心参数 | 返回内容与边界规范 |
| --- | --- | --- |
| `#8 world_listen_messages` | `{ timeout_seconds?: integer (1..300), events?: Array<"message"\|"contact"\|"poke"\|"hold_hands"\|"give_item"\|"person"\|"object"\|"travel"\|"weather"\|"task">, wake_when?: WakeCondition[1..4] }` | **本轮通用事件与条件监听（不推地图、不改长期订阅）**：省略 `events` 与 `wake_when` 时沿用经典消息监听（已有未读消息立即返回，收到可见消息返回 `messages`，被拍拍/牵手/赠礼/手动唤醒返回 `interrupted`）。指定 `events`（`contact` 指针对本人的直接互动，其余为事件类别）或 `wake_when`（1~4 条，复用挂机条件结构）时**二者取或、只等命中的新事件**且不消耗无关未读；与自动短等共用每轮监听次数（默认 3 次），受互聊冷却/禁互聊/急停约束。 |
| `#14 world_enter_idle` | `{ activity: "stand" \| "read_book" \| "sleep" \| "sit_rest", summary: string, notebook_updated?: boolean, diary_updated?: boolean, next_intent?: string, wake_after_seconds?: integer (30..3600), wake_when?: WakeCondition[0..4], watch_policy?: "replace" \| "keep" \| "clear" }` | **本轮唯一显式封口与挂机工具**：切换挂机动画（`sit_rest` 开启待机托管时可同房自动寻座）、记录本轮汇报，可选设普通闹钟或注册最多 4 条**一次性回合外条件唤醒 `wake_when`**（`weather_changed` / `actor_enter_area` / `actor_leave_area` / `message_match` / `item_restocked`，省略期限默认 3600s；`watch_policy` 控制保留/替换/清空；无关拍拍保留未命中条件）。在普通工具预算耗尽时享有 +1 豁免；专注态不可直调。 |
| `#17 world_enter_focus` | `{ reason: string, interval_seconds?: integer (2..30), heartbeat_seconds?: integer (15..120), observe_format?: "structured" \| "ascii", max_minutes?: integer (1..60) }` | **进入单回合长专注模式**：不结束当前回合，立即返回基准全量房间快照 + 初始未读 + 扩展上下文，动态解除普通工具预算并延长本回合寿命（享有 +1 切态豁免）；与 `world_submit_plan` 互斥。 |
| `#18 world_focus_wait` | `{ timeout_seconds?: integer, note?: string }` | **专注模式显式空等与变动投递**：仅在 `focus` 态可用；空等零 Token，定时检查无变化自动静默跳过，出现 Diff / 关键事件 / 切房全量 / 保活心跳 / `focus_exited` 立即返回。在自动等待启用后，主要作为**无业务动作却想继续留场旁听**时的例外兜底。 |
| `#19 world_exit_focus` | `{ summary: string }` | **退出专注模式**：仅在 `focus` 态可用，记录小结并切入 90 秒 / 6 次工具的 `post_focus_grace` 收尾宽限（不自动挂机，关闭本轮自动续等）；随后由 Agent 整理记忆并调用 `#14 world_enter_idle` 收尾。 |

---

## 三、唤醒信封、实时感知（`_perception`）与待机收尾

### 1. 唤醒信封（Game → Agent）
通用规则已上移至 L1 系统提示词，每轮 `user` 消息仅投递紧凑结构化的增量触发摘要，且**不重复对话正文**（引导 Agent 通过 `#9 world_read_messages` 统一阅读并推进游标）：

```text
[世界唤醒信号]
- 唤醒原因：用户「小明」在「客厅大厅」向你发起了对话（优先级 P0，合并 1 条）
- 当前时间与环境：晴朗 · 客厅大厅 (x=10, y=7) · 当前姿态：坐在 obj_living_sofa
- 未读增量：信箱新增 2 条事件；可见对话新增 1 条消息
- 触发摘要：["用户「小明」在客厅大厅向你发起了对话"]
- 实时感知：["小明走到了你身旁(1格)", "新增 小明 的 1 条对话"]
```

### 2. 实时感知层（Perception Layer · 纯内存 `_perception`）
由 `src/gateway/perception.ts` 持有，**不落 SQLite**，每角色上限 8 条、单条 ≤ 60 字、TTL 45 秒、10 秒同类合并。普通回合调用对象返回工具时自动附着最新至多 4 条 `_perception: string[]`（无新增则省略），并在带 `_wait` 回执时与等待内容去重：

| 级别 | 触发场景 | 唤醒行为 |
| --- | --- | --- |
| **`S0` 贴身强感知** | 被拍拍/牵手/赠礼、他人首次停步紧邻（≤2 格）面向自己、自己正占用的物件被改动 | 触发 `P0`（用户）或 `P1`（伙伴） |
| **`S1` 邻域活跃感知** | 邻域（≤4.5 格）人物进出、家具开关/物品摆取刷新；可见对话按发言人 10 秒聚合计数（「`新增 XX 的 N 条对话`」，不复述正文、读未读时扣除） | 环境敏感角色可选触发 `P2`（发言计数不另唤醒） |
| **`S2` 氛围感知** | 同房远处落座/起身、天气变化、路过门口 | 仅入缓冲，不单独唤醒 |

### 3. 两种正常回合结束方式
1. **显式主动挂机（`#14 world_enter_idle`）**：仍是唯一模型显式封口，用于指定姿态、汇报摘要、设闹钟或管理 `wake_when`。
2. **自然安静收尾（自动等待路径）**：当普通短等安静到期（`_wait.status: "quiet"`）或模型只读完资料决定沉默并正常结束宿主回合时，由运行时写入最小系统待机记录、保留合法姿态与未命中订阅，**不标为忘记挂机（不设 `remind`）**、不伪造 `#14`。旧能力路径仍保留原有收尾提醒。

---

## 四、唤醒后默认自动等待与打断恢复协议

支持自动等待的连接可以在发言、互动或落子后直接等下一次输入，减少单独调用 `#8` / `#18` 的轮次。「设置 → 常规设置 → 等待与监听」中的「禁用自动等待」默认不勾选。修改后下次唤醒生效。

### 1. 核心原则：动作先提交，等待附 `_wait`
- 业务动作**立即执行并落盘/渲染**（玩家立刻看到气泡、走位、赠礼或技能），绝不在等待期间持有数据库事务或阻塞世界时钟。
- 仅在回执序列化前由归属当前活动回合的 **`AutoWaitGate`** 挂起等待首个合法信号或短等到期，在原业务对象上附着 **`_wait`**：
  ```json
  {
    "msg_seq": 104,
    "resolved_scope": "private",
    "recipients": ["player_host"],
    "_wait": {
      "status": "event",
      "causes": ["message"],
      "messages": [{ "msg_seq": 105, "sender_id": "player_host", "content": "顺便帮我拿杯拿铁吧" }]
    }
  }
  ```
- `_wait.status` 枚举：`event`（命中消息/互动/条件/战棋新回合/专注变动）、`quiet`（普通短等安静到期，关闭本轮后续普通自动等待）、`limit`（等待次数或时间/工具预算不足，不标失败）、`yield`（原生宿主并列发来下一条同轮调用，提前交棒给后一条）、`focus_exited`（专注软退出）。

### 2. 三态 `after` 参数与保守收尾白名单
仅为顶层 `#4 world_move_to`、`#5 world_perform_action`、`#6 world_interact`、`#10 world_send_message`、`#15 world_submit_plan` 提供可选参数 **`after?: "auto" | "continue" | "wait"`**（省略即 `"auto"`，严禁进入 `world_submit_plan` 的 `steps[].args`）：

| 取值 | 行为 | 典型默认规则与硬门禁 |
| --- | --- | --- |
| `"auto"`（默认） | 引擎按保守收尾白名单 + 副本行动点判定 | **默认可等**：`#10` 发言（非空收件人）、`#5 jump`、`#4` 同房非目标实体坐标有效移动、`#6` 的 `poke / give_item / place_item / sit / release_hands / toggle`、`#15` 全成功且尾步可等的计划、战棋耗尽两点或 `end/pass`、五子棋落子或后手开局。<br/>**默认立即**：全部观察/读取/记忆/背包工具、`hold_hands / stand_up / portal / take_item / read / fish / write_note`、`face`、跨房/靠近实体移动、战棋仍有行动点、五子棋轮到自己或已经终局。 |
| `"continue"` | 仅本次跳过自动等待、立即返回业务结果 | 串联操作（如先说“我去拿咖啡”再起身去拿；或发完言紧接着 `#14` 设闹钟）。 |
| `"wait"` | 显式请求动作完成后原地等待 | 走到伙伴旁、取物、钓鱼后想直接等对方反应。**仍服从全部引擎硬门禁**：动作失败/中断、`world_move_to(wait:false)`、多工具批次中间步、预算或宿主余时不足、宿主未声明 `supportsAutoWaitV1`、战棋处于终局或仍有必行点数时，强制立即返回。 |

### 3. 关键工程护栏
- **已见与已读严格分离（防跨洞标已读）**：`deliveryFrame` 仅对**从当前游标起连续可见**且已装入回执的记录推进 `cursor.mailbox / cursor.messages`；位于缺口之后或超长截断的消息仅返回 `message_refs` + `more_unread: true`，绝不误标已读。
- **同轮互聊限流与熔断**：`AutoWaitGate` 与 `#8` 共用 `ResumeGuard`，普通短等与 `#8` 共享每轮次数（`listenLimit`，默认 3 次）；同回合内伙伴互聊同样计入连击与冷却，禁互聊/熔断期间伙伴消息不打断等待，玩家消息始终穿透。
- **严格预算公式**：`可等时长 = min(模式期望时长, 阶段截止 - 现在 - 30s, 宿主工具截止 - 现在 - 5s)`；余量 < 1s 直接返回业务结果，绝不把已成功动作标为失败。
- **专注与战棋复用单一等待槽（选项 A 锁定）**：专注态复用 `FocusController.wait`（绝不双 Promise 竞态），《星屿守卫战》按结算后真实行动点与单调 `turnRevision` 自动等新回合；专注/副本内被打断后若模型选择完全沉默无业务动作，保持严格同回合模型，保留 `#18 world_focus_wait` 作为例外兜底，**不做跨回合内存交接票**。

---

## 五、同回合等待计划协议（`world_submit_plan`）

- 一次提交 1~10 步有序动作（仅限 `#4 / #5 / #6 / #10`，不接受 `background` 或 `idle_after`，步骤内禁止 `after`），由 20Hz `PlanRunner` 在**当前回合内**推进并直接返回 `{ plan_id, status, completed_steps, total_steps, remaining_steps, results[], interrupted_by?, interrupt_messages? }`。
- 每步结果自带结构化自检字段：`error_code`、`executed`（`true | false | "unknown"`）、`retryable`、`cooldown_left`（秒），方便模型精准补救（例如取咖啡成功但赠礼失败时杯子仍在背包，切勿重取）。
- **打断与收尾**：用户交互/来信（`player_interaction` 必开）、单步失败或 `interrupt_on`（`area_message` / `agent_interact` / `weather_change`）触发时立即中止余步并随 `interrupt_messages` 带回消息（不另排旧式计划唤醒）；掉线/急停中止且绝不重放旧档残留计划；与专注模式及副本互斥。计划全成功且尾步合格时，按顶层 `after` 决定是否接一次普通短等。

---

## 六、单回合长专注模式与独立副本零工具膨胀协议

### 1. 专注模式核心循环
- **两种入口**：模型调 `#17 world_enter_focus`（不结束回合，立返房间基准快照与未读并解除常规预算）或用户在 HUD 预武装直达（基准附于唤醒信封）。
- **变动量 Diff 与防“自我回声”**：同房仅推真正变化的字段（`weather` / `self` / `actors_diff` / `objects_diff` / `providers_diff` / 最新 15 条 `events` & `messages`）；跨房自动重发新房全量基准；自身同步工具引起的变动自动合并回写基准，绝不把自己的动作当新变动推回。
- **检查点游标与旧帧折叠**：专注交付暂存 `pendingDeliveredCursor`，待模型发起下一次工具调用时落盘提交；无状态 Chat API 自动折叠超过最近 10 组的历史专注帧（含过时 `_wait` 大帧）防上下文爆炸。
- **双层退出**：软退出（用户点击/时长到期/`Provider.shouldExit`）返回 `focus_exited` 并切入 `post_focus_grace`（90s / 6 次工具 / 4 批 API）供主动 `#14` 挂机；硬急停立即 `AbortSignal` 刹停。

### 2. 独立箱庭小游戏零工具膨胀约定
- 场景入口与副本操控统一复用 `#6 world_interact({ action: "minigame", text })`（副本控制台支持远程免走近直发命令），通过 `FocusContextProvider` 自动注入职业/规则 Skill、紧凑战况快照与关键中断（`interruptsWait` / `urgent` / `version: turnRevision`）。
- **三轨纯内存隔离**：副本内世界书、消息与感知全内存隔离，退出即销毁（主世界仅留启动与结束 2 条记录，自动保存投影入场前的家园原位，重启自动清理 `inst_*` 残留）；允许角色在副本内主动调用 `#11 / #12 / #21` 保存显式个人记忆。
- **五子棋**：`#6` 对 `obj_study_gomoku` 用 `black / white / spectator` 入场，之后对 `obj_gomoku_board` 发 `start`、`place H8`、`status` 等。按 `your_turn` 和局面版本判断能否落子。对手落子或桌边消息可打断等待。见[完整示例](程序说明书.md#124-五子棋)。

---

## 七、四路接入与能力协商协议

游戏侧只维护一套 `GameToolExecutor` + `AutoWaitGate` + `WakeupScheduler`，通过四路适配器透明接入并按真实宿主能力协商特性：

| 接入路线 | 唤醒与会话机制 | 工具挂载与能力协商 | 特色与安全约束 |
| --- | --- | --- | --- |
| **DSH 桌面插件桥** | 本机回环 HTTP（`/health`、`/bind`、`/send`、`/status`、`/cancel`），`order: 9500` 规则注入 | **DSH `0.10.0`**（22 工具原顺序）：双握手声明 `supportsAutoWaitV1: true` 与 `toolTimeouts`（`#4/#5/#6/#8/#10/#15/#18` 为 **310s**，其余 10s），仅 `#14` 置 `job.sealed`，`quiet` 允许静默正常结束；旧 `0.9.1`/`0.9.0` 平滑降级走旧等待与旧提示词 | 保留原生插件生态；可选会话级「完全权限免审批」并在回合结束尝试恢复原预设 |
| **外部模型 API**（DeepSeek / 千问 Responses / 千问 Agents API / 兼容 Chat） | 主进程 HTTPS/SSE 驱动工具循环；千问 Responses 走 `conversation` 续链；Agents API 支持内联/托管 ID | **Chat & Responses 原生启用自动等待**（已知多工具批次仅尾步可等，过时 `_wait` 与专注帧自动折叠）；**千问托管（`qwen_agent`）** 因服务端 `required_actions` 期限暂走显式等待；支持在设置页挂载外部 Stdio / Streamable HTTP MCP（`mcp_<id>_` 命名空间隔离）与独立视觉/投画 | 密钥与 MCP 凭据经 `safeStorage` 加密；严格预算与不跨厂商混链 |
| **Antigravity CLI (`agy acp`)** | stdio JSON-RPC `session/new` / `session/resume` + `session/prompt` | 每轮挂载临时 `127.0.0.1` Streamable HTTP MCP（Bearer Token）；内置启动器默认启用自动等待，每次工具调用按 60 秒本地预算限制追加等待 | 保留本机全部原生工具；支持审批弹窗或模板级完全权限免审批（独立线程隔离） |
| **Codex App Server** | 直连 stdio `thread/start` / `thread/resume` + `turn/start` | 直连动态工具 RPC（严格校验 `threadId`/`turnId`）；内置启动器默认启用自动等待，按 60 秒本地预算限制追加等待；Schema 变化自动刷新工具快照并按记事本/日记恢复记忆 | 遵循单锁约束，冲突时不强抢；支持审批弹窗或模板级完全权限免审批 |
