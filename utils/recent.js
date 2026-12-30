/**
 * 最近搜索：紧凑保存在本机偏好里，最多 8 条。
 */
const MAX_RECENT = 8;
const CAMPUS_PILLS = ['烧腊', '肠粉', '麻辣烫', '牛肉', '盖浇饭', '糖水'];

function normalizeRecent(list) {
  const out = [];
  const seen = {};
  (Array.isArray(list) ? list : []).forEach((item) => {
    const q = String(item || '').trim();
    if (!q || seen[q]) return;
    seen[q] = true;
    out.push(q);
  });
  return out.slice(0, MAX_RECENT);
}

function pushRecent(list, keyword) {
  const q = String(keyword || '').trim();
  const cur = normalizeRecent(list);
  if (!q) return cur;
  return [q].concat(cur.filter((x) => x !== q)).slice(0, MAX_RECENT);
}

function clearRecent() {
  return [];
}

module.exports = {
  MAX_RECENT,
  CAMPUS_PILLS,
  normalizeRecent,
  pushRecent,
  clearRecent
};
