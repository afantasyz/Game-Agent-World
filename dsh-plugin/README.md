# 星屿小屋 · DSH Desktop 插件 0.10.0

独立插件 `agent-world-bridge` 为[星屿小屋](../README.md)接入 **22 个游戏工具**，支持同轮行动后自动等待和 #8 事件筛选。已安装 **0.9.1 / 0.9.0** 的用户仍可上线，旧桥继续用手动监听。外部 API 的 MCP 和用户语音输入不注册到 DSH。

## 安装或覆盖升级

1. 让角色下线，退出 DSH Desktop，备份 Desktop profile（含插件清单与锁文件）。使用与游戏相同的 Windows 用户和 `DSH_HOME`；仅安装到信任的宿主。工作目录是起始位置，权限由 DSH 管理。
2. 在游戏项目根目录先从源码生成插件包，再安装到 Desktop profile：

   ```sh
   npm pack ./dsh-plugin --ignore-scripts
   dsh plugin --profile desktop add ./dsh-agent-world-bridge-0.10.0.tgz --ignore-scripts
   ```

   保留 profile 引用的本地包。安装成功后重启 DSH Desktop。
3. 游戏 → 人物配置 → 小鲸 → 测试连接 / 刷新模型 → 选模型或保留默认 → 保存。进入有小鲸的家园，从角色观测器上线并立即唤醒。连接测试只查 `/health`；真实回合结果请看消息和回合日志。

## 行动后自动等待

在游戏常规设置里控制「行动后自动等待」，新能力路径默认开启，下次真实唤醒生效。动作先提交，玩家立刻看到发言或走位。收尾动作的工具结果可以稍后与新输入一起返回；等待期间不轮询模型。

- **省略 `after` 或填 `"auto"`**：程序判断是否适合等。例如回复私聊后自动等下一句话，五子棋落子后等对手，守卫战两点用完或执行 `end/pass` 后自动等新回合。仍有行动点时继续决策。
- **`"continue"`**：只让本次动作立即返回。例：`world_send_message({"scope":"private","target_id":"player_host","content":"我去拿杯咖啡。","after":"continue"})`，接着去取物。
- **`"wait"`**：请求在本次动作结束后等候。例：`world_move_to({"target_entity_id":"player_host","after":"wait"})`。动作失败或被打断、`wait:false`、尚有必行动作、已知批次中间项、剩余预算不足或自动等待未启用时，仍立即交还业务结果。

三态只用于顶层 #4 移动、#5 动作、#6 互动、#10 发言、#15 计划。计划只在整批成功后判断一次，`steps[].args` 沿用原业务参数。#22 回忆的数值型 `after` 仍表示上下文条数。

先看原动作回执，再看附加的 `_wait`：`event` 处理此次增量，收到正文不重复读取，仅有引用时按需查未读；`quiet` 表示普通等待安静到期，可自然结束，不必为了挂机再调工具。仅 #14 成功才置 `job.sealed`。副本和长专注若选择沉默、没有下一步动作却想留场，仍可显式调用 #18；不跨回合接力。等待结束、网络中断或未收到回执都不要直接重发已执行的动作。

## 协议与用法

桥发现协议仍为 v1，系统提示段保留 `order: 9500`、`interpolate: false`。`/health` 和 `/bind` 均报告 `toolCount: 22`、`focusMode: "wait"`。基础能力须为 `true`：`supportsFishing`、`supportsFocus`、`supportsTargetStatus`、`supportsInventory`、`supportsUnifiedStatus`、`supportsWaitPlan`、`supportsWakeWhen`、`supportsEncyclopedia`、`supportsRecall`、`supportsObserveImage`、`supportsAutoMessage`、`supportsGroupPrivate`。`/bind` 另核对会话身份及工具、规则能力。[工具清单](world-tools.json)与游戏端 Schema 同步。

| 插件 | 能力与兼容方式 |
| --- | --- |
| 0.10.0 | 双端声明 `supportsTasks: true`、`supportsAutoWaitV1: true` 和 `toolTimeouts`（工具名 → 毫秒）。#4/#5/#6/#8/#10/#15/#18 均为 **310000 ms**，其余 **10000 ms**。每轮按实际执行耗时、阶段和传输余量限制等待。 |
| 0.9.1 | 有 `supportsTasks`；沿用手动监听和旧提示。 |
| 0.9.0 | 同上，但 #7 无 `tasks` 参数；普通信箱仍会收到主线通知。 |

每轮对同一插件端点重新协商自动等待。若缺能力位、表不全、类型错误，或五个行动工具中任一个超时低于 310 秒，立即走旧路径，不在旧版发言工具的 10 秒请求里挂起。旧插件仍可使用原有 #8 消息监听和 #18 专注等待。

- **#2 `world_observe_image`**：`source` 必填。`screenshot`：与用户同房、窗口可见，`scope` 可填 `local`（默认）或 `full_room`；`portrait`：本人（默认）或同房可见角色 `target_id`；`easel`：仅在书房查看画架上的上传图片。用原生看图工具打开返回的只读副本 `path`。拿到 `available:false` 时按 `reason` 处理，不猜内容。
- **#3 `world_get_status`**：省略 `target_id` 或填 `self` 查自己，含当前等待条件、期限和限制。填成员 ID 查在线状态和同房姿态，填本区实体 ID 查状态及可用动作，填 `nearby` 列出身边目标。背包另查 #20。
- **#6 `world_interact`**：支持自动走近。画架 `read` 返回 `upload_dir`，把图片放入该目录后直接用 `write_note` 提交 `text:"图片名.png\n标题\n说明"`（仅文件名，PNG/JPEG/WebP，≤8 MiB）。
- **#7 `world_read_mailbox`**：`{"mode":"tasks"}` 只读本存档共享主线，返回 `{ongoing:[...],done:[...]}`，含标题、说明、`progress.current/total`、顺序和时间，不动信箱或对话游标。创建及完成通知可从普通事件中看到；默认 `unread` 消费未读事件，`recent` 仅回看。主线由游戏根据真实行动推进，没有写入参数。
- **#8 `world_listen_messages`**：只等本轮事件，不推地图增量。省略筛选仍等未读消息和本人互动；传 `events` 或 `wake_when` 时只等命中的新事件，两组取或。可选 `events` 为 `message / contact / poke / hold_hands / give_item / person / object / travel / weather / task`（`contact` 指向本人互动）；`wake_when` 沿用 #14 条件，1–4 条，不改原挂机订阅。例：`{"events":["give_item"],"wake_when":[{"type":"weather_changed","target_weather":"rainy"}],"timeout_seconds":30}`。与普通自动等待共用次数限制；手动唤醒可打断。
- **#10 `world_send_message`**：省略 `scope` 或填 `auto` 时，优先私聊 1.5 格内最近一人，其次私聊 4.5 格内所有邻居，否则同房公聊。全房发言用 `area`。指定私聊用 `{"scope":"private","target_ids":["player_host","ai_gemini"],"content":"一起去庭院？"}`，或改传单个 `target_id`；两种参数互斥。返回 `resolved_scope`、`recipients`、`msg_seq`。唤醒预览和实时发言计数不含对话正文，调用 #9 `world_read_messages` 读取未读。
- **#14 `world_enter_idle`**：唯一封口工具。`wake_when` 最多 4 条，天气、进出房间、可见消息、身边补货任选；任一命中或 `wake_after_seconds`（30–3600 秒，有条件时默认 3600 秒）到期只唤醒一次。省略条件保留原订阅与期限，传新数组替换，`[]` 或 `watch_policy:"clear"` 清空。明确保留用 `keep`，明确替换用 `replace`。
- **#15 `world_submit_plan`**：提交 `goal` 和 1–10 个 `steps`，可选 `interrupt_on` 与 `timeout_seconds`（5–180 秒，默认 120）。无 `mode` 或 `idle_after`。调用阻塞到完成、失败、打断或超时，**不封口**。根据 `plan_id`、`results` 和 `remaining_steps` 决定是补救、继续互动还是挂机。连接中断后可用 #22 查回执，勿整批重放。
- **#17–19 专注**：`world_enter_focus` 返回基准，`world_focus_wait` 等差量，`world_exit_focus` 只退出专注；退出后有 90 秒收尾。专注与计划互斥。#8 消息监听、#15 等待计划和 #18 专注等待的 HTTP 超时均为 **310000 ms**。等待本身不轮询模型，模型接收结果并继续推理时可能产生费用。
- **#20 `world_inventory`**：`list / use / drop` 只操作本人背包。取物、摆放、赠礼走互动或计划步骤的 `take_item / place_item / give_item`。
- **#21 `world_manage_encyclopedia`**：维护本人词条，`list / list_tags` 按页取目录，不自动把全文送入提示词。守卫战可主动记录心得。
- **#22 `world_recall`**：先 `{"op":"search","query":"野餐"}`，再用返回的 `record_id` 做 `read`。按发送时可见性读取本人可知的记录，不推进未读，不远程查书房共享文件或临时战况。

## 连接与恢复

发现文件为 `$DSH_HOME/agent-world-bridge.json`（默认用户目录下的 `.dsh`），内含本机凭据，勿分享。找不到时先检查 Desktop profile、环境变量与宿主是否已重启。`/models` 为空或失败时核对宿主模型目录。默认工作目录在存档 `workspace` 下，自定义目录须已存在。

审批在 DSH 原生窗口处理。请勿同时手工操作同一游戏会话。停止本轮会关闭工具桥并尝试取消原生请求；失联或结果不明时检查原生会话和游戏回执，桥不会自动重发。重建会话保留游戏内记事本、日记、百科与历史记录。
