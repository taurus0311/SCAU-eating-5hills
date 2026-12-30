const store = require('../../utils/store');
const statsUtil = require('../../utils/stats');
const tween = require('../../utils/tween');
const layout = require('../../utils/layout');

Page({
  data: {
    range: 'month',
    year: 0,
    month: 0,
    periodLabel: '',
    canNextMonth: false,
    kpis: null,
    trend: [],
    halls: [],
    shops: [],
    dishes: [],
    days: [],
    empty: false,
    hasAny: false,
    budget: null,
    budgetDraft: '',
    showBudget: false,
    chartPlay: false,
    kpiSpendText: '¥0.00',
    kpiTimes: 0,
    kpiAvgText: '—',
    kpiDailyText: '—',
    statsBento: false,
    layoutBp: 'phone',
    noGlass: false,
    keyboardHeight: 0,
    trendActiveKey: ''
  },

  applyLayout() {
    const data = layout.pageLayoutData();
    this.setData({
      statsBento: data.statsBento,
      layoutBp: data.layoutBp,
      noGlass: data.noGlass
    });
  },

  onSheetKeyboard(e) {
    const height = (e.detail && e.detail.height) || 0;
    if (height !== this.data.keyboardHeight) this.setData({ keyboardHeight: height });
  },

  applyTrendLabels(trend, activeKey) {
    return layout.thinTrendLabels(trend || [], {
      todayKey: layout.todayKey(new Date()),
      activeKey: activeKey || ''
    });
  },

  tapTrendBar(e) {
    const key = e.currentTarget.dataset.key || '';
    const next = key === this.data.trendActiveKey ? '' : key;
    this.setData({
      trendActiveKey: next,
      trend: this.applyTrendLabels(this.data.trend, next)
    });
  },

  onShareAppMessage() {
    return { title: '华农食堂 · 饮食小账本', path: '/pages/stats/stats' };
  },

  onLoad() {
    this._hidden = false;
    this._unloaded = false;
    this._refreshGen = 0;
    this.applyLayout();
    this._layoutOff = layout.onWindowResize(() => this.applyLayout());
  },

  kpiTargets(kpis) {
    return {
      spend: (kpis && kpis.spendCents != null) ? kpis.spendCents : this.parseYuan(kpis && kpis.spendText),
      times: (kpis && kpis.times) || 0,
      avg: this.parseYuan(kpis && kpis.avgMealText),
      daily: this.parseYuan(kpis && kpis.dailyAvgText)
    };
  },

  snapKpis() {
    const kpis = this.data.kpis || this._kpiTarget;
    if (!kpis) return;
    const to = this.kpiTargets(kpis);
    this._kpiSpend = to.spend;
    this._kpiTimes = to.times;
    this._kpiAvg = to.avg;
    this._kpiDaily = to.daily;
    this.setData({
      kpiSpendText: kpis.spendText || tween.formatTweenMoney(to.spend),
      kpiTimes: to.times,
      kpiAvgText: kpis.avgMealText || '—',
      kpiDailyText: kpis.dailyAvgText || '—'
    });
  },

  stopKpis() {
    if (this._kpiCancel) {
      this._kpiCancel();
      this._kpiCancel = null;
    }
    this.snapKpis();
  },

  onHide() {
    this._hidden = true;
    this.stopKpis();
  },

  onUnload() {
    this._unloaded = true;
    if (this._kpiCancel) {
      this._kpiCancel();
      this._kpiCancel = null;
    }
    if (this._layoutOff) {
      this._layoutOff();
      this._layoutOff = null;
    }
  },

  onShow() {
    this._hidden = false;
    this.applyLayout();
    if (typeof this.getTabBar === 'function' && this.getTabBar()) {
      const bar = this.getTabBar();
      if (bar.data.selected !== 2) bar.setData({ selected: 2 });
    }
    const now = new Date();
    const keep = this.data.year && this.data.month;
    const year = keep ? this.data.year : now.getFullYear();
    const month = keep ? this.data.month : now.getMonth() + 1;
    if (year !== this.data.year || month !== this.data.month) this.setData({ year, month });
    this.stopKpis();
    this.refresh();
    if (typeof this.getTabBar === 'function' && this.getTabBar() && this.getTabBar().syncCart) {
      this.getTabBar().syncCart();
    }
  },

  refresh(force) {
    const rev = store.eatLogRevision() + '@' + layout.todayKey(new Date());
    if (!force && this._ready && this._logRev === rev &&
        this._shownRange === this.data.range &&
        this._shownYear === this.data.year &&
        this._shownMonth === this.data.month) {
      return;
    }
    this._logRev = rev;
    this._shownRange = this.data.range;
    this._shownYear = this.data.year;
    this._shownMonth = this.data.month;
    this._ready = true;
    const logs = store.loadEatLogs();
    const view = statsUtil.buildStatsView(logs, {
      range: this.data.range,
      year: this.data.year,
      month: this.data.month,
      now: new Date()
    });
    const periodSpend = (() => {
      let sum = 0;
      const range = this.data.range;
      const bounds = statsUtil.rangeBounds(range, this.data.year, this.data.month, new Date());
      logs.forEach((l) => {
        if (range === 'all' || ((!bounds.start || l.date >= bounds.start) && (!bounds.end || l.date <= bounds.end))) {
          sum += l.priceCents || 0;
        }
      });
      return sum;
    })();
    const budget = statsUtil.buildBudgetView(
      this.data.range,
      periodSpend,
      store.getPrefs().budget,
      new Date(),
      this.data.year,
      this.data.month
    );
    const reduced = false;
    const gen = (this._refreshGen = (this._refreshGen || 0) + 1);
    this.setData({
      periodLabel: view.periodLabel,
      canNextMonth: view.canNextMonth,
      kpis: view.kpis,
      trend: this.applyTrendLabels(view.trend, this.data.trendActiveKey),
      halls: view.halls,
      shops: view.shops,
      dishes: view.dishes,
      days: view.days,
      empty: view.empty,
      hasAny: view.hasAny,
      budget,
      chartPlay: false
    }, () => {
      if (this._unloaded || gen !== this._refreshGen) return;
      if (this._hidden) {
        this._kpiTarget = view.kpis;
        this.snapKpis();
        return;
      }
      this.playKpis(view.kpis, reduced);
      this.setData({ chartPlay: true });
    });
  },

  playKpis(kpis, reduced) {
    if (this._kpiCancel) {
      this._kpiCancel();
      this._kpiCancel = null;
    }
    this._kpiTarget = kpis;
    const to = this.kpiTargets(kpis);
    const fromSpend = this._kpiSpend || 0;
    const fromTimes = this._kpiTimes || 0;
    const fromAvg = this._kpiAvg || 0;
    const fromDaily = this._kpiDaily || 0;
    const opts = { reducedMotion: reduced };
    const cancel = tween.tweenNumber(0, 1, 200, (p) => {
      const spend = fromSpend + (to.spend - fromSpend) * p;
      const times = fromTimes + (to.times - fromTimes) * p;
      const avg = fromAvg + (to.avg - fromAvg) * p;
      const daily = fromDaily + (to.daily - fromDaily) * p;
      this._kpiSpend = spend;
      this._kpiTimes = times;
      this._kpiAvg = avg;
      this._kpiDaily = daily;
      this.setData({
        kpiSpendText: tween.formatTweenMoney(spend),
        kpiTimes: Math.round(times),
        kpiAvgText: kpis && kpis.avgMealText === '—' ? '—' : tween.formatTweenMoney(avg),
        kpiDailyText: kpis && kpis.dailyAvgText === '—' ? '—' : tween.formatTweenMoney(daily)
      });
    }, opts);
    this._kpiCancel = cancel;
  },

  parseYuan(text) {
    if (!text || text === '—') return 0;
    const n = parseFloat(String(text).replace(/[¥,\s]/g, ''));
    return isFinite(n) ? Math.round(n * 100) : 0;
  },

  openBudget() {
    const saved = store.getPrefs().budget;
    const cents = this.data.range === 'week' ? saved.weekCents : saved.monthCents;
    this.setData({ showBudget: true, budgetDraft: cents ? String(cents / 100) : '' });
  },

  closeBudget() {
    this.setData({ showBudget: false, keyboardHeight: 0 });
  },

  setRange(e) {
    const range = e.currentTarget.dataset.range;
    if (!range || range === this.data.range) return;
    this.setData({ range });
    this.refresh(true);
  },

  prevMonth() {
    if (this.data.range !== 'month') return;
    let { year, month } = this.data;
    month--;
    if (month < 1) { month = 12; year--; }
    this.setData({ year, month });
    this.refresh(true);
  },

  nextMonth() {
    if (this.data.range !== 'month' || !this.data.canNextMonth) return;
    let { year, month } = this.data;
    month++;
    if (month > 12) { month = 1; year++; }
    this.setData({ year, month });
    this.refresh(true);
  },

  tapStar(e) {
    const { id, star } = e.currentTarget.dataset;
    syncMark();
    store.rateEatLog(Number(id), Number(star));
    try { wx.vibrateShort({ type: 'light' }); } catch (_) { /* 设备或不支持时忽略 */ }
    this.refresh(true);
  },

  removeLog(e) {
    const id = Number(e.currentTarget.dataset.id);
    const item = e.currentTarget.dataset.name || '这条记录';
    wx.showModal({
      title: '删除记录',
      content: '删掉「' + item + '」这条饮食记录？',
      confirmText: '删除',
      confirmColor: '#B64035',
      success: (res) => {
        if (!res.confirm) return;
        store.deleteEatLog(id);
        this.refresh(true);
      }
    });
  },

  goCart() {
    wx.switchTab({ url: '/pages/cart/cart' });
  },

  onBudgetInput(e) {
    this.setData({ budgetDraft: e.detail.value });
  },

  saveBudget() {
    const yuan = parseFloat(this.data.budgetDraft);
    if (!isFinite(yuan) || yuan <= 0) {
      wx.showToast({ title: '请输入大于 0 的预算', icon: 'none' });
      return;
    }
    const prefs = store.getPrefs();
    const cents = Math.round(yuan * 100);
    if (this.data.range === 'week') prefs.budget.weekCents = cents;
    else prefs.budget.monthCents = cents;
    store.savePrefs(prefs);
    this.setData({ showBudget: false, keyboardHeight: 0 });
    this.refresh(true);
  },

  clearBudget() {
    const prefs = store.getPrefs();
    if (this.data.range === 'week') prefs.budget.weekCents = 0;
    else prefs.budget.monthCents = 0;
    store.savePrefs(prefs);
    this.setData({ budgetDraft: '', showBudget: false, keyboardHeight: 0 });
    this.refresh(true);
  },

  goHalls() {
    wx.switchTab({ url: '/pages/halls/halls' });
  }
});

function syncMark() {
  try {
    require('../../utils/sync').markLocalChange();
  } catch (e) { /* 纯本地版无碍 */ }
}
