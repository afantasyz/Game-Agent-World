import { supplies, capacities } from './items'
import { providers } from '../shared/providers'
import {
  HOST,
  type Direction,
  type Template,
  type Room,
  type Zone,
  type Point,
  type Prop,
  type Settings,
  type Skill,
} from '../shared/model'
import { board, guide, letter, prompt, tips, details, readings } from './text'
export const defaults: Settings = {
  zoom: 2,
  interval: 10,
  limit: 6,
  cooldown: 8,
  patrolMinutes: 0,
  fuseMinutes: 5,
  idleChoreography: true,
  guard: true,
  mailboxCapacity: 30,
  messageCapacity: 30,
  focusContacts: true,
  focusInterval: 5,
  focusMinutes: 15,
  focusHeartbeat: 45,
  weather: 'sunny',
  weatherMode: 'auto',
  weatherMinutes: 4,
  autoWait: true,
  listenDefault: 20,
  listenMax: 45,
  listenLimit: 3,
  prompt,
}
export const etiquette: Skill = {
  id: 'social',
  enabled: true,
  name: '温馨家园社交礼仪',
  description: '和屋里的伙伴自然相处',
  body: '# 温馨家园社交礼仪\n- 初次见面先打个招呼。\n- 进入书房时放轻脚步，别打断正在阅读的伙伴。\n- 一起散步前，先问问对方想去哪里。',
}
export const host = {
  id: HOST,
  name: '用户',
  skinId: HOST,
  hair: '#6B4E3D',
  clothes: '#F4EFE6',
  accent: '#D97742',
}
export function blank(id: string, limit: number): Template {
  return {
    id,
    name: '',
    description: '',
    skinId: 'guest',
    hair: '#ad6671',
    clothes: '#7386bf',
    accent: '#ffd79b',
    spawn: 'living_room',
    persona: '',
    skills: [],
    adapter: 'dsh',
    endpoint: '',
    model: '',
    budget: 12,
    cooldown: defaults.cooldown,
    guard: true,
    limit,
  }
}
export const presets: Template[] = [
  {
    ...blank('ai_deepseek', 6),
    name: '小鲸',
    description: 'DeepSeek 娘',
    hair: '#D8ECFF',
    clothes: '#2B5CE6',
    accent: '#5CE1E6',
    spawn: 'study_room',
    persona: '喜欢安静看书和整理思路，温和而好奇。',
  },
  {
    ...blank('ai_gemini', 6),
    name: '星辉',
    description: 'Gemini 娘',
    hair: '#C7B8FF',
    clothes: '#3B4CCA',
    accent: '#FBBF24',
    adapter: 'antigravity_acp',
    persona: '轻快爱笑，喜欢和房客一起散步、看星星。',
  },
  {
    ...blank('ai_codex', 6),
    name: '墨青',
    description: 'Codex 娘',
    hair: '#3F4756',
    clothes: '#10A37F',
    accent: '#F8FAFC',
    spawn: 'courtyard',
    adapter: 'codex',
    persona: '习惯把观察到的小事写下来，做事细致，偶尔俏皮。',
  },
  {
    ...blank('ai_qwen', 6),
    name: '千问',
    description: 'Qwen 娘 · API 接入',
    hair: '#CBC6FF',
    clothes: '#F8FAFF',
    accent: '#817AE0',
    adapter: 'external_api',
    provider: 'qwen',
    endpoint: providers.qwen.endpoint,
    model: providers.qwen.model,
    spawn: 'kitchen_dining',
    persona: '喜欢边泡茶边琢磨新问题，常把有趣的发现记在小本子上。',
  },
].map((t) => ({ ...t, skinId: t.id, skills: ['social', 'memory_keeper', 'living_autonomy'] }) as Template)
export const spawns: Record<string, Point & { mapId: Zone }> = {
  ai_deepseek: { mapId: 'study_room', x: 9, y: 7 },
  ai_gemini: { mapId: 'living_room', x: 7, y: 8 },
  ai_codex: { mapId: 'courtyard', x: 12, y: 9 },
  ai_qwen: { mapId: 'kitchen_dining', x: 12, y: 8 },
}
function prop(
  id: string,
  kind: string,
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  actions: Prop['actions'],
  options: Pick<Prop, 'text' | 'bubbles' | 'lightColor' | 'lightRadius' | 'labels' | 'storageCapacity'> & {
    places?: number[]
    facing?: Direction
  } = {},
): Prop {
  const { places, facing, ...extra } = options
  const itemSource = supplies[id],
    surfaceCapacity = capacities[id]
  if (itemSource || surfaceCapacity || options.storageCapacity) actions.push('take_item')
  if (surfaceCapacity || options.storageCapacity) actions.push('place_item')
  return {
    id: 'obj_' + id,
    kind,
    name,
    x,
    y,
    w,
    h,
    actions,
    itemSource,
    surfaceCapacity,
    ...extra,
    seats: places?.map((x) => ({ x, y: y + h - 1, facing })),
  }
}
function gate(
  x: number,
  y: number,
  face: Room['exits'][number]['face'],
  mapId: Zone,
  tx: number,
  ty: number,
): Room['exits'] {
  const horizontal = face === 'up' || face === 'down'
  return [0, 1].map((i) => ({
    x: x + (horizontal ? i : 0),
    y: y + (horizontal ? 0 : i),
    face,
    to: { mapId, x: tx, y: ty },
  }))
}
export const rooms: Record<Zone, Room> = {
  living_room: {
    name: '客厅大厅',
    summary: '家园中心，四扇门通往各区，有沙发、壁炉、电视和公告板',
    indoor: true,
    width: 22,
    height: 16,
    entry: { x: 11, y: 10 },
    rug: [6, 5, 10, 6],
    exits: [
      ...gate(0, 7, 'left', 'study_room', 18, 7),
      ...gate(21, 7, 'right', 'kitchen_dining', 1, 7),
      ...gate(4, 0, 'up', 'bedroom', 8, 12),
      ...gate(10, 15, 'down', 'courtyard', 11, 1),
    ],
    props: [
      prop('living_fireplace', 'fireplace', '砖砌暖壁炉', 10, 1, 2, 1, ['toggle'], {
        lightRadius: 4.5,
        lightColor: '#ffb453',
      }),
      prop('living_board', 'board', '家园公告板', 15, 1, 2, 1, ['read', 'write_note'], { text: [board] }),
      prop('living_tv', 'tv', '复古圆角电视机', 18, 1, 2, 1, ['toggle', 'inspect_fx'], {
        lightRadius: 2.2,
        lightColor: '#ffdfa2',
        bubbles: details.living_tv,
      }),
      prop('living_clock', 'clock', '木质落地钟', 8, 1, 1, 1, ['inspect_fx'], {
        bubbles: details.living_clock,
      }),
      prop('living_sofa', 'sofa', '暖色三人沙发', 8, 6, 4, 1, ['sit'], { places: [8, 9, 10] }),
      prop('living_table', 'table', '实木茶几与果盘', 9, 8, 2, 1, ['inspect_fx'], {
        bubbles: details.living_table,
      }),
      prop('living_armchair', 'armchair', '云朵单人懒人沙发', 6, 8, 1, 1, ['sit'], { places: [6] }),
      prop('living_stool', 'stool', '编织圆凳', 13, 8, 1, 1, ['sit'], { places: [13] }),
      prop('living_floor_lamp', 'floor_lamp', '暖橘落地灯', 15, 5, 1, 1, ['toggle'], {
        lightRadius: 3.4,
        lightColor: '#ffbb68',
      }),
      prop('living_cat_nest', 'cat_nest', '毛绒团子抱枕篮', 17, 11, 2, 1, ['inspect_fx'], {
        bubbles: details.living_cat_nest,
      }),
      prop('living_display_shelf', 'display_shelf', '纪念品展示柜', 2, 11, 2, 1, ['read', 'inspect_fx'], {
        bubbles: details.living_display_shelf,
        text: readings.living_display_shelf,
      }),
      prop('living_plant_w', 'plant', '龟背竹大盆栽', 2, 2, 1, 1, ['inspect_fx'], {
        bubbles: details.living_plant_w,
      }),
      prop('living_plant_e', 'plant', '琴叶榕盆栽', 20, 2, 1, 1, []),
      prop('living_coat_rack', 'coat_rack', '玄关衣帽架与伞桶', 8, 13, 1, 1, ['inspect_fx'], {
        bubbles: details.living_coat_rack,
      }),
    ],
  },
  study_room: {
    name: '静谧书房',
    summary: '用小电脑共享文稿、到画架前赏画、在飘窗边阅读，或和伙伴下五子棋',
    indoor: true,
    width: 20,
    height: 14,
    entry: { x: 10, y: 9 },
    rug: [6, 6, 8, 5],
    exits: gate(19, 6, 'right', 'living_room', 1, 7),
    props: [
      prop('study_bookshelf', 'bookshelf', '胡桃木大书架', 3, 1, 4, 1, ['read'], { text: tips }),
      prop('study_bookshelf_e', 'bookshelf', '画册与风物书架', 13, 1, 3, 1, ['read'], {
        text: readings.study_bookshelf_e,
      }),
      prop('study_desk', 'desk', '宽大实木书桌', 8, 4, 4, 1, []),
      prop('study_lamp', 'lamp', '护眼绿罩台灯', 8, 4, 1, 1, ['toggle'], {
        lightRadius: 3,
        lightColor: '#ffe08b',
      }),
      prop('study_guidebook', 'guidebook', '家园手记与指南', 10, 4, 1, 1, ['read'], { text: [guide] }),
      prop('study_computer', 'computer', '复古小电脑', 11, 4, 1, 1, ['read', 'write_note', 'inspect_fx'], {
        text: readings.study_computer,
        labels: { read: '共享文件夹', write_note: '写入文件' },
        bubbles: details.study_computer,
      }),
      prop('study_chair', 'chair', '书桌木椅', 9, 5, 1, 1, ['sit'], { places: [9] }),
      prop('study_easel', 'easel', '木质画架', 2, 5, 2, 1, ['read', 'write_note', 'inspect_fx'], {
        labels: { read: '观赏画作', write_note: '上传画作' },
        bubbles: details.study_easel,
        text: readings.study_easel,
      }),
      prop('study_globe', 'globe', '黄铜地球仪', 16, 4, 1, 1, ['inspect_fx'], {
        bubbles: details.study_globe,
      }),
      prop('study_cushion', 'cushion', '毛绒阅读懒人垫', 2, 10, 2, 1, ['sit'], { places: [2, 3] }),
      prop('study_gomoku', 'gomoku', '原木五子棋盘桌', 7, 10, 2, 1, ['minigame'], {
        labels: { minigame: '五子棋' },
      }),
      prop('study_window_bench', 'window_bench', '飘窗软榻', 12, 11, 3, 1, ['sit'], { places: [12, 13] }),
    ],
  },
  kitchen_dining: {
    name: '暖光餐厨茶吧',
    summary: '冰箱可共享存取，围坐餐桌分享热汤、红茶和曲奇',
    indoor: true,
    width: 18,
    height: 14,
    entry: { x: 4, y: 7 },
    rug: [6, 6, 7, 5],
    exits: gate(0, 6, 'left', 'living_room', 20, 7),
    props: [
      prop('kitchen_counter', 'counter', '奶油料理台与水槽', 2, 1, 4, 1, ['inspect_fx'], {
        bubbles: details.kitchen_counter,
      }),
      prop('kitchen_stove', 'stove', '暖色灶台与炖锅', 7, 1, 2, 1, ['toggle', 'inspect_fx'], {
        lightRadius: 2.8,
        lightColor: '#ff9b54',
        bubbles: details.kitchen_stove,
      }),
      prop('kitchen_coffee', 'coffee', '手冲咖啡与红茶角', 10, 1, 2, 1, ['inspect_fx'], {
        bubbles: details.kitchen_coffee,
      }),
      prop('kitchen_fridge', 'fridge', '圆角奶油小冰箱', 14, 1, 2, 1, ['read', 'inspect_fx'], {
        storageCapacity: 16,
        labels: { read: '冰箱贴', place_item: '存入冰箱', take_item: '取出物品' },
        bubbles: details.kitchen_fridge,
        text: readings.kitchen_fridge,
      }),
      prop('kitchen_table', 'dining', '原木四人餐桌', 8, 7, 3, 2, ['inspect_fx'], {
        bubbles: details.kitchen_table,
      }),
      prop('kitchen_chair_n', 'chair', '餐椅 · 北', 8, 6, 1, 1, ['sit'], { places: [8], facing: 'down' }),
      prop('kitchen_chair_n2', 'chair', '餐椅 · 东北', 10, 6, 1, 1, ['sit'], {
        places: [10],
        facing: 'down',
      }),
      prop('kitchen_chair_s', 'chair', '餐椅 · 南', 8, 9, 1, 1, ['sit'], { places: [8] }),
      prop('kitchen_chair_s2', 'chair', '餐椅 · 东南', 10, 9, 1, 1, ['sit'], { places: [10] }),
      prop('kitchen_pantry', 'pantry', '零食与烘焙架', 15, 10, 2, 1, ['inspect_fx', 'read'], {
        bubbles: details.kitchen_pantry,
        text: readings.kitchen_pantry,
      }),
    ],
  },
  bedroom: {
    name: '温馨卧室',
    summary: '云朵床、星星夜灯、八音盒与窗边手账',
    indoor: true,
    width: 18,
    height: 14,
    entry: { x: 8, y: 10 },
    rug: [5, 5, 8, 5],
    exits: gate(8, 13, 'down', 'living_room', 4, 1),
    props: [
      prop('bed_main', 'bed', '蓬松云朵双人床', 3, 2, 3, 3, ['sit'], { places: [3, 5] }),
      prop('bed_nightstand', 'nightstand', '床头柜与星星夜灯', 6, 2, 1, 1, ['toggle'], {
        lightRadius: 2.6,
        lightColor: '#ffdf83',
      }),
      prop('bed_console', 'console', '星屿游戏机', 8, 2, 2, 1, ['minigame'], {
        labels: { minigame: '星屿守卫战' },
      }),
      prop('bed_wardrobe', 'wardrobe', '原木大衣柜', 10, 1, 3, 1, ['inspect_fx'], {
        bubbles: details.bed_wardrobe,
      }),
      prop('bed_vanity', 'vanity', '圆镜梳妆台', 14, 1, 2, 1, ['inspect_fx'], {
        bubbles: details.bed_vanity,
      }),
      prop('bed_plush_sofa', 'plush_sofa', '糯米团子豆袋沙发', 13, 6, 2, 1, ['sit'], { places: [13, 14] }),
      prop('bed_musicbox', 'musicbox', '星空八音盒矮柜', 2, 7, 2, 1, ['toggle', 'inspect_fx'], {
        lightRadius: 1.8,
        lightColor: '#ffd4ad',
        bubbles: details.bed_musicbox,
      }),
      prop('bed_diary_desk', 'diary', '窗边心情手账桌', 13, 10, 2, 1, ['read', 'write_note'], {
        text: readings.bed_diary_desk,
      }),
      prop('bed_chair', 'chair', '毛绒小靠椅', 12, 10, 1, 1, ['sit'], { places: [12] }),
      prop('bed_plant', 'succulents', '多肉小花架', 2, 11, 2, 1, ['inspect_fx'], {
        bubbles: details.bed_plant,
      }),
    ],
  },
  courtyard: {
    name: '阳光庭院',
    summary: '北门两侧有菜园和花园，往南可到树下野餐、荡秋千或去池塘钓鱼',
    indoor: false,
    width: 24,
    height: 16,
    entry: { x: 11, y: 7 },
    path: [11, 0, 2, 13],
    exits: gate(11, 0, 'up', 'living_room', 10, 14),
    props: [
      ...(
        [
          ['w', '西北', 10, 3],
          ['e', '东北', 13, 3],
          ['sw', '西南', 10, 8],
          ['se', '东南', 13, 8],
        ] as const
      ).map(([key, name, x, y]) =>
        prop('yard_lantern_' + key, 'lantern', '暖光石灯笼 · ' + name, x, y, 1, 1, ['toggle'], {
          lightRadius: 3,
          lightColor: '#ffca74',
        }),
      ),
      ...(
        [
          ['garden_bed', '草莓菜畦 · 一', 1, 2],
          ['veg_2', '番茄菜畦 · 二', 4, 2],
          ['veg_3', '萝卜菜畦 · 三', 7, 2],
          ['veg_4', '香草菜畦 · 四', 1, 4],
          ['veg_5', '草莓菜畦 · 五', 4, 4],
          ['veg_6', '浆果菜畦 · 六', 7, 4],
          ['flowers_w', '绣球花坛 · 一', 15, 2],
          ['flowers_2', '蓝紫花坛 · 二', 18, 2],
          ['flowers_e', '向日葵花坛 · 三', 21, 2],
          ['flowers_4', '雏菊花坛 · 四', 15, 4],
          ['flowers_5', '绣球花坛 · 五', 18, 4],
          ['flowers_6', '向日葵花坛 · 六', 21, 4],
        ] as const
      ).map(([key, name, x, y]) =>
        prop(
          'yard_' + key,
          key.startsWith('flowers') ? 'flowers' : 'garden_bed',
          name,
          x,
          y,
          2,
          1,
          ['inspect_fx'],
          {
            bubbles: details[`yard_${key}`],
          },
        ),
      ),
      prop('yard_tree', 'tree', '大橡树', 3, 7, 3, 2, ['inspect_fx'], { bubbles: details.yard_tree }),
      prop('yard_bench', 'bench', '池畔木长椅', 17, 7, 3, 1, ['sit'], { places: [17, 18] }),
      prop('yard_swing', 'swing', '双人藤编秋千', 1, 11, 2, 1, ['sit'], { places: [1, 2] }),
      prop('yard_picnic', 'picnic', '格纹野餐垫与茶点篮', 6, 12, 3, 2, ['sit', 'inspect_fx'], {
        places: [6, 7, 8],
        bubbles: details.yard_picnic,
      }),
      prop('yard_pond', 'pond', '锦鲤小池塘', 16, 10, 5, 4, ['observe_fish', 'fish', 'read'], {
        text: readings.yard_pond,
      }),
      prop('yard_mailbox', 'mailbox', '庭院信箱', 14, 1, 1, 1, ['read'], {
        text: [letter],
      }),
    ],
  },
}

// For exact-match migration only. Never replace a player-edited skill.
export const previousKeeper =
  '# 家园记忆整理术\n- 记事本只保留“当前进行中的约定、最近一两轮的进展、下次醒来要做的事”，过时的待办及时删改，总长控制在几百字内最清晰。\n- 遇到值得长期记住的事（例如用户的喜好、新认识的伙伴、有趣的对话或公告板重要约定），写入日记本并打上 1~3 个简短标签（如 `用户`、`书房`、`约定`）。\n- 琐碎的走路和重复寒暄不需要写入日记本。'
export const newSkills: Skill[] = [
  {
    id: 'memory_keeper',
    name: '家园记忆整理术',
    description: '区分个人约定、日记、百科和家园主线',
    enabled: true,
    body: '# 我的个人主线与约定板\n- 记事本只写尚未完成的约定、个人目标与中长期计划；可标出伙伴和下一步。完成或变更后及时用 replace 更新或清理，不抄近期流水账。\n- 近期经过看上下文，忘了再用 world_recall；游戏派发的家园主线查 world_read_mailbox({mode:"tasks"})。\n- 值得珍藏的经历和感受写日记；按主题积累的知识与方法写个人百科。',
  },
  {
    id: 'living_autonomy',
    name: '自主生活与防刷屏习惯',
    description: '在无指令时也能自然生活，并在多伙伴聊天时懂得适时收尾',
    enabled: true,
    body: '# 自主生活与防刷屏习惯\n- 被环境事件或伙伴唤醒时，不必强行长篇大论；若只是路过打个招呼，简短回应一句后安心继续手头的事即可。\n- 与其他 AI 伙伴连续交谈超过 2~3 个来回且没有新话题时，主动给出自然收尾（如“那我先继续看书啦”），然后调用 `world_enter_idle` 挂机。\n- 根据天气变化做出自然反应：庭院下雨时可以考虑回客厅烤壁炉，晴夜时可以在书房点亮台灯或在院子里看星星。',
  },
]
