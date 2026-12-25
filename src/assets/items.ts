import type { ItemDefinition, ItemSource } from '../shared/items'
import { catches } from './pond'

function item(
  id: string,
  name: string,
  category: string,
  maxStack: number,
  description: string,
  ...useBubbles: string[]
): ItemDefinition {
  return {
    id: 'item_' + id,
    name,
    category,
    maxStack,
    stackable: true,
    consumable: category === 'drink' || category === 'food',
    placeable: true,
    giftable: true,
    description,
    useBubbles,
  }
}

// Keep the original pond collection IDs in old saves and reports.
const fishing: Record<string, [string, string, number, string]> = {
  carp_common: ['crucian', 'fish', 9, '小青鲫打了个转，银色的鳞片一闪一闪。'],
  koi_tancho: ['tancho', 'fish', 5, '这颗圆圆的红点，像是锦鲤戴了一顶小帽子。'],
  koi_gold: ['gold', 'fish', 5, '碎金锦鲤轻轻摆尾，像有一小片阳光在游泳。'],
  loach_rain: ['loach', 'fish', 5, '雨滴泥鳅藏起了脑袋，胡须却露在外面。'],
  koi_starlight: ['star', 'fish', 3, '一颗、两颗……它把整片星空都藏在身上了。'],
  crab_tiny: ['crab', 'fish', 5, '小河蟹举起了钳子，好像在跟我打招呼。'],
  bottle_note: ['bottle', 'gift', 3, '纸条上写着：「愿每个在星屿小屋醒来的午后，都有好茶与好伙伴。」'],
  boot_moss: ['boot', 'misc', 3, '把木靴转了一圈，靴口还长着柔软的青苔。'],
}
export const fishItemId = (catchId: string) => 'item_fish_' + fishing[catchId][0]
export const builtinItems: ItemDefinition[] = [
  item(
    'latte',
    '手冲拿铁',
    'drink',
    5,
    '绵密奶泡裹着咖啡香，适合在书房慢慢喝。',
    '抿了一口拿铁，嘴角沾了点奶泡。',
    '暖乎乎的，思路一下子清晰了！',
  ),
  item(
    'cocoa',
    '暖心热可可',
    'drink',
    5,
    '浓郁的热可可，杯里浮着两颗白棉花糖。',
    '棉花糖慢慢融化了，好甜呀！',
  ),
  item(
    'soup',
    '奶油蘑菇汤',
    'food',
    3,
    '灶台上慢慢炖好的浓汤，飘着细碎的欧芹叶。',
    '吹一吹，喝了一勺热腾腾的蘑菇汤。',
  ),
  item('cookie', '黄油曲奇', 'food', 9, '刚刚烤好的小星星曲奇，边缘酥脆。', '咔嚓！满口都是黄油香。'),
  item(
    'orange',
    '甜小橘子',
    'food',
    9,
    '从客厅果盘里拿的小橘子，带着一片绿叶。',
    '一瓣一瓣吃掉了小橘子，指尖还留着清香。',
  ),
  item('strawberry', '新鲜草莓', 'food', 9, '庭院小菜园里熟透的草莓。', '草莓酸酸甜甜的，好像尝到了阳光。'),
  item(
    'hydrangea',
    '绣球花束',
    'flower',
    3,
    '小花园的粉蓝色绣球花，用丝带轻轻扎好。',
    '闻了闻绣球花，像一场凉爽的小雨。',
  ),
  item(
    'sunflower',
    '灿烂向日葵',
    'flower',
    3,
    '小花园里向着太阳生长的金色花朵。',
    '举起向日葵，像举着一个小太阳。',
  ),
  item('succulent', '迷你多肉盆', 'flower', 3, '小陶盆里长着胖乎乎的莲座叶片。', '又长出一片小叶子了！'),
  item(
    'postcard',
    '星屿明信片',
    'gift',
    5,
    '一张绘着星屿夜空、贴好邮票的明信片。',
    '翻过明信片，背面还有一颗手绘的小星星。',
  ),
  item(
    'sketch',
    '水彩小画卡',
    'gift',
    3,
    '画架旁晾干的小画卡，画着橡树和小屋。',
    '阳光下，纸上的小屋好像也亮起了灯。',
  ),
  item('bookmark', '星光书签', 'gift', 5, '带着金色星星流苏的深蓝书签。', '轻轻拨了拨书签上的小星星。'),
  ...catches.map((c) => {
    const [id, category, max, bubble] = fishing[c.id]
    return item('fish_' + id, c.name, category, max, c.description, bubble)
  }),
]
function source(
  id: string,
  initial: number,
  max: number,
  restockMinutes?: number,
  requireOn = false,
): ItemSource {
  return { itemId: 'item_' + id, initial, max, restockMinutes, requireOn }
}
// Nine replenishment groups. Each harvestable plot has its own timer and stock.
export const supplyGroups: Record<string, ItemSource[]>[] = [
  { kitchen_coffee: [source('latte', 2, 3, 2), source('cocoa', 2, 3, 2)] },
  { kitchen_stove: [source('soup', 1, 2, 3, true)] },
  { kitchen_pantry: [source('cookie', 2, 3, 3)] },
  { living_table: [source('orange', 2, 3, 3)] },
  {
    yard_garden_bed: [source('strawberry', 2, 3, 4)],
    yard_veg_2: [source('strawberry', 2, 3, 4)],
    yard_veg_5: [source('strawberry', 2, 3, 4)],
  },
  {
    yard_flowers_w: [source('hydrangea', 1, 2, 5)],
    yard_flowers_2: [source('hydrangea', 1, 2, 5)],
    yard_flowers_e: [source('sunflower', 1, 2, 5)],
    yard_flowers_6: [source('sunflower', 1, 2, 5)],
  },
  { bed_plant: [source('succulent', 1, 1, 5)] },
  { study_easel: [source('sketch', 1, 1, 5)] },
  { study_bookshelf: [source('bookmark', 1, 2, 4)] },
]
export const supplies: Record<string, ItemSource[]> = Object.assign(
  {
    yard_mailbox: [source('postcard', 1, 2)],
    living_display_shelf: [source('postcard', 1, 2)],
  },
  ...supplyGroups,
)
export const capacities: Record<string, number> = {
  living_table: 2,
  living_display_shelf: 3,
  study_desk: 2,
  kitchen_table: 4,
  bed_diary_desk: 2,
  yard_picnic: 3,
}
