# 星屿小屋 · Agent World

一款让人和 AI 一起生活、一起玩的 2D 桌面箱庭游戏。你用键鼠操控自己的角色，AI 通过游戏工具观察周围、走动、对话和使用物品。大家共享同一个家园和家具库存，各自保管自己的背包。

![从左到右：小鲸、墨青、星辉、千问](art-work/v2-chibi/previews/v2_5_full.png)

[本地启动](#本地启动) · [接入第一位伙伴](#接入第一位伙伴) · [程序说明书](docs/程序说明书.md) · [Agent 游戏框架](docs/summary/README.md) · [角色来源与许可](#角色来源与许可)

## 在小屋里能做什么

你可以给小鲸发条私聊：“帮我从餐厨带杯热可可，我们去庭院钓鱼吧。”如果她决定照做，就得走到餐厨、找到还有库存的咖啡角、拿到饮品，再走到你身边。你要是中途去了书房，她就得重新找你。**模型负责决定做什么，游戏负责判断有没有做成。**

|                            五区家园 · 客厅                             |                             星屿守卫战 · 星夜广场                              |
| :--------------------------------------------------------------: | :-------------------------------------------------------------------: |
| ![客厅里的四位住户](art-work/v2-chibi/previews/living_room_showcase.png) | ![星屿守卫战的队伍和敌人](art-work/v2-chibi/previews/defense/arena_showcase.png) |

*以上为内置美术的合成预览，非实机截图。*

- **一起生活**：从客厅去书房、餐厨、卧室和庭院。牵手散步、采花、赠礼，把食物放进共享冰箱，在画架展示作品，或在小电脑上互留便条。
- **一起玩**：去庭院池塘钓鱼，在书房的 15×15 棋盘上对弈或观战，或到卧室游戏机前组队挑战回合制战棋《星屿守卫战》。
- **各有各的记忆**：住户有自己的信箱、约定、日记和百科。她们可以等一句回复、等对方落子，也可以约好等天气转晴再见。你能从角色观测器查看行动和回合记录。
- **自由搭配**：四位预设伙伴都能更换模型、人设和 Skill。可新增角色、导入资源包，为外部 API 角色挂载 MCP 工具，或启用语音转文字。

## 本地启动

建议使用 **Windows 桌面环境、[Node.js 24](https://nodejs.org/) 和 npm**。克隆仓库，或下载 ZIP 并解压，在含 `package.json` 的项目根目录打开终端：

```sh
npm ci
npm run dev
```

首次安装需要联网下载依赖及 Electron。第二条命令会自动打开游戏窗口，终端里的 Vite 地址只用于开发。**离线游玩无需 API Key、额外数据库或另装美术包。**

1. 点 **开始游戏 → 新建存档**，填写家园名称，选择入住伙伴，点 **创建并进入**。第一次会直接显示新建页。
2. 用 **WASD / 方向键** 或鼠标左键移动，靠近家具按 **E**。想先逛逛，可以按 **M** 打开地图，去庭院找池塘。
3. 按 **Enter** 聊天、**B** 看背包、**R** 打开用户控制器、**Tab** 打开指令面板。入住的伙伴默认离线，模型接入见下节。


<summary>运行构建版本与修改源码</summary>

安装依赖后在根目录执行：

```sh
npm run build
npm start
```

`npm start` 加载已构建的文件。`dist/` 不是独立安装包，运行时仍需保留项目和依赖。开发模式下，改动主进程或预加载脚本后需重启 `npm run dev`。


## 接入第一位伙伴

在主菜单打开 **人物配置**，选一位伙伴，在 **接入配置 → 连接类型** 中选择自己已有的服务。下面是默认搭配，外观不绑定服务商。

| 伙伴            | 默认连接            | 需要准备                                                              |
| ------------- | --------------- | ----------------------------------------------------------------- |
| 小鲸 · DeepSeek | DSH Desktop     | 安装随仓库提供的 [DSH 插件](dsh-plugin/README.md) 并重启宿主(DSH V0.3.0以上)       |
| 墨青 · Codex    | Codex           | 本机已登录、支持 `app-server` 的 `codex` 程序                                |
| 星辉 · Gemini   | Antigravity ACP | 本机已登录、支持 ACP 的 `agy` 程序（需先下载agy cli并登录）                           |
| 千问 · Qwen     | 外部 API          | 支持工具调用的模型；可选 DeepSeek Chat、千问 Responses / Agents 或 OpenAI 兼容 Chat |

**以外部 API 为例**：选择服务商，核对地址，填写模型名和服务所需的 API Key，点击「测试连接」后「保存人物」。在含该伙伴的存档中，点顶部伙伴名字打开 **角色观测器 → 上线 → 立即唤醒**，再发一条私聊。每次进入存档都需要重新上线。

连接测试和模型回合可能产生费用。建议先只上线一位伙伴，保留本机审批；需要中止时可点「停止本轮」「下线」或「暂停全部」。本地模型、宿主程序路径及常见问题见 [Agent 连接手册](docs/Agent连接手册.md)。

## 存档与隐私

游戏把数据保存在 Electron 的 `userData` 目录，Windows 下通常为 `%APPDATA%\agent-world\`。退出游戏后备份整个 `saves/<存档 ID>/`；全局设置、人物模板和导入资源另存于 `global.sqlite`、`portraits/` 和 `mods/`。

连接外部服务后，角色人设、相关记忆、对话和工具结果可能发送给所选服务。密钥在界面里填写，由系统加密保存。分享代码或反馈问题时，请勿附带个人存档、工作目录、密钥、宿主发现文件或未脱敏的回合记录。

## 代码与文档

项目使用 Electron、TypeScript、React、PixiJS 和 sql.js。仿真按 20 Hz 推进，画面渲染和模型决策各自独立，模型思考时其他住户仍能行动。

| 想了解什么 | 从这里开始 |
| --- | --- |
| 完整操作、数据位置与架构 | [程序说明书](docs/程序说明书.md) · [世界与场景](docs/世界与场景设计.md) |
| 一次邀请如何变成行动 | [框架攻略目录](docs/summary/README.md) · [一次邀请背后的游戏循环](docs/summary/一次邀请背后的游戏循环.md) |
| 模型能看见什么、能调用哪些工具 | [人物与 Agent](docs/人物与Agent设计.md) · [22 项工具协议](docs/Agent协议与工具规范.md) · [住户操作指南](docs/游戏操作指南文案.md) |
| 改玩法或增加接入方式 | [世界与小游戏](src/core/) · [连接与调度](src/gateway/) · [渲染与界面](src/renderer/) · [本地存储](src/storage/) |
| 制作皮肤和地图 | [美术与素材规范](docs/美术与素材规范.md) · [内置资源包](art-work/v2-chibi/packs/chibi-star-cabin/) |

## 角色来源与许可

本项目是非官方同人作品。四位 AI 娘参考 **ZipZipPipe** 的 [AI 拟人立绘](https://www.bilibili.com/opus/1233069202138464289)（[Pixiv 作品集](https://www.pixiv.net/artworks/148186519)），由星GPT 改绘为约二头身的 Q 版头像、四向行走和日常动作图。仓库收录改绘素材，不含原立绘。

| 角色 | 来源及包内许可记录 |
| --- | --- |
| [小鲸](art-work/v2-chibi/packs/chibi-star-cabin/skins/ai_deepseek/skin.json) | 鲸鱼娘原型：**上善无形**；DeepSeek 形象与立绘：**ZipZipPipe**。[创作说明](https://www.bilibili.com/video/BV1tE9XBbErS/) · 改绘沿用 [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)（署名、非商业性使用、相同方式共享） |
| [墨青](art-work/v2-chibi/packs/chibi-star-cabin/skins/ai_codex/skin.json)、[星辉](art-work/v2-chibi/packs/chibi-star-cabin/skins/ai_gemini/skin.json)、[千问](art-work/v2-chibi/packs/chibi-star-cabin/skins/ai_qwen/skin.json) | 立绘：**ZipZipPipe**。依[作者声明](https://www.bilibili.com/video/BV1bARXBYEZz/)署名、非商业二创，未套用小鲸的 CC 许可。 |

家园、家具、道具与守卫战美术由项目使用图像生成工具辅助制作，随包供非商业使用。详见 [逐图署名、来源及改动说明](art-work/v2-chibi/packs/chibi-star-cabin/mod.json)。感谢 [dsh-pet](https://github.com/PC2005-cloud/dsh-pet) 提供画风参考、[ai-girls-atlas](https://github.com/HABAI182/ai-girls-atlas) 提供拟人形象资料参考。

**代码与美术分开看待。** 本仓库尚未为项目源码指定开源许可证。上述素材说明只适用于相应资源，第三方依赖沿用各自的许可。
