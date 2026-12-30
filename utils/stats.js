/**
 * 饮食统计聚合：单次扫描吃过记录，产出概览、趋势、分布和排行。
 * 不依赖微信 API，便于脚本校验；不改写本地存储结构。
 */
const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const HALL_COLORS = {
  '荷园': '#31845D',
  '芷园': '#C98A2D',
  '莘园': '#3D7EA6',
  '西园': '#C45C4A',
  '稻香园': '#6B8F71',
  '绿榕园': '#5B7C99'
};
const FALLBACK_COLORS = ['#31845D', '#C98A2D', '#3D7EA6', '#C45C4A', '#6B8F71', '#5B7C99', '#8A6A4F'];

function pad(n) {
  return n < 10 ? '0' + n : '' + n;
}

function ymd(d) {
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

function parseYmd(str) {
  const p = String(str || '').split('-');
  const y = Number(p[0]);
  const m = Number(p[1]);
  const d = Number(p[2]);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function addDays(d, n) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

function mondayOf(d) {
  const day = d.getDay();
  const diff = day === 0 ? 6 : day - 1;
  return addDays(startOfDay(d), -diff);
}

function daysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function yuanGlance(cents) {
  return '¥' + ((cents || 0) / 100).toFixed(2);
}

function pct(part, total) {
  if (!total) return 0;
  return Math.round((part * 1000) / total) / 10;
}

function hallColor(name, index) {
  return HALL_COLORS[name] || FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

function rangeBounds(range, year, month, now) {
  const today = startOfDay(now || new Date());
  if (range === 'week') {
    const start = mondayOf(today);
    const end = addDays(start, 6);
    const prevStart = addDays(start, -7);
    const prevEnd = addDays(start, -1);
    return {
      start: ymd(start),
      end: ymd(end),
      prevStart: ymd(prevStart),
      prevEnd: ymd(prevEnd),
      label: (start.getMonth() + 1) + '月' + start.getDate() + '日 – ' + (end.getMonth() + 1) + '月' + end.getDate() + '日',
      elapsedDays: Math.min(7, Math.round((today - start) / 86400000) + 1)
    };
  }
  if (range === 'all') {
    return {
      start: '',
      end: '',
      prevStart: '',
      prevEnd: '',
      label: '全部记录',
      elapsedDays: 0
    };
  }
  const y = year || today.getFullYear();
  const m = month || (today.getMonth() + 1);
  const start = new Date(y, m - 1, 1);
  const end = new Date(y, m - 1, daysInMonth(y, m));
  const prevMonthDate = new Date(y, m - 2, 1);
  const prevY = prevMonthDate.getFullYear();
  const prevM = prevMonthDate.getMonth() + 1;
  const isCurrent = y === today.getFullYear() && m === today.getMonth() + 1;
  return {
    start: ymd(start),
    end: ymd(end),
    prevStart: ymd(new Date(prevY, prevM - 1, 1)),
    prevEnd: ymd(new Date(prevY, prevM - 1, daysInMonth(prevY, prevM))),
    label: y + ' 年 ' + m + ' 月',
    elapsedDays: isCurrent ? today.getDate() : daysInMonth(y, m)
  };
}

function inRange(date, start, end) {
  if (!date) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}

function bump(map, key, spend) {
  if (!map[key]) map[key] = { name: key, count: 0, spendCents: 0 };
  map[key].count += 1;
  map[key].spendCents += spend;
}

function rankRows(map, totalSpend, limit) {
  return Object.keys(map)
    .map((k) => map[k])
    .sort((a, b) => (b.count - a.count) || (b.spendCents - a.spendCents) || (a.name < b.name ? -1 : 1))
    .slice(0, limit)
    .map((row, i) => ({
      rank: i + 1,
      name: row.name,
      count: row.count,
      spendCents: row.spendCents,
      spendText: yuanGlance(row.spendCents),
      pct: pct(row.spendCents, totalSpend),
      top: i < 3
    }));
}

function distRows(map, totalSpend, totalCount) {
  return Object.keys(map)
    .map((k) => map[k])
    .sort((a, b) => (b.spendCents - a.spendCents) || (b.count - a.count) || (a.name < b.name ? -1 : 1))
    .map((row, i) => ({
      name: row.name,
      count: row.count,
      spendCents: row.spendCents,
      spendText: yuanGlance(row.spendCents),
      pct: pct(row.spendCents, totalSpend),
      countPct: pct(row.count, totalCount),
      color: hallColor(row.name, i)
    }));
}

function buildTrend(range, bounds, byDate, byMonth, year, month) {
  const bars = [];
  if (range === 'week') {
    const start = parseYmd(bounds.start);
    for (let i = 0; i < 7; i++) {
      const d = addDays(start, i);
      const key = ymd(d);
      const cell = byDate[key] || { count: 0, spendCents: 0 };
      bars.push({
        key,
        label: '周' + WEEK[d.getDay()],
        count: cell.count,
        spendCents: cell.spendCents
      });
    }
  } else if (range === 'all') {
    Object.keys(byMonth).sort().slice(-8).forEach((key) => {
      const cell = byMonth[key];
      const p = key.split('-');
      bars.push({
        key,
        label: Number(p[1]) + '月',
        count: cell.count,
        spendCents: cell.spendCents
      });
    });
  } else {
    const dim = daysInMonth(year, month);
    for (let day = 1; day <= dim; day++) {
      const key = year + '-' + pad(month) + '-' + pad(day);
      const cell = byDate[key] || { count: 0, spendCents: 0 };
      bars.push({
        key,
        label: String(day),
        count: cell.count,
        spendCents: cell.spendCents
      });
    }
  }
  let peak = 0;
  bars.forEach((b) => { if (b.spendCents > peak) peak = b.spendCents; });
  return bars.map((b) => ({
    key: b.key,
    label: b.label,
    count: b.count,
    spendCents: b.spendCents,
    valueText: b.spendCents ? yuanGlance(b.spendCents) : '',
    pct: !peak || !b.spendCents ? 0 : Math.max(8, Math.round((b.spendCents * 100) / peak)),
    peak: peak > 0 && b.spendCents === peak
  }));
}

function compareHint(range, spend, prevSpend, times, prevTimes) {
  if (range === 'all') return '';
  const period = range === 'week' ? '上周' : '上月';
  if (!prevTimes && !prevSpend) return period + '暂无记录';
  const delta = spend - prevSpend;
  if (delta === 0 && times === prevTimes) return '与' + period + '持平';
  const money = yuanGlance(Math.abs(delta));
  const meal = Math.abs(times - prevTimes);
  const spendPart = delta === 0 ? '花费持平' : ((delta > 0 ? '多花 ' : '少花 ') + money);
  const mealPart = times === prevTimes ? '' : (' · ' + (times > prevTimes ? '多 ' : '少 ') + meal + ' 次');
  return '比' + period + spendPart + mealPart;
}

function buildDayGroups(logs) {
  const byDate = {};
  const order = [];
  logs.forEach((l) => {
    const date = l.date || '';
    if (!byDate[date]) {
      byDate[date] = [];
      order.push(date);
    }
    byDate[date].push(l);
  });
  order.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0));
  return order.map((date) => {
    const items = byDate[date].slice().sort((a, b) => (b.ts || 0) - (a.ts || 0));
    const parsed = parseYmd(date);
    const spend = items.reduce((s, l) => s + (l.priceCents || 0), 0);
    return {
      date,
      dateText: parsed ? ((parsed.getMonth() + 1) + '月' + parsed.getDate() + '日') : date,
      weekText: parsed ? ('星期' + WEEK[parsed.getDay()]) : '',
      costText: yuanGlance(spend),
      items: items.map((l) => ({
        id: l.id,
        name: l.name || '未知菜品',
        noteText: l.note ? ' · ' + l.note : '',
        place: [l.hallName, l.shopName].filter(Boolean).join(' · '),
        priceText: yuanGlance(l.priceCents || 0),
        rating: l.rating || 0,
        stars: [1, 2, 3, 4, 5].map((n) => ({ n, on: n <= (l.rating || 0) }))
      }))
    };
  });
}

/**
 * @param {Array} logs 吃过记录
 * @param {{range:'week'|'month'|'all', year?:number, month?:number, now?:Date}} opts
 */
function buildStatsView(logs, opts) {
  const options = opts || {};
  const range = options.range === 'week' || options.range === 'all' ? options.range : 'month';
  const now = options.now || new Date();
  const year = options.year || now.getFullYear();
  const month = options.month || (now.getMonth() + 1);
  const bounds = rangeBounds(range, year, month, now);
  const list = Array.isArray(logs) ? logs : [];

  let times = 0;
  let spendCents = 0;
  let ratedSum = 0;
  let ratedCount = 0;
  let prevTimes = 0;
  let prevSpend = 0;
  let firstDate = '';
  const byDate = {};
  const byMonth = {};
  const halls = {};
  const shops = {};
  const dishes = {};
  const periodLogs = [];

  for (let i = 0; i < list.length; i++) {
    const l = list[i] || {};
    const date = l.date || '';
    const spend = l.priceCents || 0;
    if (date && (!firstDate || date < firstDate)) firstDate = date;

    if (range !== 'all' && inRange(date, bounds.prevStart, bounds.prevEnd)) {
      prevTimes += 1;
      prevSpend += spend;
    }
    if (range !== 'all' && !inRange(date, bounds.start, bounds.end)) continue;

    times += 1;
    spendCents += spend;
    if (l.rating > 0) {
      ratedSum += l.rating;
      ratedCount += 1;
    }
    periodLogs.push(l);
    if (!byDate[date]) byDate[date] = { count: 0, spendCents: 0 };
    byDate[date].count += 1;
    byDate[date].spendCents += spend;
    const monthKey = date.slice(0, 7);
    if (monthKey) {
      if (!byMonth[monthKey]) byMonth[monthKey] = { count: 0, spendCents: 0 };
      byMonth[monthKey].count += 1;
      byMonth[monthKey].spendCents += spend;
    }
    bump(halls, l.hallName || '未记录食堂', spend);
    bump(shops, l.shopName || '未记录店铺', spend);
    bump(dishes, l.name || '未知菜品', spend);
  }

  let elapsed = bounds.elapsedDays;
  if (range === 'all') {
    if (firstDate) {
      const first = parseYmd(firstDate);
      elapsed = first ? Math.max(1, Math.round((startOfDay(now) - first) / 86400000) + 1) : 1;
    } else {
      elapsed = 1;
    }
  }

  const hallDist = distRows(halls, spendCents, times);
  const shopRank = rankRows(shops, spendCents, 5);
  const dishRank = rankRows(dishes, spendCents, 5);
  const topHallByCount = hallDist.slice().sort((a, b) => (b.count - a.count) || (b.spendCents - a.spendCents));
  const avgMeal = times ? Math.round(spendCents / times) : 0;
  const dailyAvg = elapsed ? Math.round(spendCents / elapsed) : 0;

  return {
    range,
    year,
    month,
    periodLabel: bounds.label,
    canNextMonth: range === 'month' && (year < now.getFullYear() || (year === now.getFullYear() && month < now.getMonth() + 1)),
    empty: times === 0,
    hasAny: list.length > 0,
    kpis: {
      times,
      spendCents: spendCents,
      spendText: yuanGlance(spendCents),
      avgMealText: times ? yuanGlance(avgMeal) : '—',
      dailyAvgText: times ? yuanGlance(dailyAvg) : '—',
      ratingText: ratedCount ? (ratedSum / ratedCount).toFixed(1) + ' 分' : '未评分',
      topHall: topHallByCount.length ? topHallByCount[0].name : '—',
      topShop: shopRank.length ? shopRank[0].name : '—',
      hint: compareHint(range, spendCents, prevSpend, times, prevTimes)
    },
    trend: buildTrend(range, bounds, byDate, byMonth, year, month),
    halls: hallDist,
    shops: shopRank,
    dishes: dishRank,
    days: buildDayGroups(periodLogs)
  };
}

function daysInMonthLocal(year, month) {
  return new Date(year, month, 0).getDate();
}

function buildBudgetView(range, spendCents, budget, now, year, month) {
  const today = now || new Date();
  const b = budget || {};
  const cap = range === 'week' ? (b.weekCents || 0) : (range === 'month' ? (b.monthCents || 0) : 0);
  if (!cap || range === 'all') {
    return { enabled: false, capCents: 0 };
  }
  const spent = spendCents || 0;
  const remain = cap - spent;
  let remainDays = 1;
  if (range === 'week') {
    const day = today.getDay();
    remainDays = day === 0 ? 1 : (8 - day);
  } else {
    const y = year || today.getFullYear();
    const m = month || (today.getMonth() + 1);
    const dim = daysInMonthLocal(y, m);
    const isCurrent = y === today.getFullYear() && m === today.getMonth() + 1;
    remainDays = isCurrent ? Math.max(1, dim - today.getDate() + 1) : 1;
  }
  const daily = remainDays ? Math.round(Math.max(0, remain) / remainDays) : Math.max(0, remain);
  const pct = Math.min(100, Math.round((spent * 100) / cap));
  let state = 'ok';
  if (spent > cap) state = 'over';
  else if (spent >= cap * 0.85) state = 'warn';
  return {
    enabled: true,
    capCents: cap,
    spentCents: spent,
    remainCents: remain,
    remainDays,
    pct,
    state,
    capText: yuanGlance(cap),
    spentText: yuanGlance(spent),
    remainText: yuanGlance(remain),
    dailyText: yuanGlance(daily)
  };
}

module.exports = {
  buildStatsView,
  rangeBounds,
  yuanGlance,
  buildBudgetView,
  HALL_COLORS
};
