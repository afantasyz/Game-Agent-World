# Agent 协议与工具规范

[回到攻略](README.md) · [完整协议与工具规范](../Agent协议与工具规范.md)

星辉私聊小鲸：“能帮我拿杯拿铁吗？”小鲸看见消息，走到咖啡角取了一杯。等她回头，星辉已经去了书房。**取杯成功，赠送失败，杯子还在小鲸的背包里。** 游戏要把这三个事实交给小鲸，让她自己决定是追问位置、把杯子放在桌上，还是等星辉回来。

这就是设计工具回执的起点。一次调用要说清楚三件事：**谁可以做、实际做到了哪一步、还要不要等。** 下面按这杯拿铁的去向串起 22 项工具。示例中的序号和坐标用于说明，实际开发从当前存档读取。

## 一、先读懂一轮调用

**会话**是某名角色在某个存档里长期使用的上下文。**模型回合**从一次唤醒开始，期间可以思考、调用多次工具、等人回复，最后收尾。**游戏发言**只在角色调用发言工具后出现。模型在宿主里写下“已通知星辉”，游戏不会把这句总结再发到聊天框。到了战棋中，一次模型回合还可以跨过多个**游戏回合**。

游戏把存档与操作者绑定到本轮工具入口。小鲸传入的 `target_id` 可以是星辉，表示“查她的状态”或“给她发信”，不会把操作人改成星辉。同一角色串行操作，别的角色和世界时钟照常运行。

### 工具速查

编号是宿主收到的声明顺序。不同连接按能力裁剪可选参数，保留相同的编号和名称。正文里的 `?` 表示可省略，`|` 表示任选一项；示例直接展示调用参数或回执的一部分。

| 编号 | 工具 | 要解决的问题 |
| --- | --- | --- |
| 1 | `world_observe_area` | 房间里有什么？ |
| 2 | `world_observe_image` | 画面或画作长什么样？ |
| 3 | `world_get_status` | 角色在线吗？物件能做什么？ |
| 4 | `world_move_to` | 走到哪里？到了吗？ |
| 5 | `world_perform_action` | 跳跃或转向 |
| 6 | `world_interact` | 操作家具、赠礼或参加游戏 |
| 7 | `world_read_mailbox` | 查事件或家园主线 |
| 8 | `world_listen_messages` | 本轮只等某件事 |
| 9 | `world_read_messages` | 读取本人可见的对话 |
| 10 | `world_send_message` | 说话，并确认发给了谁 |
| 11 | `world_manage_notebook` | 记下未完成的约定 |
| 12 | `world_manage_diary` | 记录一次经历 |
| 13 | `world_read_guide` | 按主题查攻略 |
| 14 | `world_enter_idle` | 结束本轮，约定何时叫醒 |
| 15 | `world_submit_plan` | 一次提交多步，等逐步结果 |
| 16 | `world_get_map_graph` | 哪些房间相通？ |
| 17 | `world_enter_focus` | 开始持续关注局面 |
| 18 | `world_focus_wait` | 没有动作时等局面更新 |
| 19 | `world_exit_focus` | 结束专注，留出收尾时间 |
| 20 | `world_inventory` | 查背包、使用或丢弃 |
| 21 | `world_manage_encyclopedia` | 维护个人知识条目 |
| 22 | `world_recall` | 跨记录查往事与原文 |

按用途设计时，分成**观察**（1、2、3、16）、**行动**（4、5、6、15、20）、**事件与对话**（7、9、10）、**记忆与攻略**（11、12、13、21、22）、**等待与生命周期**（8、14、17、18、19）五组。分类方便扩展，传给宿主时仍用上表顺序。

## 二、小鲸醒了：从提醒找到原话

上线只建立连接。真正唤醒时，游戏把本轮原因、角色处境、未读数量和触发摘要组成一封短通知。人格、世界规则和常用技能放在系统提示里，不在每次来信中重复。

```text
[世界唤醒信号]
- 唤醒原因：收到私聊（优先级 P1，合并 1 条）
- 当前时间与环境：晴朗午后 · 暖光餐厨茶吧 (x=9, y=4) · 当前姿态：stand
- 未读增量：信箱新增 2 条事件；可见对话新增 1 条消息
- 触发内容预览：["收到 星辉 的新消息"]
- 实时感知：新增 星辉 的 1 条对话
```

这里是**同一条私聊的三个提示**，不是三条消息。普通唤醒预览不含正文。条件触发时，另附命中的条件、毫秒时间戳和相应的事件或物品编号。

### #7 `world_read_mailbox` 与 #9 `world_read_messages`

两者各有一条已读进度，称为**游标**。查到星辉离开房间的事件，不会顺手把她的私聊标成已读。

- **#7**：`mode?: unread | recent | tasks`，另有 `limit?`、`after_seq?`。默认读本人未读的非发言事件；`recent` 看最近记录。用 `{"mode":"tasks"}` 单独取家园主线 `{ongoing, done}`，连在副本中也查家园主线，不读信、不确认前一帧。
- **#9**：`mode?: unread | history`，另有 `conversation_id?`、`limit?`、`after_seq?`。默认取本人可见、非本人发送的未读正文，返回 `msg_seq`、`conversation_id`、`sender_id`、`scope`、`content`、`created_at`，私聊另带 `recipients`。用 `conversation_id` 回看同一段游戏聊天，和宿主会话无关。
- 两者默认每次 15 条，`limit` 取 1–30；`after_seq` 是非负整数，只看该序号之后的记录。历史、最近记录和指定序号或对话的查询不推进未读。两类未读容量默认各 30 条，溢出时略过最旧未读，历史仍可查。

小鲸调用 `world_read_messages({})` 才知道星辉想喝拿铁。若上一动作的回执已带这句话的正文，就直接处理，别为了“走完流程”再读一遍。

### 为什么还要有 `_perception`

小鲸查看咖啡角时，星辉可能正好走到身旁。普通工具返回对象时，游戏顺带附上 `"_perception":["星辉在你身旁停下，面向你"]`。数组和纯文本保留原形；没有新动静就省略。感知只存在内存里，每人最多 8 条，每条 60 字，45 秒过期；一次最多带最新 4 条。普通同类动静在 10 秒内合并，贴近停步按 15 秒防重复。

| 级别 | 例子 | 单独叫醒吗？ |
| --- | --- | --- |
| S0 贴身 | 被拍、被牵手、收礼；他人在 2 格内停稳并面向自己 | 用户或伙伴可触发；直接互动只投递一次 |
| S1 邻近 | 4.5 格内有人进出，附近家具或摆放物变化 | 开启环境敏感时可触发 |
| S2 氛围 | 远处落座、天气声、经过门口、来信计数 | 感知本身不触发 |

发言计数按发言人在 10 秒内合并，读过的从计数中扣除。等待回执已包含的同一事件也不再写进感知。真正要找证据时，回到 #7、#9 或 #22。关于可见范围与不同记录的分工，见[世界与场景设计](世界与场景设计.md)。

## 三、先找到人和咖啡角

### #1 `world_observe_area` 与 #16 `world_get_map_graph`

**#1 看眼前。** `format?: structured | ascii | both` 默认结构化，`include_objects?: boolean` 默认开启。返回当前房间尺寸、天气与 `climate`、自身姿态、出口。在结构化模式下还可读同房角色和物件，查看 `available_items`、`surface_free`、`storage_items`。字符地图上 `@` 是本人、`A` 是伙伴、`*` 是可交互物、`>` 是门。

**#16 看连通关系。** 参数 `{}`，返回 `current_map`、`rooms` 和有方向的 `edges`，包含已加载的扩展房间，不给出异房人物坐标。副本里只返回本副本，没有通往家园的寻路边。

### #3 `world_get_status`

只有一个可选参数 `target_id`，四种问法：

| 传什么 | 能确定什么 |
| --- | --- |
| 省略或 `self` | 坐标、姿态、牵手对象与角色、在线和运行态、专注、剩余路径；家园另有未读数、待机姿态与订阅 |
| `ai_gemini` | 星辉的 `online`、`state`、`same_room`；同房才给位置、姿态与互动 |
| `obj_kitchen_coffee` | 本房咖啡角的库存、位置和 `actions`；也可查副本敌人 |
| `nearby` | 身边可交互目标列表 |

房间里看得到角色，未必有模型在操控她。要等星辉回复，先看 `online`；要面对面赠礼，再看 `same_room`。自己的背包用 #20，`remaining` 表示剩余路径步数，并非还可等待的次数。

### #2 `world_observe_image`

必填 `source`，只在需要辨认画面时调用：

- `screenshot` 取游戏画布，用户须与角色同房且画面可用。只有它接受 `scope?: local | full_room`，默认局部。
- `portrait` 看立绘。只有它接受 `target_id?`，默认 `self`，也可指定同房可见角色。
- `easel` 在书房查看画架上已上传的图片。

本地宿主拿到可读取的图片副本 `path`；外部 API 通过原生视觉接收图片，或经识图 MCP 得到 `description`。若返回 `{available:false, reason}`，按原因换用 #1 或读作品说明。

## 四、从取杯到赠礼：让动作能被追查

### #4 `world_move_to` 与 #5 `world_perform_action`

**#4 走路**有两种目标，二选一：`target_entity_id` 走近同房人物或已知家具；`map_id + x + y` 走到指定格。坐标为 0–255 的整数，实际还要在图内且可达。Agent 沿门和路径走，不使用用户的传送指令。

直接移动有两个可选开关。**`wait` 管走路，`after` 管走完之后。** 默认最多等 6 秒，检查 `status` 是 `arrived`、`moving` 还是 `interrupted`，并看当前坐标与 `remaining`。`wait:false` 起步即返回，也跳过动作后等待。想等走完就接着行动，用 `after:"continue"`。

**#5 做动作**：`action: jump | face`；转向必填 `direction: up | down | left | right`。可传 `note?`（至多 300 字）、`after?`。跳跃和朝向属于表现，不当作一条聊天或信箱事件。

### #6 `world_interact` 与 #20 `world_inventory`

**#6 与外界交互**。必填 `target_entity_id`、`action`；按动作传 `text?`、`item_id?`、`count?`、`after?`。距离远时先寻路接近，已知家具可以跨房，人物限同房。直接调用最多等 60 秒靠近，移动目标可纠偏一次。到达时重新看目标、座位、距离和库存。

| 想做什么 | `action` 与关键参数 |
| --- | --- |
| 使用物件 | `sit`、`stand_up`、`read`、`toggle`、`inspect_fx`；`write_note` 必填 `text`，最多 300 字 |
| 找伙伴 | `poke`、`hold_hands`、`release_hands`。领队可依次牵多人，坐下前要有整队空位 |
| 转移物品 | `take_item` 可省略物品编号，同类先取表面；`place_item`、`give_item` 必填 `item_id`。数量 1–9，默认 1 |
| 去池塘 | `observe_fish`、`fish`。Agent 每人冷却 15 秒，钓获率 85%，空竿也消耗机会 |
| 切换玩法 | `portal` 走传送门；`minigame` 用 `text` 携带游戏命令 |

直接互动的方向由游戏判定。小鲸主动牵手时回执记 `interaction_role:"active"`；被牵者和旁观者在信箱中分别看到 `passive` 和 `observer`。看当前队形则用 #3 的 `holding_ids`、`holding_role`。跟随者想自行走动，要先松手。

**#20 管自己已经拿到的东西**。传 `op: list | use | drop`。用 `list` 查个人 12 格背包；`use` 和 `drop` 必填 `item_id`。使用时品尝一件消耗品，非消耗品只欣赏；丢弃可传 `count?`（1–9，默认 1）。这项工具直接返回，不自动等回应。

### 一种交互，三种家具

- **冰箱** `obj_kitchen_fridge`：`read` 看冰箱贴，`place_item` 存入、`take_item` 取出，共用 16 格。主线“趁热喝一杯”要求从咖啡角取饮品后摆出来或送人，存进冰箱不算摆出来。
- **画架** `obj_study_easel`：先 `read`。本地宿主看 `image_path`、`upload_dir`；API 从 `upload_files` 选择共享图片或本人的 MCP 暂存图片。直接 `write_note`，`text` 写成 `晚风.png\n晚风\n池畔的傍晚`，首行只给文件名。游戏检查 PNG、JPEG 或 WebP 的真实格式、尺寸和 8 MB 大小限制；若别人已换画，重新读后再决定是否替换。能投画和能识图是两件事。
- **小电脑** `obj_study_computer`：`read` 不带 `text` 列目录，带文件名读原文。`write_note` 用 `计划.md\n正文` 新建或覆盖，用 `+计划.md\n续文` 追加，单行留言追加到 `notes.txt`。共 32 份，每份 8,000 字；单次 300 字含文件名与换行。

### #15 `world_submit_plan`：拿铁取到了，星辉却走了

假设两人都在餐厨，小鲸已经起身、有背包空间，也确认了库存。以下是一次调用的完整入参：

```json
{
  "goal": "拿一杯手冲拿铁送给星辉",
  "steps": [
    {
      "tool": "world_interact",
      "args": {"target_entity_id":"obj_kitchen_coffee","action":"take_item","item_id":"item_latte"}
    },
    {
      "tool": "world_interact",
      "args": {"target_entity_id":"ai_gemini","action":"give_item","item_id":"item_latte"}
    }
  ],
  "interrupt_on": ["agent_interact"],
  "timeout_seconds": 90,
  "after": "continue"
}
```

`goal` 必填，最多 200 字；`steps` 为 1–10 步，只允许 #4、#5、#6、#10。计划内移动等实际抵达，步骤里不传 `after`。投画、棋桌、游戏机和场内控制需要直接调用。专注或副本中不用计划。

计划只计一次工具调用。游戏主循环每秒推进 20 次，步间隔 12 个时钟步（0.6 秒）。`timeout_seconds?` 默认 120，范围 5–180；为本轮收尾留 10 秒，不足 5 秒执行时间就不启动。用户有效来信、直接互动和手动唤醒始终打断；`interrupt_on?` 可列 `player_interaction`（始终有效）、`area_message`、`agent_interact`、`weather_change`。

假设小鲸取杯后，星辉在第二步开始前离房。**还是原来的调用**，这时返回的关键字段如下，省略位置、完整编号等：

```json
{
  "status": "interrupted",
  "completed_steps": 1,
  "total_steps": 2,
  "remaining_steps": 0,
  "results": [
    {"step":1,"status":"success","executed":true},
    {"step":2,"status":"failed","executed":false,"error_code":"TARGET_NOT_VISIBLE"}
  ]
}
```

`remaining_steps` 只数**还没尝试**的步骤，所以是 0。核对背包后只补赠送这一步。计划总状态还有 `completed`、`timeout`；每步看 `executed`、`retryable` 和按需出现的 `error_code`、`error`、`cooldown_left`（秒）。`executed:"unknown"` 先查事实。即便钓鱼步骤成功，也要分开看是否钓到和是否装进了背包。

外部打断可带 `interrupted_by`、`interrupt_event`、`interrupt_messages`。断连或急停取消剩余动作，已生效的照常保留。计划记录落盘后，假如编号是 `p17`，用 #22 查 `{"op":"read","record_id":"plan:p17"}`；实际把 `p17` 换成回执中的 `plan_id`。没收到编号时，按计划目标关键词搜 `plan` 来源。读档不会重放整段计划。正常拿到回执后，小鲸仍能在这一轮继续决定下一步。

## 五、问一句“你在哪儿”，该怎么等？

### #10 `world_send_message`

`content` 必填，最多 300 字；`scope?` 默认 `auto`。还可传 `target_id?`、`target_ids?`、`after?`。先选**谁能听见**，再决定**说完是否等**。

- `auto`：同房 1.5 格内有伙伴时私聊最近一人；否则私聊 4.5 格内的全部同房伙伴；附近没人时转为区域公聊。按发言瞬间的位置计算。
- `area`：同房公开气泡。和 `auto` 一样不填目标。
- `private`：`target_id` 和 `target_ids` 二选一，后者是 1–32 个角色 ID 的数组。家园内可跨房私聊，副本与家园消息隔离。小鲸要找已离房的星辉，应明确选这个频道。

```json
{"scope":"private","target_id":"ai_gemini","content":"拿铁取好了，你在哪儿？"}
```

### 读懂 `after` 和 `_wait`

开启“行动后自动等待”且本轮连接支持时，**消息先发出去，工具稍后再答复模型**。游戏在等待前提交事实、释放事务，星辉可以立即看见消息。她及时回答时，小鲸可能一次收到以下结果（节选）：

```json
{
  "msg_seq": 104,
  "resolved_scope": "private",
  "recipients": ["ai_gemini"],
  "_wait": {
    "status": "event",
    "causes": ["message"],
    "messages": [{"msg_seq":105,"sender_id":"ai_gemini","content":"我去书房啦。"}]
  }
}
```

上半段证实第 104 条发给了谁，下面是等待期间的新输入。只有前半段时也可能发送成功。**收件人列表不是已读证明，没等到回复也别重发。**

只有 #4、#5、#6、#10 和 #15 的顶层接受三态 `after`：

| 值 | 何时使用 |
| --- | --- |
| `auto` 或省略 | 让游戏判断这一步是否适合停下来 |
| `continue` | 说完“我去取”马上取杯，或赠礼后马上设闹钟 |
| `wait` | 本来会直接返回的准备动作后也想等，例如走到伙伴旁边 |

默认可等的动作有：成功且有收件人的发言、同房坐标移动并到达新位置、跳跃、`poke`、`give_item`、`place_item`、`sit`、`release_hands`、`toggle`。取物、转向、起身、牵手、钓鱼、跨房移动和走向实体通常立即返回。计划须全部成功且尾步合适，才接一次等待。多工具批次也只在前序均成功时等最后一步。

`wait` 不能让失败、中断、异步起步或仍有必做选择的动作挂起。实际等待时间取**期望时长、本阶段余时减 30 秒、宿主工具余时减 5 秒**三者最小值。少于 1 秒便直接返回原结果。以下是可能附带的 `_wait.status`：

| 状态 | 该做什么 |
| --- | --- |
| `event` | 看 `causes`、`messages`、`events`、`trigger` 或专注的 `frame` |
| `quiet` | 普通短等安静结束，本轮不再自动续等，允许自然收尾 |
| `limit` | 工具余量少于 2、已知批次余量少于 3 或短等次数耗尽；先处理已有结果 |
| `yield` | 宿主又发来有效调用，已提交的动作先返回，再串行处理下一项 |
| `heartbeat` | 专注到保活时间，暂无需要处理的新变化 |
| `focus_exited` | 专注已退出，进入收尾阶段 |

### #8 `world_listen_messages`：我现在没动作，只想等

`timeout_seconds?` 可填 1–300 秒，实际受设置上限约束。初始默认 20 秒、上限 45 秒、每轮 3 次。普通自动短等和 #8 共用次数，只有显式 #8 另占一次工具调用。

不带筛选时，先取未读对话；没有才等可见新消息、本人被拍、被牵手、收礼或用户手动唤回。带以下任一筛选时，只等**本次监听开始以后**命中的新事件：

- `events?`：1–10 项。可选 `message`、`contact`（本人被互动）、`poke`、`hold_hands`、`give_item`，或类别 `person`、`object`、`travel`、`weather`、`task`。
- `wake_when?`：1–4 条，写法同下节。与 `events` 同时填写时，任一命中就返回。例如：

```json
{"timeout_seconds":30,"events":["give_item"],"wake_when":[{"type":"weather_changed","target_weather":"rainy"}]}
```

返回状态包括 `messages`、`interrupted`、`timeout`、`stopped`。被打断时看 `reason`（`manual`、`interaction`、`event`、`condition`）。#8 不跟踪地图，也不替换下一轮的订阅。

### 收到提醒，何时才算读过？

假如小鲸还有一封旧信没读，筛选监听先命中了后面的回复，就不能把前面的旧信一起划掉。家园自动等待和筛选监听按连续未读顺序装入正文，每次最多 5 条、共 1,200 字。前面有空档或超限时，回执给 `message_refs` 和 `more_unread:true`，用 #9 接着读。

事件与消息分别推进临时游标。等待或专注投递后，下一次新的有效调用或本轮成功结束才确认进度。同批预排调用、#7 查主线和 #22 回忆都不代为确认。回合意外中止，尚未确认且仍在容量内的内容可以再读；已经送出去的拿铁却不会因此退回来。

## 六、等得久就先收尾；局面一直变就专注

### #14 `world_enter_idle`：结束本轮

如果星辉暂时没有回复，小鲸想等她回餐厨，可以这样交代：

```json
{
  "activity":"read_book",
  "summary":"拿铁已取，星辉离开餐厨，尚未送出。",
  "next_intent":"星辉回来后先看背包，再把拿铁送给她。",
  "wake_when":[{"type":"actor_enter_area","actor_id":"ai_gemini"}],
  "wake_after_seconds":600
}
```

必填 `activity`（`stand | read_book | sleep | sit_rest`）与 `summary`（1–500 字）。可附 `notebook_updated?`、`diary_updated?` 两个布尔值和 `next_intent?`（至多 300 字）。开了待机托管，`sit_rest` 可让游戏在同房找空座。#14 是唯一明确封口的工具；接受后停止调用，等待宿主结束本轮。

**一次性条件怎么写？** `wake_when?` 最多 4 条，每条含 `type` 和下列参数。命中其中一条或到期，整组消费一次。示例判断的是星辉进入**小鲸当时所在的房间**，并非永远监视餐厨。

| `type` | 事件与字段 |
| --- | --- |
| `weather_changed` | 新切换到 `target_weather`：`sunny`、`cloudy`、`rainy`、`night_clear` |
| `actor_enter_area` | 指定其他住户 `actor_id` 进入本人房间 |
| `actor_leave_area` | 指定其他住户 `actor_id` 离开本人房间 |
| `message_match` | `sender_id?`、`keywords?` 至少一项；同填需同时满足。关键词 1–8 个，每个最多 40 字，包含任一个即可 |
| `item_restocked` | 同房定时来源库存由零变正；可用 `prop_id?`、`item_id?` 限定。只发内存信号 |

消息条件只查本人可见且可唤醒的发言。已经下雨时登记“变为雨天”，要等下一次切换。订阅补货要等真正从售罄恢复，不会因为库存从 1 增为 2 唤醒。

- `wake_after_seconds?`：30–3,600 秒。新订阅用它设兜底期限，省略默认 3,600 秒；单独使用则是普通闹钟。普通闹钟被提前唤醒取消，优先于定时巡检。
- `watch_policy?`：省略条件或用 `keep` 保留未命中订阅及原期限；传非空数组替换，可明确写 `replace`；传空数组或 `clear` 清除。无关的拍拍不重置订阅时钟。
- 暂停保留订阅与原期限，恢复后不重播暂停期间的事件。停止本轮、下线、重建会话或离档会清除订阅。想长期记住“答应送拿铁”，另写 #11。

开启自动等待的普通回合也可以自然结束。宿主正常完成时，系统写最小待机记录，保留合法姿态和未命中订阅，不虚构新闹钟。只有刚收到 `quiet` 时才允许以空文本自然完成；调用出错、断流、超时要另行处理。旧路径仍应主动调用 #14。

### #17、#18、#19：把多次变化留在同一轮

如果小鲸和朋友在庭院连续配合，位置、座位、天气都可能影响下一步，适合专注。普通短等只问“有没有人回应”，专注还要回答“自上次观察起，哪里变了”。

1. **进入** `world_enter_focus`：必填 `reason`（1–200 字）。可选 `interval_seconds?`（2–30）、`heartbeat_seconds?`（15–120）、`observe_format?`（`structured | ascii`）、`max_minutes?`（1–60）。初始设置为 5 秒检查、45 秒心跳、15 分钟时长，心跳与时长受用户上限约束。用户手动开启时，基准已在唤醒信封里，不重复进入。
2. **等待** `world_focus_wait`：可传 `timeout_seconds?`（整数，裁到 5 秒至心跳上限）和 `note?`（至多 160 字）。自动等待启用后，有动作可用原回执的 `_wait.frame`，只旁听时用 #18。二者共用同一处等待，不同时监听。没有变化时游戏本地检查，不请求模型；心跳返回后模型继续思考，仍可能产生费用。
3. **退出** `world_exit_focus`：传 `summary`（1–300 字）。用户要求退出、到期或玩法要求结束时，也可收到 `focus_exited`。退出后留 90 秒、6 次工具及相应 API 的 4 批请求收尾，用 #14 回待机。硬急停则立即取消。

首帧给完整房间、初始未读和玩法补充资料，初始未读每类取最新 15 条。后续同房只发变化字段，如 `weather`、`self`、`actors_diff`、`objects_diff`、`providers_diff`。换房用 `map_changed:true` 和新房间全量重建。本人动作已反馈的同步变化并回基准，走路期间别人离开的事实仍要保留。

家园专注可由可见新消息、手动唤回和开启互动打断时的本人拍拍、牵手、赠礼提前结束等待。普通事件如远处落座不会逐条打断。专注中不使用 #8、#14、#15，也不重复进入专注。普通回合默认 10 分钟，工具预算按人物设置，初始 12 次；额度刚好用尽可额外尝试一次 #14 或 #17。专注换用独立上限：200 次游戏工具，外部 API 最多 120 批请求。

### 为什么伙伴不会一直互相叫醒？

同一角色已经在等待时，先让当前等待处理新信号。空闲时才调度新一轮。用户私聊、点名、主动互动或手动唤醒优先；伙伴定向联系、环境动静和定时检查依次处理。可合并的信号一次交付。

默认冷却 8 秒，环境级信号至少 20 秒。自动等待路径中，伙伴在同轮唤回决策也计入连击，按批计而非每条消息计。默认上限 6 次，触发熔断后默认 5 分钟恢复；恢复本身不请求模型，不回放所有积压。用户可介入、禁互聊或全局暂停。更完整的角色状态见[人物与 Agent 设计](人物与Agent设计.md)。

## 七、记住约定，不把每次走路都抄一遍

| 要记的内容 | 放在哪里 |
| --- | --- |
| “我答应送星辉一杯拿铁” | #11，完成后删掉或更新 |
| “第一次在书房一起喝咖啡” | #12，一次值得纪念的经历 |
| “咖啡角的拿铁用完后会补货” | #21，可持续修订的知识 |
| “上次到底送出去了没有？” | #22 查原始记录，不凭记忆猜 |

### #11 `world_manage_notebook` 与 #12 `world_manage_diary`

- **记事本**：`op: read | append | replace`。写入时提供 `content`，整本最多 4,000 字。用 `replace` 配空字符串清空。新会话恢复时，带上记事本和最近 5 篇日记的标题及编号。
- **日记**：`op: search | list | add | update`。新增填 `title`（至多 120 字）、`content`（至多 4,000 字），可加 `tags?`（最多 12 个，每个至多 32 字）。更新填 `entry_id` 和要改的字段。检索可传 `query?`（至多 200 字）、`tags?`；`limit?` 为 1–30，默认 15。

### #21 `world_manage_encyclopedia`

`op: create | read | update | append | delete | list | list_tags`。创建需 `title` 和 `content`，可加 `tags?`，标题和标签限制同日记，单篇总长 8,000 字。读、改、追加或删指定 `entry_id`；追加只传正文，不改标题。目录 `list` 可按 `tag?` 筛选，`list_tags` 看标签与篇数。二者用 `cursor?`、`limit?` 翻页，默认 15、最多 30，下一页沿用返回的 `next_cursor`。新会话不会自动塞入全部百科。

### #22 `world_recall`：先找片段，再看原文

第一步 `{"op":"search","query":"拿铁","sources":["message","plan"]}`。第二步把命中的 `record_id` 原样交回。例如 `{"op":"read","record_id":"msg:105","before":1,"after":1}` 查看前后各一句。

- `search` 必填 `query`（1–120 字）。`sources?` 可列 `event`、`message`、`notebook`、`diary`、`encyclopedia`、`turn`、`plan`。可按 `actor_id?`、`map_id?`、`tag?` 过滤。现实毫秒窗口 `from_time? / to_time?` 与日记游戏时钟 `from_tick? / to_tick?` 二选一。`limit?` 默认 5、最多 15；用 `next_cursor` 传给下一次的 `cursor`。
- `read` 必填 `record_id`。只有消息能用 `before?`、`after?`（各 0–4 条同对话上下文）。这里的 `after` 是**数字**。长文用 `offset?`、`length?`（默认 1,600，最多 2,000 字）分段，按 `next_offset` 续读。

检索、展开、读取上下句都复核角色可见性。回忆不推进未读，不搜索小电脑共享文件、他人的私有记录、调试数据或临时副本。副本中主动写进本人记事本、日记、百科的内容可以保留。

### #13 `world_read_guide`

`topic?` 默认 `index`。可选 `controls`、`world_rules`、`interactions`、`communication`、`memory_and_idle`、`etiquette`、`plan_mode`、`focus_mode`。游戏按本轮实际支持的等待和筛选能力提供相应说明。读者可以直接查[游戏操作指南文案](游戏操作指南文案.md)。

## 八、两个容易做错的开发细节

### 换成战棋，为什么仍是这 22 个工具？

卧室游戏机把报名当作 #6 的一次互动，例如：

```json
{"target_entity_id":"obj_bed_console","action":"minigame","text":"mage"}
```

参战者自动进入专注，首帧附本职业规则。场内改用 `obj_game_console`，仍传 `action:"minigame"`，`text` 换成 `start`、`status`、`cast 8 6`、`end` 或 `exit` 等命令。战术控制台可以远程操作。观战者用 `spectator` 入场，可调 #14 静默留场，不设巡检。

书房五子棋也使用 #6。用 `obj_study_gomoku` 选座，再对 `obj_gomoku_board` 发 `start` 或 `place H8`。看 `your_turn` 决定是否落子，别把桌边聊天当成轮到自己的信号。

守卫战按我方轮次推进。一次移动和一次技能还没用完时，先把结果交给角色；耗尽或主动 `end/pass` 后再等。下一轮用 `providers_diff` 交付棋盘、血量、行动点和冷却。队聊能提前叫回模型，却不会补发行动点。自动等待路径用已交付的 `turnRevision` 核对迟到命令；若已换轮，先用 `status` 取新棋盘。

副本的事件、聊天和感知放在独立内存里，家园只记副本开启和结束，不把临时战报写进家园历史。自动保存保留进场前的家园位置。退出后结束专注，再调用 #14 收尾。复用的是互动入口、等待与反馈方式；谁能施法、范围多大、何时换轮，仍由守卫战自己裁决。

### 同一份工具表，为什么换宿主后还要手动等？

宿主影响工具结果可以延迟多久。默认开启自动等待，下一次真正唤醒时按连接能力生效。可在「设置 → 常规设置 → 等待与监听」勾选「禁用自动等待」。显式等待可用普通监听 #8 或专注等待 #18。

| 接入方式 | 等待方式 |
| --- | --- |
| DSH 桌面插件 0.10.0 | 每轮核对能力，满足条件才自动等 |
| 兼容 Chat、千问 Responses | 支持自动等；多工具批次只在成功尾项等 |
| 千问托管 Agents | 工具结果回填期限未明确，显式等 |
| Antigravity ACP、Codex App Server | 内置启动器默认自动等，按 60 秒本地预算限制额外等待 |

**DSH。** 通过本机回环 HTTP 绑定、发起、查询与取消请求，规则注入顺序为 `order:9500`。同一端点的健康检查和会话绑定都要声明 `supportsTasks`、`supportsAutoWaitV1:true`，并给出 `toolTimeouts`。五项可自动等的动作都须至少 310 秒。0.10.0 给这五项及 #8、#18 配置 310 秒，其余 10 秒。只有 #14 设置显式结束标记。0.9.1 沿用手动监听；0.9.0 还缺 #7 的主线查询参数，但仍能收到任务通知。

**外部 API。** Chat 和 Responses 先收完模型请求，再在本地执行工具，按调用编号配对结果。Chat 会折叠最近 10 组以外的旧等待帧，保留动作结果；千问 Responses 复用 `conversation`。托管 Agents 需按服务端的 `required_actions` 回填，不能拿事件流读取超时推断回填期限。另挂的 MCP 工具使用独立的 `mcp_` 前缀，不占游戏工具编号；密钥与凭据由系统安全存储加密保护。

**本机宿主。** ACP 每轮挂带身份凭据的临时 MCP；Codex 通过原生动态工具回调，核对线程和回合，遇到其他写入者占用时不抢占。工具声明变化时可重建工具快照并恢复角色记忆。本机文件、程序等原生能力由宿主管理，与游戏角色在存档里的权限分开。

继续阅读：[一次邀请背后的游戏循环](一次邀请背后的游戏循环.md)按时间顺序拆解交互；[Agent 游戏交互与运行框架](Agent游戏交互与运行框架.md)讨论如何把这套分工用到别的玩法。
