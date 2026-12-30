/**
 * 店铺卡片默认图：按店名/描述关键词映射到 15 大类插画。
 * 实拍图优先，本模块只做 fallback。
 * BASE 与 food-image.js 一致：images/food/*.jpg
 */
const BASE = '/images/food/';

/* 店名关键词 -> 大类（按优先级顺序匹配） */
const NAME_RULES = [
  ['拌面', 'noodle-mix'],
  ['炒面', 'noodle-mix'],
  ['炒粉', 'noodle-mix'],
  ['面包', 'baozi'],
  ['面点', 'baozi'],
  ['肠粉', 'changfen'],
  ['粥', 'congee'],
  ['汤粉', 'noodle-soup'],
  ['米粉', 'noodle-soup'],
  ['米线', 'noodle-soup'],
  ['汤面', 'noodle-soup'],
  ['酸辣粉', 'noodle-soup'],
  ['螺蛳粉', 'noodle-soup'],
  ['小面', 'noodle-soup'],
  ['面', 'noodle-soup'],
  ['云吞', 'dumpling'],
  ['馄饨', 'dumpling'],
  ['水饺', 'dumpling'],
  ['饺子', 'dumpling'],
  ['小笼包', 'baozi'],
  ['包子', 'baozi'],
  ['蒸笼', 'baozi'],
  ['烧烤', 'bbq'],
  ['烤串', 'bbq'],
  ['烤鱼', 'bbq'],
  ['烤肉', 'bbq'],
  ['烧肉', 'bbq'],
  ['鸡公煲', 'stirfry'],
  ['烧腊', 'bbq'],
  ['卤味', 'bbq'],
  ['卤水', 'bbq'],
  ['麻辣烫', 'malatang'],
  ['麻辣香锅', 'malatang'],
  ['香锅', 'malatang'],
  ['冒菜', 'malatang'],
  ['水煮', 'stirfry'],
  ['小炒', 'stirfry'],
  ['炒菜', 'stirfry'],
  ['川菜', 'stirfry'],
  ['湘菜', 'stirfry'],
  ['粤菜', 'stirfry'],
  ['汉堡', 'burger'],
  ['薯条', 'burger'],
  ['炸鸡', 'snack'],
  ['小吃', 'snack'],
  ['煎饼', 'snack'],
  ['糖水', 'dessert'],
  ['甜品', 'dessert'],
  ['奶茶', 'dessert'],
  ['沙拉', 'salad'],
  ['轻食', 'salad'],
  ['炒饭', 'rice'],
  ['煲仔饭', 'rice'],
  ['盖浇', 'rice'],
  ['快餐', 'rice'],
  ['自选', 'rice'],
  ['焗饭', 'rice'],
  ['粉', 'noodle-soup'],
  ['饭', 'rice']
];

/* 描述关键词补充（店名没命中时） */
const DESC_RULES = [
  ['汤粉', 'noodle-soup'],
  ['米粉', 'noodle-soup'],
  ['米线', 'noodle-soup'],
  ['肠粉', 'changfen'],
  ['粥', 'congee'],
  ['饺子', 'dumpling'],
  ['云吞', 'dumpling'],
  ['包', 'baozi'],
  ['烧腊', 'bbq'],
  ['卤', 'bbq'],
  ['烤', 'bbq'],
  ['麻辣烫', 'malatang'],
  ['香锅', 'malatang'],
  ['小炒', 'stirfry'],
  ['现炒', 'stirfry'],
  ['炒', 'stirfry'],
  ['汉堡', 'burger'],
  ['炸鸡', 'snack'],
  ['糖水', 'dessert'],
  ['甜品', 'dessert'],
  ['奶茶', 'dessert'],
  ['沙拉', 'salad'],
  ['轻食', 'salad'],
  ['拌面', 'noodle-mix'],
  ['炒粉', 'noodle-mix'],
  ['炒面', 'noodle-mix'],
  ['炒饭', 'rice'],
  ['焗饭', 'rice'],
  ['煲', 'rice'],
  ['盖浇', 'rice'],
  ['饭', 'rice']
];

function match(text, rules) {
  if (!text) return '';
  for (let i = 0; i < rules.length; i++) {
    if (text.indexOf(rules[i][0]) >= 0) return rules[i][1];
  }
  return '';
}

/** 返回店铺默认插画路径；无法识别时回落到盖浇饭图。 */
function get(name, description) {
  const cat = match(name, NAME_RULES) || match(description, DESC_RULES) || 'rice';
  return BASE + cat + '.jpg';
}

module.exports = { get };
