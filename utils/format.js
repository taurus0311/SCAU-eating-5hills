/** 金额一律用整数「分」存储与计算，与 Android 端一致。 */
function yuan(cents) {
  return '¥' + (cents / 100).toFixed(2);
}

/** 把「¥12.50」「¥12 起」「时价」拆成可分层渲染的片段。 */
function priceParts(priceText) {
  const raw = String(priceText || '');
  if (!raw || raw === '时价') {
    return { market: true, yen: '', int: raw || '时价', dec: '', suffix: '', raw: raw || '时价' };
  }
  const suffixMatch = raw.match(/^(.*?)(\s*起)$/);
  const suffix = suffixMatch ? suffixMatch[2] : '';
  const core = suffixMatch ? suffixMatch[1] : raw;
  const m = core.match(/^¥\s*(\d+)(\.\d+)?(.*)$/);
  if (!m) {
    return { market: false, yen: '', int: raw, dec: '', suffix: '', raw };
  }
  return {
    market: false,
    yen: '¥',
    int: m[1],
    dec: m[2] || '',
    suffix: (m[3] || '') + suffix,
    raw
  };
}

function dishPriceText(dish, yuanFn) {
  const fmt = yuanFn || yuan;
  const sizes = dish && Array.isArray(dish.sizes) ? dish.sizes : null;
  if (sizes && sizes.length > 1) {
    let min = dish.price || 0;
    sizes.forEach((s) => { if (s.price && (!min || s.price < min)) min = s.price; });
    return fmt(min) + ' 起';
  }
  if (dish && dish.price) return fmt(dish.price);
  return '时价';
}

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function dateTime(ts) {
  const d = new Date(ts);
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
    ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

/** period: 'all' | '7d' | '30d'，与 Android 端 OrderPeriod.startAt() 语义一致。 */
function startAt(period) {
  if (period === 'all') return null;
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + (period === '7d' ? -6 : -29));
  return d.getTime();
}

module.exports = { yuan, dateTime, startAt, priceParts, dishPriceText };
