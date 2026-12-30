/**
 * 菜品默认占位图：把 205 个细分分类归并成 15 个视觉大类，
 * 每类一张扁平插画（images/food/*.jpg）。
 * 仅用于没有实拍图（imageId 为空）的菜品；规则按顺序命中，先具体后宽泛。
 */

const BASE = '/images/food/';

/* 精确命中表：歧义分类优先按这里走 */
const EXACT = {
  '面': 'noodle-mix',
  '干捞': 'noodle-mix',
  '拌馄饨': 'dumpling',
  '干蒸': 'dumpling',
  '干蒸菜': 'stirfry',
  '烤鱼': 'bbq',
  '酸菜鱼片': 'stirfry',
  '水煮肉片': 'stirfry',
  '钵钵鸡': 'malatang',
  '猪肚鸡': 'congee',
  '称重轻食': 'salad',
  '谷物饭': 'salad',
  '鸡蛋仔': 'dessert',
  '粗粮汁': 'dessert',
  '欢乐摇摇': 'snack',
  '杂粮': 'baozi',
  '极简美味': 'rice',
  '新品': 'rice',
  '招牌': 'rice',
  '原味': 'rice',
  '酸汤': 'rice',
  '泰式酸辣': 'rice',
  '单点': 'snack'
};

/* 关键词规则：按数组顺序命中即返回（先具体后宽泛） */
const RULES = [
  ['topping', ['加料', '加菜区']],
  ['salad', ['沙拉', '轻食', '三明治', '谷物饭']],
  ['changfen', ['肠粉', '拉肠', '陈村粉', '蒸米粉']],
  ['noodle-mix', ['拌面', '拌粉', '油泼', '刀削', '手擀', '意面', '意粉', '小面', '腌面', '扒面', '炒拌面', '面类']],
  ['noodle-soup', ['米线', '米粉', '汤粉', '渔粉', '汤面', '粉面', '面食', '鸭血', '酸辣粉', '螺蛳粉', '筒骨', '盖碗面', '烩面', '冬阴功', '冬荫功']],
  ['stirfry', ['小炒', '热菜', '干锅', '焖锅', '啫啫', '热煲', '水煮', '金汤', '藤椒', '肥汁', '红酸汤', '鲍汁', '番茄系列', '湘菜', '自选']],
  ['congee', ['粥', '汤', '猪肚鸡']],
  ['malatang', ['麻辣烫', '香锅', '称重', '钵钵鸡']],
  ['bbq', ['烧烤', '烤串', '烤肠', '烤鱼']],
  ['dessert', ['糖水', '甜品', '奶茶', '果茶', '饮品', '双皮奶']],
  ['snack', ['小吃', '小食', '煎饼', '手抓饼', '烤冷面', '肉夹馍', '饭团', '饼类', '必点', '拼盒', '韩式小吃']],
  ['burger', ['汉堡', '炸鸡']],
  ['baozi', ['包点', '小笼包', '煎饺']],
  ['dumpling', ['水饺', '云吞', '馄饨', '抄手']],
  ['rice', ['饭', '煲仔', '砂锅', '石锅', '焗', '卤', '烧腊', '烧肉', '咖喱', '泰式', '东南亚', '铁板', '双拼', '套餐', '主食', '猪脚', '打抛', '滑蛋', '爆蛋']]
];

const FALLBACK = 'stirfry';

/** 分类名（可空）→ 默认图路径 */
function get(category) {
  const cat = (category || '').trim();
  if (EXACT[cat]) return BASE + EXACT[cat] + '.jpg';
  for (const [group, kws] of RULES) {
    for (const kw of kws) {
      if (cat.indexOf(kw) >= 0) return BASE + group + '.jpg';
    }
  }
  return BASE + FALLBACK + '.jpg';
}

module.exports = { get };
