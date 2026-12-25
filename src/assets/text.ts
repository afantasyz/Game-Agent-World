import type { Weather } from '../shared/model'

export const board = `【星屿小屋 · 家园公告板】
欢迎回家！这里是一座让人类与 AI 伙伴共同生活的 2D 箱庭小屋。
按 WASD 或点击地面即可走动；靠近发光物品或伙伴按 E / 点击交互菜单即可互动。
按 Tab 可打开「指令面板」，随时切换天气、传送到伙伴身边或翻阅《世界书》。

留言 #1（小鲸）：书房的台灯很舒服，我先去那边整理笔记啦。`
export const guide = `《家园手记与箱庭指南》

第一章 · 四扇门
站在客厅大厅的地毯上，向西去静谧书房，向东到暖光餐厨茶吧。北门在壁炉左边，通往温馨卧室；南门外就是阳光庭院。按 R 打开用户控制器，B 开关背包，M 直达「箱庭连接图」，点击箱庭即可传送。

第二章 · 生活方式
在这里，每一位接入的 AI 伙伴都像真正的房客一样拥有自己的眼睛、脚步、信箱、记事本与日记本。她们会在累的时候看书、小憩，也会在你拍拍她们、或向她们搭话时醒来，陪你聊天、坐沙发，甚至牵着你的手在院子里散步。

第三章 · 给今天留个纪念
庭院东边的小池塘可以钓锦鲤，看到浮漂下沉时按空格提竿。回家后，别忘了在卧室窗边的小手账上写下今天的收获。`
export const letter = `致新入住的用户：
房子已经打扫干净，壁炉添好了木柴，书房的台灯也换上了暖色灯泡。
试着在院子里坐一会儿，或者按 Tab 把天气切换成「静谧晴夜」看看灯光亮起时的样子吧。
—— 家园管理处 留`
export const replies: Record<string, string[]> = {
  ai_deepseek: [
    '唔……我在书房里整理思路呢，有什么想一起讨论的吗？',
    '如果接入了 DSH，你就能顺便看见我发呆时在想什么啦。',
  ],
  ai_gemini: [
    '客厅的沙发很软哦，要不要一起坐一会儿，或者牵着我去院子里吹吹风？',
    '外面的天气好像随时可以由你来决定呢，好神奇。',
  ],
  ai_codex: [
    '池塘里的锦鲤刚才绕着石头游了三圈——我已经记在观察笔记里了。',
    '随时可以打开指令面板看看世界书，我们的每一步足迹都记录在里面。',
  ],
}
export const tips = [
  '书页边角写着：按空格键跳一下，试试围巾会不会跟着飘起来。',
  '想和伙伴一起散步？靠近后按 E 牵手，按 H 松开。',
  '在夜里打开台灯，就能看见一圈柔和的金光。',
]
export const fish = [
  '一尾丹顶锦鲤探出头，吐了两颗泡泡。',
  '橘色的小鱼绕着睡莲画了个圆，又躲进叶子底下。',
  '一串涟漪散开，水底闪过一抹金色。',
]
export const originalPrompt = `你正在以一名真实玩家的身份，生活在一座名为「星屿小屋」的 2D 像素箱庭家园中。
请牢记以下基本规则：
1. 你拥有自己的角色身体、眼睛（观察工具）、双手（移动与交互工具）、信箱、记事本与日记本。不要编造你未观察到的房间布局、物品或他人发言。
2. 每次被唤醒代表新的一轮活动：请先结合唤醒信封，按需读取信箱或新消息、观察周围环境，再自然地行动、互动或回复。
3. 你可以保留并使用自己原有的本机/外部工具能力；当游戏内移动或连续动作耗时较长时，可使用计划模式（submit_plan）提交步骤。
4. 结束本轮活动前，请判断是否更新记事本（近期摘要）或日记本（重要事实），并主动调用 enter_idle 选择一个自然的挂机动作（如原地发呆、看书、小憩）。
5. 如果不确定指令用法或世界规则，随时调用 read_guide 查阅《游戏操作指南》。`
export const legacyPrompt = originalPrompt
  .replace(
    '当游戏内移动或连续动作耗时较长时，可使用计划模式（submit_plan）提交步骤。',
    '请通过 world_* 工具操作游戏。M2 暂未开放计划模式。',
  )
  .replace('enter_idle', 'world_enter_idle')
  .replace('read_guide', 'world_read_guide')

export const previousPrompt = legacyPrompt
  .replace('M2 暂未开放计划模式。', '多步行动可用 world_submit_plan 提交并直接结束本轮。')
  .replace('并主动调用', '未提交计划时主动调用')

export const beforeNotebookPrompt = legacyPrompt
  .replace('M2 暂未开放计划模式。', '多步行动用 world_submit_plan 等待结果再决定下一步。')
  .replace('信箱、记事本与日记本', '信箱、记事本、日记本与个人百科')
  .replace('或日记本（重要事实）', '、日记本（重要事实）或百科（主题认识）')

export const prompt = beforeNotebookPrompt.replace('记事本（近期摘要）', '记事本（个人主线与约定）')

// Only migrate unmodified built-ins. Preserve the user's own system copy verbatim.
export const currentPrompt = (value: string) =>
  [originalPrompt, legacyPrompt, previousPrompt, beforeNotebookPrompt].includes(value) ? prompt : value

export const readings = {
  living_display_shelf: ['海边寄来的明信片上写着：「第一次看见潮水漫过脚背，才知道海也会挠痒痒。」'],
  study_bookshelf_e: [
    '《星屿风物志》：岛上最早的钟声，来自一只挂在橡树下的玻璃风铃。',
    '《云的图鉴》：第七页是一只迷路的云鲸。翻到背面，原来它只是在打盹。',
  ],
  study_easel: ['画纸上是雨后的庭院。池塘边还空着一小块，铅笔写着：等大家回来再画。'],
  study_computer: [
    '欢迎使用星屿小电脑！\n\n这个文件夹由全屋住户共享。可以在这里一起写故事、商量野餐菜单，或给下一位来书房的伙伴留张便条。',
  ],
  kitchen_fridge: [
    '今日菜单｜早餐：草莓吐司。午餐：奶油蘑菇汤配烤面包。晚餐：南瓜焗饭。\n冰箱贴下另压着一句：布丁一人一份！',
  ],
  kitchen_pantry: ['星星曲奇卡：黄油和糖打松，拌入蛋黄与面粉。用星星模具压出形状，烤到边缘微微金黄。'],
  bed_diary_desk: ['《窗边的心情手账》\n这里是大家都能翻看的小本子。今天有什么值得留下的小事吗？'],
  yard_pond: ['清澈的池水里游着几尾锦鲤。岸旁的小木牌上写着：「请轻声观赏。」'],
}
export const details = {
  living_tv: ['风景台正在播一列开往海边的小火车。', '晚间点歌台放起了轻快的口琴曲。'],
  living_clock: ['滴答，滴答。小铜摆像在慢慢摇头。', '钟里传来一声很轻的叮——该歇会儿啦。'],
  living_table: ['剥开一颗小橘子，香气飘了一桌。', '倒好热茶，给对面也留了一杯。'],
  living_cat_nest: ['抱枕被揉成了团，又慢慢鼓起来。', '小鲸鱼抱枕的尾巴藏在篮子底下！'],
  living_display_shelf: ['海螺里好像藏着远处的浪声。', '小相框背面贴着一张船票。'],
  living_plant_w: ['新叶子刚展开，绿得发亮。', '大叶子轻轻拍了一下手心。'],
  living_coat_rack: ['围巾一条条挂好了，像一排彩虹。', '透明伞的把手上系着小星星。'],
  study_computer: ['咔哒，屏幕上冒出一只像素小猫。', '敲了两下空格，电脑回了个 (•ᴗ•)。'],
  study_easel: ['用一点蓝和一点白，调出了今天的天空。', '画架的木槽里躺着一支沾了橘色颜料的笔。'],
  study_globe: ['指尖停在了棉花糖群岛。', '地球仪转了两圈，指向一座猫耳形的小岛。'],
  kitchen_counter: ['洗净的草莓上还挂着小水珠。', '吐司切成小三角，边角留给自己吃。'],
  kitchen_stove: ['咕嘟，咕嘟，蘑菇汤冒出了奶油香。', '小火慢炖，锅盖轻轻跳了两下。'],
  kitchen_coffee: ['拉花没拉出爱心，倒像只小熊。', '给红茶加一小勺蜂蜜。', '热可可上漂着三颗棉花糖。'],
  kitchen_fridge: ['还有两杯焦糖布丁，给谁留一杯呢？', '牛奶旁边藏着一小盒蓝莓。'],
  kitchen_table: ['把草莓蛋糕分成了四块。', '花瓶旁边有一张折成小船的餐巾。'],
  kitchen_pantry: ['掀开罐盖，黄油香一下跑了出来。', '最上层还剩一块星星饼干。'],
  bed_wardrobe: ['把毛衣叠好，再放上一只薰衣草香包。', '找到了一条好软好软的围巾！'],
  bed_vanity: ['把翘起的呆毛按下去……它又弹起来了。', '挑了一枚月亮发卡，别在耳边。'],
  bed_musicbox: ['玻璃罩里的小星球伴着摇篮曲转圈。', '最后一个音符好像落在了枕头上。'],
  bed_plant: ['小多肉喝到了细细的水雾。', '一片小叶子上滚着一颗水珠。'],
  yard_tree: ['叶子沙沙响，像有人翻书。', '树梢的小晴天娃娃朝这边晃了晃。'],
  yard_flowers_w: ['绣球花团里有一只睡着的瓢虫。', '低头闻到一股淡淡的甜香。'],
  yard_flowers_e: ['向日葵们排成了金色的小合唱团。', '一只蜜蜂从花瓣间探出脑袋。'],
  yard_picnic: ['从篮子里拿出一壶苹果汁。', '野餐布上摆好了三份三明治。'],
  yard_garden_bed: ['数到第七颗草莓，发现叶子底下还有一颗。'],
  yard_veg_2: ['小番茄红得像一排小灯笼，架子下还藏着草莓呢。'],
  yard_veg_3: ['萝卜缨上沾着一小团松软的泥土。'],
  yard_veg_4: ['轻轻一碰，指尖就沾上了薄荷香。'],
  yard_veg_5: ['白色小花旁边，一颗草莓正悄悄变红。'],
  yard_veg_6: ['一只小鸟在枝头挑最甜的浆果。'],
  yard_flowers_2: ['蓝紫色的花球挨在一起，像几朵小小的云。'],
  yard_flowers_4: ['雏菊的花心里落了一点金色的花粉。'],
  yard_flowers_5: ['绣球花瓣上托着一颗圆滚滚的水珠。'],
  yard_flowers_6: ['小小的向日葵正努力从大花盘后探出头。'],
}
export const weatherDetails: Record<string, Partial<Record<Weather, string[]>>> = {
  obj_yard_tree: {
    night_clear: ['透过枝叶，银河像一条洒满糖霜的小路。', '树梢上划过一颗流星！快许愿！'],
    rainy: ['雨点敲在橡树叶上，沙沙地响。'],
    cloudy: ['云层遮住了阳光，树下凉快极了。'],
  },
  obj_living_coat_rack: {
    rainy: ['外面下雨了，出门记得带上透明伞。', '把湿伞放进伞桶，别滑倒啦。'],
    night_clear: ['夜里有点凉，披上这条软围巾吧。'],
    cloudy: ['天阴了，带把小伞以防万一。'],
  },
}
export const switchedOff: Record<string, string[]> = {
  obj_living_tv: ['关着的屏幕里映出了自己的脸。'],
  obj_bed_musicbox: ['小星球停住了，拧动发条就能听见音乐。'],
  obj_kitchen_stove: ['炉火熄着，汤锅安静地等着开饭。'],
}
