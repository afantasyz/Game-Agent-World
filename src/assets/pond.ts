import type { Collectible } from '../shared/model'
export const catches: Collectible[] = [
  {
    id: 'carp_common',
    name: '小青鲫',
    rarity: '普通',
    hint: '全天气',
    description: '银鳞闪闪的寻常小鲫鱼，放回池里时还调皮地甩了你一滴水。',
  },
  {
    id: 'koi_tancho',
    name: '丹顶锦鲤',
    rarity: '稀有',
    hint: '全天气',
    description: '雪白背上点着一抹朱红，是庭院池塘里最爱吐泡泡的明星。',
  },
  {
    id: 'koi_gold',
    name: '碎金锦鲤',
    rarity: '稀有',
    hint: '全天气（晴天 概率翻倍）',
    description: '在午后日光下像一截流动的金缎，照得水面亮晶晶的。',
  },
  {
    id: 'loach_rain',
    name: '雨滴泥鳅',
    rarity: '稀有',
    hint: '仅 雨天 出没',
    description: '细雨落进池塘时才会探头的小家伙，滑溜溜地很有精神。',
  },
  {
    id: 'koi_starlight',
    name: '星鳞锦鲤',
    rarity: '传说',
    hint: '仅 晴夜 出没',
    description: '晴夜里鳞片会映出细碎星光，仿佛把银河藏进了小院池底。',
  },
  {
    id: 'crab_tiny',
    name: '小河蟹',
    rarity: '趣味',
    hint: '多云 / 雨天',
    description: '横着爬出水面举起两只小钳子，严肃地巡视了一圈石岸。',
  },
  {
    id: 'bottle_note',
    name: '旧漂流瓶',
    rarity: '奇遇',
    hint: '全天气',
    description: '瓶里卷着一张微湿的纸条：「愿每个在星屿小屋醒来的午后，都有好茶与好伙伴。」',
  },
  {
    id: 'boot_moss',
    name: '青苔小木靴',
    rarity: '趣味',
    hint: '全天气',
    description: '不知谁落在池底的迷你装饰木靴，洗干净倒挺适合种多肉。',
  },
]
