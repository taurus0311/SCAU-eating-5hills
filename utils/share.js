/**
 * 约饭分享卡：标题与深链。纯本地拼装，不访问网络。
 */
const { CUSTOM_ID_BASE } = require('./store');

const HALLS_PATH = '/pages/halls/halls';
const FLOOR_CN = ['', '一', '二', '三'];

function floorText(floor) {
  const n = Number(floor) || 0;
  if (!n) return '';
  return (FLOOR_CN[n] || String(n)) + '楼';
}

function yuanShort(cents) {
  if (!cents) return '';
  const n = cents / 100;
  return '¥' + (Math.round(n * 100) % 100 === 0 ? String(Math.round(n)) : n.toFixed(2).replace(/0$/, '').replace(/\.$/, ''));
}

function isLocalOnlyShop(shopId, shop) {
  if (shop && shop.custom) return true;
  return (Number(shopId) || 0) >= CUSTOM_ID_BASE;
}

function localShopShareTitle() {
  return '华农食堂 · 六大食堂菜单随手查';
}

function shopSharePath(shopId, dishId, shop) {
  /* 本机自加店铺只存在自己手机上，对方打不开这个 shopId */
  if (isLocalOnlyShop(shopId, shop)) return HALLS_PATH;
  let path = '/pages/shop/shop?id=' + (Number(shopId) || 0);
  /* 自加菜只存在自己手机上，对方打不开，只带到店铺 */
  if (dishId && Number(dishId) < CUSTOM_ID_BASE) path += '&dishId=' + Number(dishId);
  return path;
}

function mealShareTitle(info) {
  const src = info || {};
  const where = [src.hallName, floorText(src.floor), src.shopName].filter(Boolean).join(' · ');
  const dish = src.dishName || '菜单';
  const price = src.priceText || yuanShort(src.priceCents);
  return '约饭吗？去吃【' + (where || '华农食堂') + '】' + dish + (price ? ' ' + price : '');
}

function cartShareTitle(count, first) {
  if (first && first.dishName) {
    return mealShareTitle(first) + (count > 1 ? ' 等' + count + '道' : '');
  }
  return '约饭吗？我在华农食堂列了 ' + (count || 0) + ' 道想吃的';
}

module.exports = {
  floorText, yuanShort, shopSharePath, mealShareTitle, cartShareTitle,
  isLocalOnlyShop, localShopShareTitle, HALLS_PATH
};
