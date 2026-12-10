// ============================================================
// 记账系统 - 核心逻辑
// 数据存储：SQLite 优先（Capacitor 环境），localStorage 回退
// ============================================================

// ---------- 初始化默认数据 ----------
const DEFAULT_CATEGORIES = [
  { id: 1, name: '餐饮', type: 'expense', exclude: false },
  { id: 2, name: '交通', type: 'expense', exclude: false },
  { id: 3, name: '购物', type: 'expense', exclude: false },
  { id: 4, name: '娱乐', type: 'expense', exclude: false },
  { id: 5, name: '居家', type: 'expense', exclude: false },
  { id: 6, name: '医疗', type: 'expense', exclude: false },
  { id: 7, name: '转账', type: 'expense', exclude: true },
  { id: 8, name: '工资', type: 'income', exclude: true },
  { id: 9, name: '理财', type: 'income', exclude: true },
];

// ---------- 内存缓存 + 双写持久化 ----------
const _cache = {
  categories: null,
  dailyLimit: null,
  records: null,
  nextId: null,
};

const Store = {
  async init() {
    // 先尝试 SQLite
    if (window.SQLiteStore && typeof window.SQLiteStore.init === 'function') {
      await window.SQLiteStore.init();
    }

    // 优先从 SQLite 加载
    if (window.SQLiteStore && window.SQLiteStore.mode === 'electron') {
      try {
        const cfg = await window.SQLiteStore.getAllConfig();
        _cache.categories = cfg && cfg.categories ? JSON.parse(cfg.categories) : DEFAULT_CATEGORIES;
        _cache.dailyLimit = cfg && cfg.dailyLimit ? parseFloat(cfg.dailyLimit) : 200;
        _cache.nextId = cfg && cfg.nextId ? parseInt(cfg.nextId) : 1;

        _cache.records = await window.SQLiteStore.getAllRecords() || [];
        console.log('[Store] 使用 SQLite 存储');
        return;
      } catch (e) {
        console.warn('[Store] SQLite 加载失败:', e);
      }
    }

    // 回退 localStorage
    _cache.categories = JSON.parse(localStorage.getItem('acct_categories') || 'null') || DEFAULT_CATEGORIES;
    _cache.dailyLimit = parseFloat(localStorage.getItem('acct_dailyLimit') || '200');
    _cache.records = JSON.parse(localStorage.getItem('acct_records') || '[]');
    _cache.nextId = parseInt(localStorage.getItem('acct_nextId') || '1');
    console.log('[Store] 使用 localStorage 存储');
  },

  async _persistAll() {
    const mode = window.SQLiteStore ? window.SQLiteStore.mode : 'localStorage';
    if (mode === 'electron' || mode === 'capacitor') {
      // Electron / Capacitor 已有真实数据库，不再双写 localStorage
      try {
        await window.SQLiteStore.clearRecords();
        if (_cache.records.length > 0) {
          await window.SQLiteStore.bulkInsertRecords(_cache.records);
        }
        await window.SQLiteStore.setConfig('categories', JSON.stringify(_cache.categories));
        await window.SQLiteStore.setConfig('dailyLimit', _cache.dailyLimit.toString());
        await window.SQLiteStore.setConfig('nextId', _cache.nextId.toString());
      } catch (e) {
        console.warn('[Store] SQLite 持久化失败:', e);
      }
    } else {
      // 纯浏览器回退：localStorage 是唯一存储，必须写
      localStorage.setItem('acct_categories', JSON.stringify(_cache.categories));
      localStorage.setItem('acct_dailyLimit', _cache.dailyLimit.toString());
      localStorage.setItem('acct_records', JSON.stringify(_cache.records));
      localStorage.setItem('acct_nextId', _cache.nextId.toString());
    }
  },

  get categories() { return _cache.categories || DEFAULT_CATEGORIES; },
  set categories(v) {
    _cache.categories = v;
    this._persistAll(); // 异步，不等待
  },
  get dailyLimit() { return _cache.dailyLimit != null ? _cache.dailyLimit : 200; },
  set dailyLimit(v) {
    _cache.dailyLimit = v;
    this._persistAll();
  },
  get records() { return _cache.records || []; },
  set records(v) {
    _cache.records = v;
    this._persistAll();
  },
  get nextId() {
    const n = _cache.nextId || 1;
    _cache.nextId = n + 1;
    this._persistAll();
    return n;
  },
};

// ---------- 工具函数 ----------
function showToast(msg, ms = 1500) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), ms);
}

function fmtDate(d) {
  const dt = new Date(d);
  return dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
}

function todayStr() { return fmtDate(new Date()); }

function amountOfDay(dateStr) {
  const records = Store.records.filter(r => r.date === dateStr && r.type === 'expense');
  let total = 0;
  const excludeIds = Store.categories.filter(c => c.exclude).map(c => c.id);
  records.forEach(r => {
    if (!excludeIds.includes(r.catId)) total += r.amount;
  });
  return total;
}

function dayColorClass(dateStr) {
  const total = amountOfDay(dateStr);
  if (total <= 0) return '';
  const limit = Store.dailyLimit;
  if (total <= limit) return 'green';
  const over = (total - limit) / limit;
  if (over <= 0.30) return 'yellow';
  return 'red';
}

function uid() { return Store.nextId; }

// 生成稳定 UUID（用于跨端导入去重）
function genUuid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// ---------- 日历状态 ----------
let viewDate = new Date();
let selectedDate = todayStr();
let recordType = 'expense';
let selectedCatId = null;
let editingRecordId = null;
let statsYear = new Date().getFullYear();

// ---------- 渲染：桌面日历 ----------
function renderDesktopCalendar() {
  const grid = document.getElementById('calGrid');
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);

  // 周一为起始（0=周日 → 转为 1=周一，0=周日）
  let startDow = firstDay.getDay();
  startDow = startDow === 0 ? 6 : startDow - 1; // 周一=0, 周日=6

  const cells = [];
  // 上月补位
  for (let i = startDow - 1; i >= 0; i--) {
    const d = new Date(year, month, -i);
    cells.push({ date: fmtDate(d), day: d.getDate(), outside: true });
  }
  // 本月
  for (let d = 1; d <= lastDay.getDate(); d++) {
    cells.push({ date: fmtDate(new Date(year, month, d)), day: d, outside: false });
  }
  // 下月补位
  while (cells.length % 7 !== 0) {
    const last = cells[cells.length - 1];
    const nd = new Date(last.date);
    nd.setDate(nd.getDate() + 1);
    cells.push({ date: fmtDate(nd), day: nd.getDate(), outside: true });
  }

  const today = todayStr();
  grid.innerHTML = cells.map(c => {
    const color = dayColorClass(c.date);
    const amt = amountOfDay(c.date);
    const isToday = c.date === today;
    return `<div class="calendar-day ${c.outside ? 'outside' : ''} ${color} ${isToday ? 'today' : ''}" 
      onclick="selectDesktopDay('${c.date}')">
      <div class="day-num">${c.day}</div>
      ${amt > 0 ? `<div class="day-amount">¥${amt.toFixed(2)}</div>` : ''}
    </div>`;
  }).join('');

  document.getElementById('calTitle').textContent = `${year}年 ${month + 1}月`;
}

function selectDesktopDay(dateStr) {
  selectedDate = dateStr;
  renderDesktopCalendar();
  renderDayDetail();
}

function renderDayDetail() {
  const panel = document.getElementById('dayDetail');
  const records = Store.records.filter(r => r.date === selectedDate).sort((a, b) => a.type === b.type ? b.id - a.id : (a.type === 'expense' ? -1 : 1));
  const today = new Date();
  // 用本地时间构造，避免 new Date('2026-11-16') 在东八区变成 08:00 被误判为未来
  const dParts = selectedDate.split('-').map(Number);
  const d = new Date(dParts[0], dParts[1] - 1, dParts[2]);
  const isFuture = d > new Date(today.getFullYear(), today.getMonth(), today.getDate());

  if (records.length === 0) {
    panel.style.display = 'block';
    panel.innerHTML = `
      <h3>${selectedDate} · ${amountOfDay(selectedDate) > 0 ? '今日 ¥' + amountOfDay(selectedDate).toFixed(2) : '无记录'}</h3>
      <p style="color:var(--text-secondary);font-size:13px">暂无账目记录</p>
      ${!isFuture ? `<button class="btn btn-primary" style="margin-top:10px" onclick="openAddModal('${selectedDate}')">+ 添加记录</button>` : ''}
    `;
    return;
  }

  let expenseTotal = 0, incomeTotal = 0;
  const excludeIds = Store.categories.filter(c => c.exclude).map(c => c.id);
  records.forEach(r => {
    if (r.type === 'expense') expenseTotal += r.amount;
    else incomeTotal += r.amount;
  });

  panel.style.display = 'block';
  panel.innerHTML = `
    <h3>${selectedDate} 
      <span style="font-size:13px;color:var(--text-secondary);font-weight:400;margin-left:10px">
        支出 ¥${expenseTotal.toFixed(2)} · 收入 ¥${incomeTotal.toFixed(2)}
      </span>
      <button class="btn btn-primary btn-sm" style="float:right" onclick="openAddModal('${selectedDate}')">+ 添加</button>
    </h3>
    ${records.map(r => {
      const cat = Store.categories.find(c => c.id === r.catId);
      const catName = cat ? cat.name : '(已删除)';
      const isExcluded = excludeIds.includes(r.catId);
      return `<div class="record-item">
        <div class="rec-left">
          <span class="rec-cat">${catName}${isExcluded ? ' (排除)' : ''}</span>
          ${r.note ? `<span style="font-size:12px;color:var(--text-secondary)">${r.note}</span>` : ''}
        </div>
        <div style="display:flex;gap:10px;align-items:center">
          <span class="rec-amount" style="color:${r.type === 'expense' ? 'var(--red-text)' : 'var(--green-text)'}">
            ${r.type === 'expense' ? '-' : '+'}¥${r.amount.toFixed(2)}
          </span>
          <button class="btn-sm" style="padding:4px 10px;font-size:12px;border-radius:6px;background:var(--primary);color:#fff;border:none;cursor:pointer" onclick="openAddModal('${r.date}', ${r.id})">编辑</button>
          <button class="del" onclick="deleteRecord(${r.id})">删除</button>
        </div>
      </div>`;
    }).join('')}
  `;
}

// ---------- 渲染：移动端日历 ----------
function renderMobileCalendar() {
  const grid = document.getElementById('mobileCalGrid');
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();
  const firstDay = new Date(year, month, 1);
  const lastDay = new Date(year, month + 1, 0);

  let startDow = firstDay.getDay();
  startDow = startDow === 0 ? 6 : startDow - 1;

  const cells = [];
  for (let i = startDow - 1; i >= 0; i--) {
    const d = new Date(year, month, -i);
    cells.push({ date: fmtDate(d), day: d.getDate(), outside: true });
  }
  for (let d = 1; d <= lastDay.getDate(); d++) {
    cells.push({ date: fmtDate(new Date(year, month, d)), day: d, outside: false });
  }
  while (cells.length % 7 !== 0) {
    const last = cells[cells.length - 1];
    const nd = new Date(last.date);
    nd.setDate(nd.getDate() + 1);
    cells.push({ date: fmtDate(nd), day: nd.getDate(), outside: true });
  }

  const today = todayStr();
  grid.innerHTML = cells.map(c => {
    const color = dayColorClass(c.date);
    const isToday = c.date === today;
    const isSel = c.date === selectedDate;
    return `<div class="mobile-day ${c.outside ? 'outside' : ''} ${color} ${isToday ? 'today' : ''}"
      ${isSel ? 'style="outline:2px solid var(--primary);outline-offset:-2px"' : ''}
      onclick="selectMobileDay('${c.date}')">
      ${c.day}
      ${amountOfDay(c.date) > 0 ? `<span class="dot-bottom"></span>` : ''}
    </div>`;
  }).join('');

  document.getElementById('mobileCalTitle').textContent = `${year}年 ${month + 1}月`;
  // 「回到今天」按钮显隐：当前 viewDate 不是本月才显示
  const td = new Date();
  const btn = document.getElementById('mobileTodayBtn');
  if (btn) btn.classList.toggle('show', !(year === td.getFullYear() && month === td.getMonth()));
  renderMobileSummary();
}

function goToday() {
  viewDate = new Date();
  selectedDate = todayStr();
  renderDesktopCalendar();
  renderMobileCalendar();
  renderCalPicker();
}

function selectMobileDay(dateStr) {
  selectedDate = dateStr;
  renderMobileCalendar();
}

function renderMobileSummary() {
  const box = document.getElementById('mobileSummary');
  const records = Store.records.filter(r => r.date === selectedDate).sort((a, b) => b.id - a.id);
  const total = amountOfDay(selectedDate);
  const weekdayNames = ['日', '一', '二', '三', '四', '五', '六'];
  const dt = new Date(selectedDate);
  const weekday = weekdayNames[dt.getDay()];

  let limitInfo = '';
  const limit = Store.dailyLimit;
  let colorText = '';
  if (total <= limit) {
    colorText = 'var(--green-text)';
    limitInfo = `在限额内（日限额 ¥${limit.toFixed(2)}）`;
  } else {
    const over = ((total - limit) / limit * 100).toFixed(0);
    colorText = total - limit <= limit * 0.3 ? 'var(--yellow-text)' : 'var(--red-text)';
    limitInfo = `超出 ¥${(total - limit).toFixed(2)} (${over}%)`;
  }

  box.innerHTML = `
    <div class="date-row">
      <span class="date">${selectedDate} 周${weekday}</span>
      <span class="amount" style="color:${total > 0 ? colorText : 'var(--text)'}">¥${total.toFixed(2)}</span>
    </div>
    <div class="limit-row" style="color:${colorText}">${limitInfo}</div>
    <div class="records">
      ${records.length === 0 ? '<div style="text-align:center;color:var(--text-secondary);font-size:13px;padding:20px 0">今日无记录 · 点击 + 添加</div>' :
        records.map(r => {
          const cat = Store.categories.find(c => c.id === r.catId);
          return `<div class="rec-item" onclick="openAddModal('${r.date}', ${r.id})" style="cursor:pointer">
            <span>${cat ? cat.name : '(已删除)'} ${r.note ? '· ' + r.note : ''}</span>
            <span style="color:${r.type === 'expense' ? 'var(--red-text)' : 'var(--green-text)'};font-weight:600">
              ${r.type === 'expense' ? '-' : '+'}¥${r.amount.toFixed(2)}
            </span>
          </div>`;
        }).join('')
      }
    </div>
  `;
}

// ---------- 月份切换 ----------
function changeMonth(delta) {
  viewDate.setDate(1); // 先归到 1 号，避免 31 号跨月时跳月
  viewDate.setMonth(viewDate.getMonth() + delta);
  renderDesktopCalendar();
  renderMobileCalendar();
  renderCalPicker();
}

// ---------- 年/月选择面板（点击日历标题展开） ----------
function toggleCalPicker(scope) {
  const el = document.getElementById(scope === 'mobile' ? 'calPickerMobile' : 'calPickerDesktop');
  const opening = el.style.display === 'none';
  el.style.display = opening ? '' : 'none';
  if (opening) renderCalPicker();
}

function renderCalPicker() {
  const year = viewDate.getFullYear();
  const month = viewDate.getMonth();

  // 年份区间：选中年份前后各 10 年（共 21 个），从左到右递增，更早/更晚的年份用左右箭头切换
  const years = [];
  for (let y = year - 10; y <= year + 10; y++) years.push(y);

  const html = `
    <div class="picker-head">
      <span class="picker-label">选择年月</span>
      <button class="picker-collapse" onclick="closeCalPickers()">收起 ▲</button>
    </div>
    <div class="picker-yearbar">
      <button class="year-arrow" onclick="stepCalYear(-1)">◀</button>
      <div class="year-strip">${years
        .map(y => `<span class="year-chip ${y === year ? 'on' : ''}" onclick="pickCalYear(${y})">${y}年</span>`).join('')}</div>
      <button class="year-arrow" onclick="stepCalYear(1)">▶</button>
    </div>
    <div class="picker-months">${Array.from({ length: 12 }, (_, i) =>
      `<span class="month-chip ${i === month ? 'on' : ''}" onclick="pickCalMonth(${i})">${i + 1}月</span>`).join('')}</div>`;

  // 只刷新正在显示的面板，并把选中年份滚动到正中间
  ['calPickerDesktop', 'calPickerMobile'].forEach(id => {
    const el = document.getElementById(id);
    if (!el || el.style.display === 'none') return;
    el.innerHTML = html;
    const strip = el.querySelector('.year-strip');
    const active = strip && strip.querySelector('.year-chip.on');
    if (!strip || !active) return;
    const stripRect = strip.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    strip.scrollLeft += (activeRect.left - stripRect.left) - (stripRect.width - activeRect.width) / 2;
  });
}

// 面板内左右箭头切换年份
function stepCalYear(delta) {
  viewDate.setFullYear(viewDate.getFullYear() + delta);
  renderDesktopCalendar();
  renderMobileCalendar();
  renderCalPicker();
}

function pickCalYear(y) {
  viewDate.setFullYear(y);
  renderDesktopCalendar();
  renderMobileCalendar();
  renderCalPicker();
}

function pickCalMonth(m) {
  viewDate.setMonth(m); // 面板保持展开，由「收起」按钮或标题按钮关闭
  renderDesktopCalendar();
  renderMobileCalendar();
  renderCalPicker();
}

function closeCalPickers() {
  ['calPickerDesktop', 'calPickerMobile'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.style.display = 'none';
  });
}

// ---------- 页面切换 ----------
document.addEventListener('DOMContentLoaded', async () => {
  // 先初始化存储层（SQLite 或 localStorage）
  await Store.init();

  // Desktop nav
  document.querySelectorAll('.desktop-sidebar .nav-item').forEach(el => {
    el.addEventListener('click', () => {
      const page = el.dataset.page;
      document.querySelectorAll('.desktop-sidebar .nav-item, .desktop-sidebar .nav-sub').forEach(x => x.classList.remove('active'));
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      el.classList.add('active');
      // 找到对应 page
      const target = document.getElementById('page-' + page);
      if (target) target.classList.add('active');
      refreshAdminPages();
      renderStats();
    });
  });
  document.querySelectorAll('.desktop-sidebar .nav-sub').forEach(el => {
    el.addEventListener('click', () => {
      const page = el.dataset.page;
      document.querySelectorAll('.desktop-sidebar .nav-item, .desktop-sidebar .nav-sub').forEach(x => x.classList.remove('active'));
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      el.classList.add('active');
      const target = document.getElementById('page-' + page);
      if (target) target.classList.add('active');
      refreshAdminPages();
    });
  });

  // Mobile tab bar
  document.querySelectorAll('.mobile-tabbar .tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const tabName = tab.dataset.tab;
      document.querySelectorAll('.mobile-tabbar .tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('#mobileApp .page').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      const target = document.getElementById('mobile-' + tabName);
      if (target) target.classList.add('active');
      renderMobileStats();
      refreshMobileSettings();
    });
  });

  // Stats tabs
  document.querySelectorAll('.stats-tabs').forEach(group => {
    group.querySelectorAll('button').forEach(btn => {
      btn.addEventListener('click', () => {
        group.querySelectorAll('button').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        if (group.closest('#page-stats')) renderStats();
        else renderMobileStats();
      });
    });
  });

  // 初始化 selectedDate 默认今天
  selectedDate = todayStr();
  document.getElementById('recDate').value = selectedDate;

  // 显示版本号（桌面端 / 移动端共用 src/version.js 中的 APP_VERSION）
  const verText = 'v' + window.APP_VERSION;
  const desktopVer = document.getElementById('appVersion');
  if (desktopVer) desktopVer.textContent = verText;
  const mobileVer = document.getElementById('mobileAppVersion');
  if (mobileVer) mobileVer.textContent = verText;

  // Electron 环境：显示数据存储路径（供用户排查/清理用）
  if (window.electronAPI && window.electronAPI.isElectron) {
    try {
      const [dbPath, dataPath] = await Promise.all([
        window.electronAPI.dbPath(),
        window.electronAPI.appDataPath(),
      ]);
      const pathBox = document.getElementById('dataPathInfo');
      if (pathBox) {
        pathBox.innerHTML =
          '<div class="data-path-row"><span class="dp-label">数据库：</span><span class="dp-path">' + dbPath + '</span></div>' +
          '<div class="data-path-row"><span class="dp-label">浏览器存储：</span><span class="dp-path">' +
            dataPath.replace(/\\/g, '/') + '/Local Storage</span></div>' +
          '<div class="data-path-row" style="margin-top:6px;color:var(--text-secondary);font-size:11px">* Local Storage 是历史遗留备份，v1.0.6 起不再双写新数据，可以忽略</div>';
      }
    } catch (e) {
      console.warn('[Store] 获取数据路径失败:', e);
    }
  }

  renderDesktopCalendar();
  renderMobileCalendar();
  refreshAdminPages();
});

// ---------- 统计 ----------
function getRangeDates(range, year) {
  const now = new Date();
  const y = year || now.getFullYear();
  const month = now.getMonth();
  const day = now.getDate();

  if (range === 'week') {
    // 以所选年份的同月同日为基准，计算当周周一至周日
    const base = new Date(y, month, day);
    const dow = base.getDay();
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(y, month, day + mondayOffset);
    const sunday = new Date(monday);
    sunday.setDate(sunday.getDate() + 6);
    return [monday, sunday];
  }
  if (range === 'month') {
    const first = new Date(y, month, 1);
    const last = new Date(y, month + 1, 0);
    return [first, last];
  }
  if (range === 'year') {
    return [new Date(y, 0, 1), new Date(y, 11, 31)];
  }
  return [new Date(y, month, 1), new Date(y, month + 1, 0)];
}

function calcStats(range, year) {
  const [start, end] = getRangeDates(range, year);
  const records = Store.records.filter(r => {
    const d = new Date(r.date);
    return d >= new Date(start.getFullYear(), start.getMonth(), start.getDate()) &&
           d <= new Date(end.getFullYear(), end.getMonth(), end.getDate());
  });

  let expense = 0, income = 0;
  const excludeIds = Store.categories.filter(c => c.exclude).map(c => c.id);
  const catStats = {};
  Store.categories.filter(c => c.type === 'expense' && !c.exclude).forEach(c => {
    catStats[c.id] = { name: c.name, total: 0, count: 0 };
  });

  records.forEach(r => {
    if (r.type === 'expense') {
      expense += r.amount;
      if (!excludeIds.includes(r.catId) && catStats[r.catId]) {
        catStats[r.catId].total += r.amount;
        catStats[r.catId].count++;
      }
    } else {
      income += r.amount;
    }
  });

  const activeCatStats = Object.values(catStats).filter(c => c.total > 0).sort((a, b) => b.total - a.total);

  return {
    range,
    start: fmtDate(start),
    end: fmtDate(end),
    expense,
    income,
    balance: income - expense,
    catStats: activeCatStats,
    days: Math.round((end - start) / 86400000) + 1,
    dailyAvg: Math.round((end - start) / 86400000) + 1 > 0 ? expense / (Math.round((end - start) / 86400000) + 1) : 0,
  };
}

function renderStats() {
  const activeBtn = document.querySelector('#page-stats .stats-tabs button.active');
  const range = activeBtn ? activeBtn.dataset.range : 'month';
  const s = calcStats(range, statsYear);
  const rangeWord = s.range === 'week' ? '本周' : s.range === 'month' ? '本月' : `${statsYear}年`;

  document.getElementById('statsCards').innerHTML = `
    <div class="stat-card"><div class="label">${rangeWord}支出</div><div class="value" style="color:var(--red-text)">¥${s.expense.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">${rangeWord}收入</div><div class="value" style="color:var(--green-text)">¥${s.income.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">结余</div><div class="value" style="color:${s.balance >= 0 ? 'var(--green-text)' : 'var(--red-text)'}">¥${s.balance.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">日均支出（非排除）</div><div class="value">¥${s.dailyAvg.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">记录天数</div><div class="value">${s.days} 天</div></div>
  `;

  document.getElementById('catStats').innerHTML = renderCatStatsTable(s.catStats);
  renderStatsYearSelects();
  const hint = document.getElementById('statsRangeHint');
  if (hint) hint.textContent = `统计区间：${s.start} ~ ${s.end}`;
}

function renderCatStatsTable(catStats) {
  if (!catStats || catStats.length === 0) {
    return '<p style="color:var(--text-secondary);font-size:13px">暂无数据</p>';
  }
  const max = catStats[0].total;
  return `<table class="cat-table">
    <thead><tr><th>分类</th><th>笔数</th><th>金额</th><th>占比</th></tr></thead>
    <tbody>
    ${catStats.map(c => `
      <tr>
        <td>${c.name}</td>
        <td>${c.count}</td>
        <td style="color:var(--red-text);font-weight:600">¥${c.total.toFixed(2)}</td>
        <td>
          <div style="background:#f1f5f9;border-radius:4px;height:8px;width:100%">
            <div style="background:var(--primary);border-radius:4px;height:8px;width:${(c.total / max * 100).toFixed(0)}%"></div>
          </div>
        </td>
      </tr>`).join('')}
    </tbody>
  </table>`;
}

function renderMobileStats() {
  const activeBtn = document.querySelector('#mobile-stats .stats-tabs button.active');
  const range = activeBtn ? activeBtn.dataset.range : 'month';
  const s = calcStats(range, statsYear);
  const rangeWord = s.range === 'week' ? '本周' : s.range === 'month' ? '本月' : `${statsYear}年`;

  document.getElementById('mobileStatsCards').innerHTML = `
    <div class="stat-card"><div class="label">${rangeWord}支出</div><div class="value" style="color:var(--red-text);font-size:20px">¥${s.expense.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">收入</div><div class="value" style="color:var(--green-text);font-size:20px">¥${s.income.toFixed(2)}</div></div>
    <div class="stat-card"><div class="label">结余</div><div class="value" style="color:${s.balance >= 0 ? 'var(--green-text)' : 'var(--red-text)'};font-size:20px">¥${s.balance.toFixed(2)}</div></div>
  `;
  document.getElementById('mobileCatStats').innerHTML = renderCatStatsTable(s.catStats);
  renderStatsYearSelects();
  const hint = document.getElementById('mobileStatsRangeHint');
  if (hint) hint.textContent = `${s.start} ~ ${s.end}`;
}

// 统计年份下拉框：可选年份来自已有账目 + 当前年份
function getStatsYears() {
  const set = new Set();
  Store.records.forEach(r => {
    const y = parseInt(String(r.date).slice(0, 4), 10);
    if (y) set.add(y);
  });
  set.add(new Date().getFullYear());
  set.add(statsYear);
  return Array.from(set).sort((a, b) => b - a);
}

function renderStatsYearSelects() {
  const options = getStatsYears()
    .map(y => `<option value="${y}" ${y === statsYear ? 'selected' : ''}>${y} 年</option>`)
    .join('');
  ['statsYear', 'mobileStatsYear'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = options;
  });
  const mBtn = document.getElementById('mobileStatsYearBtn');
  if (mBtn) mBtn.innerHTML = `${statsYear}年 <span class="chev">▼</span>`;
}

function onStatsYearChange(value) {
  statsYear = parseInt(value, 10) || new Date().getFullYear();
  renderStats();
  renderMobileStats();
}

// ---------- 分类管理 ----------
function renderCatTable() {
  const tbody = document.getElementById('catTable');
  if (!tbody) return;
  const cats = Store.categories;
  tbody.innerHTML = cats.map(c => `
    <tr>
      <td><input type="text" value="${c.name}" onchange="updateCategoryName(${c.id}, this.value)"></td>
      <td>
        <select onchange="updateCategoryType(${c.id}, this.value)">
          <option value="expense" ${c.type === 'expense' ? 'selected' : ''}>支出</option>
          <option value="income" ${c.type === 'income' ? 'selected' : ''}>收入</option>
        </select>
      </td>
      <td>
        <input type="checkbox" ${c.exclude ? 'checked' : ''} title="勾选后不计入日消费总额" onchange="updateCategoryExclude(${c.id}, this.checked)">
      </td>
      <td><span style="font-size:20px">${c.type === 'expense' ? '💸' : '💰'}</span></td>
      <td style="white-space:nowrap">
        <button class="btn btn-secondary btn-sm" onclick="editCategory(${c.id})">✏️ 编辑</button>
        <button class="btn-danger" onclick="deleteCategory(${c.id})">删除</button>
      </td>
    </tr>`).join('');
}

function renderMobileCatTable() {
  const box = document.getElementById('mobileCatTable');
  if (!box) return;
  const cats = Store.categories;
  box.innerHTML = cats.map(c => {
    const pillBg = c.type === 'expense' ? '#fef2f2' : '#f0fdf4';
    const pillColor = c.type === 'expense' ? '#dc2626' : '#16a34a';
    const pillText = c.type === 'expense' ? '支出' : '收入';
    return `
    <div style="padding:4px 10px;margin-bottom:2px;border-radius:6px;background:#fff;border-bottom:1px solid #f1f5f9">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <input type="text" value="${c.name}" title="点击可直接修改名称" style="border:1px solid #e2e8f0;background:#f8fafc;border-radius:6px;padding:2px 6px;font-size:14px;font-weight:500;color:#1e293b;min-width:0;flex:1;line-height:1.3" onchange="updateCategoryName(${c.id}, this.value)">
        <span style="display:inline-block;font-size:10px;padding:1px 6px;border-radius:999px;font-weight:500;white-space:nowrap;background:${pillBg};color:${pillColor};margin-left:8px">${pillText}</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;padding-top:2px;margin-top:2px;border-top:1px dashed #f1f5f9">
        <label style="font-size:11px;color:#64748b;display:flex;align-items:center;gap:4px;cursor:pointer">
          <input type="checkbox" ${c.exclude ? 'checked' : ''} style="accent-color:#3b82f6;width:13px;height:13px;margin:0" onchange="updateCategoryExclude(${c.id}, this.checked)">
          不计入总额
        </label>
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:11px;color:#2563eb;padding:1px 7px;border-radius:5px;background:#eff6ff;cursor:pointer" onclick="editCategory(${c.id})">✏️ 编辑</span>
          <span style="font-size:11px;color:#dc2626;padding:1px 7px;border-radius:5px;background:#fef2f2;cursor:pointer" onclick="deleteCategory(${c.id})">删除</span>
        </div>
      </div>
    </div>`;
  }).join('');
}

// ---------- 分类新增 / 编辑（桌面端/移动端共用弹窗，替代不兼容的 prompt） ----------
let catDraftType = 'expense';
let editingCatId = null; // null = 新增，否则为正在编辑的分类 id

function addCategory() {
  editingCatId = null;
  catDraftType = 'expense';
  document.getElementById('catModalTitle').textContent = '新增分类';
  document.getElementById('catName').value = '';
  setCatType('expense');
  const modal = document.getElementById('catModal');
  modal.classList.add('active');
  // 桌面端居中，移动端底部弹出
  modal.classList.toggle('modal-desktop', window.innerWidth > 768);
  setTimeout(() => document.getElementById('catName').focus(), 50);
}

function editCategory(id) {
  const c = Store.categories.find(x => x.id === id);
  if (!c) return;
  editingCatId = id;
  catDraftType = c.type;
  document.getElementById('catModalTitle').textContent = '编辑分类';
  document.getElementById('catName').value = c.name;
  setCatType(c.type);
  const modal = document.getElementById('catModal');
  modal.classList.add('active');
  modal.classList.toggle('modal-desktop', window.innerWidth > 768);
  setTimeout(() => document.getElementById('catName').focus(), 50);
}

function closeCatModal() {
  document.getElementById('catModal').classList.remove('active');
  editingCatId = null;
}

function setCatType(type) {
  catDraftType = type;
  document.getElementById('catTypeExpense').classList.toggle('selected', type === 'expense');
  document.getElementById('catTypeIncome').classList.toggle('selected', type === 'income');
}

function saveCategory() {
  const input = document.getElementById('catName');
  const name = input.value.trim();
  if (!name) { showToast('请输入分类名称'); input.focus(); return; }
  const dup = Store.categories.some(c => c.name === name && c.id !== editingCatId);
  if (dup) { showToast('分类名称已存在'); input.focus(); return; }

  const cats = Store.categories.slice();
  if (editingCatId) {
    const c = cats.find(x => x.id === editingCatId);
    if (!c) { closeCatModal(); return; }
    c.name = name;
    c.type = catDraftType;
    Store.categories = cats;
    closeCatModal();
    refreshAllViews();
    showToast('已更新分类');
  } else {
    cats.push({ id: uid(), name, type: catDraftType, exclude: false });
    Store.categories = cats;
    closeCatModal();
    refreshAllViews();
    showToast('已添加分类');
  }
}

// 改名后需要刷新所有展示分类名称的视图（账目存的是 catId，重新渲染即同步）
function refreshAllViews() {
  renderCatTable();
  renderMobileCatTable();
  renderDesktopCalendar();
  renderMobileCalendar();
  renderDayDetail();
  renderMobileSummary();
  renderCalPicker();
  renderStats();
  renderMobileStats();
}

function updateCategoryName(id, name) {
  const cats = Store.categories.slice();
  const c = cats.find(x => x.id === id);
  if (!c) return;
  const trimmed = (name || '').trim();
  if (!trimmed) { showToast('分类名称不能为空'); refreshAllViews(); return; }
  if (cats.some(x => x.id !== id && x.name === trimmed)) {
    showToast('分类名称已存在');
    refreshAllViews();
    return;
  }
  if (trimmed === c.name) return;
  c.name = trimmed;
  Store.categories = cats;
  refreshAllViews();
  showToast('已更新分类名称');
}

function updateCategoryType(id, type) {
  const cats = Store.categories.slice();
  const c = cats.find(x => x.id === id);
  if (c) { c.type = type; Store.categories = cats; refreshAllViews(); }
}

function updateCategoryExclude(id, exclude) {
  const cats = Store.categories;
  const c = cats.find(x => x.id === id);
  if (c) {
    c.exclude = !!exclude;
    Store.categories = cats;
    renderDesktopCalendar();
    renderMobileCalendar();
    renderStats();
    renderMobileStats();
    showToast(c.exclude ? '已设为排除' : '已取消排除');
  }
}

function deleteCategory(id) {
  if (!confirm('删除该分类？已使用此分类的账目将显示"(已删除)"')) return;
  Store.categories = Store.categories.filter(c => c.id !== id);
  renderCatTable();
  renderMobileCatTable();
  renderDesktopCalendar();
  renderMobileCalendar();
  refreshAdminPages();
}

// ---------- 限额 ----------
// inputId：来源输入框。桌面端与移动端各有一个同名用途的输入框，
// 若按 id 优先级取值会读到隐藏页面里的旧值，导致移动端保存无效。
function saveDailyLimit(inputId) {
  const input = document.getElementById(inputId || 'dailyLimit');
  if (!input) return;
  const val = parseFloat(input.value);
  if (isNaN(val) || val < 0) { showToast('请输入有效金额'); return; }
  Store.dailyLimit = val;
  refreshAdminPages();
  renderDesktopCalendar();
  renderMobileCalendar();
  renderStats();
  renderMobileStats();
  showToast('日限额已保存 ¥' + val.toFixed(2));
}

// ---------- 刷新管理页 ----------
function refreshAdminPages() {
  renderCatTable();
  renderMobileCatTable();
  const limitInput = document.getElementById('dailyLimit');
  const mobileLimitInput = document.getElementById('mobileDailyLimit');
  if (limitInput) limitInput.value = Store.dailyLimit;
  if (mobileLimitInput) mobileLimitInput.value = Store.dailyLimit;
}

function refreshMobileSettings() {
  renderMobileCatTable();
  const mobileLimitInput = document.getElementById('mobileDailyLimit');
  if (mobileLimitInput) mobileLimitInput.value = Store.dailyLimit;
}

// ---------- 配置导入/导出 ----------
function exportConfig() {
  const config = {
    version: window.CONFIG_FORMAT_VERSION,
    appVersion: window.APP_VERSION,
    exportedAt: new Date().toISOString(),
    dailyLimit: Store.dailyLimit,
    categories: Store.categories,
  };
  const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `记账配置_${todayStr()}.json`);
  showToast('配置已导出');
}

// 移动端导入配置 JSON
function importConfigFile(event) {
  const input = event.target;
  if (!input || !input.files || !input.files[0]) return;
  const file = input.files[0];
  const reader = new FileReader();
  reader.onload = async (e) => {
    try {
      const data = JSON.parse(e.target.result);
      if (!Array.isArray(data.categories) || data.categories.length === 0) {
        showToast('配置文件格式错误'); return;
      }
      Store.categories = data.categories;
      if (typeof data.dailyLimit === 'number' || typeof data.dailyLimit === 'string') {
        Store.dailyLimit = parseFloat(data.dailyLimit) || Store.dailyLimit;
      }
      renderCatTable();
      renderMobileCatTable();
      refreshAdminPages();
      renderMobileStats();
      showToast('配置已导入');
    } catch (err) {
      showToast('导入失败：' + err.message);
    }
  };
  reader.readAsText(file);
  input.value = '';
}

// ---------- 数据库文件备份 / 还原 ----------
async function exportDb() {
  // Electron 路径：主进程读 .db + 弹保存对话框
  if (window.electronAPI && window.electronAPI.isElectron) {
    const data = await window.electronAPI.dbRead();
    if (!data) { showToast('数据库文件不存在，无需备份'); return; }
    const save = await window.electronAPI.saveFile({
      filename: `记账备份_${todayStr()}.db`,
      buffer: data,
      filters: [{ name: '数据库文件', extensions: ['db'] }, { name: '所有文件', extensions: ['*'] }],
    });
    if (save && save.success) {
      showToast('数据库已备份');
    }
    return;
  }
  // Capacitor 路径：用 sql.js 的 db.export() + Filesystem.writeFile
  if (window.Capacitor && window.SQLiteStore && window.SQLiteStore.mode === 'capacitor') {
    try {
      // Capacitor SQLite 插件没有直接导出 .db 的 API，导出为 JSON 备份（包含完整数据）
      const allRecords = await window.SQLiteStore.getAllRecords();
      const cfg = await window.SQLiteStore.getAllConfig();
      const backup = {
        appVersion: window.APP_VERSION,
        schemaVersion: window.SCHEMA_VERSION,
        exportedAt: new Date().toISOString(),
        dailyLimit: Store.dailyLimit,
        categories: Store.categories,
        records: allRecords,
        config: cfg,
      };
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      downloadBlob(blob, `记账备份_${todayStr()}.json`);
      showToast('数据已备份');
    } catch (e) {
      showToast('备份失败：' + e.message);
    }
    return;
  }
  // 纯浏览器：把 localStorage 四个键打包成 JSON
  const backup = {
    appVersion: window.APP_VERSION,
    exportedAt: new Date().toISOString(),
    dailyLimit: Store.dailyLimit,
    categories: Store.categories,
    records: Store.records,
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  downloadBlob(blob, `记账备份_${todayStr()}.json`);
  showToast('数据已备份');
}

async function importDb(event) {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = ''; // 清掉方便下次选同一个文件

  // Electron 路径：如果是 .db 直接覆盖写入；如果是 .json 则恢复数据
  if (window.electronAPI && window.electronAPI.isElectron) {
    const ext = (file.name.match(/\.([a-zA-Z0-9]+)$/) || [])[1] || '';
    if (ext.toLowerCase() === 'db') {
      if (!confirm('将用此 .db 文件覆盖当前数据库，确定吗？')) return;
      const buf = await file.arrayBuffer();
      const arr = Array.from(new Uint8Array(buf));
      const r = await window.electronAPI.dbWrite(arr);
      if (r && r.success) {
        // 重新加载
        await window.SQLiteStore._initElectron();
        const sqliteRecords = await window.SQLiteStore.getAllRecords();
        const cfg = await window.SQLiteStore.getAllConfig();
        _cache.records = sqliteRecords || [];
        _cache.categories = cfg && cfg.categories ? JSON.parse(cfg.categories) : DEFAULT_CATEGORIES;
        _cache.dailyLimit = cfg && cfg.dailyLimit ? parseFloat(cfg.dailyLimit) : 200;
        _cache.nextId = cfg && cfg.nextId ? parseInt(cfg.nextId) : 1;
        renderDesktopCalendar(); renderMobileCalendar(); renderStats(); renderMobileStats(); refreshAdminPages();
        showToast('数据库已还原');
      } else {
        showToast('还原失败：' + (r && r.error ? r.error : '未知错误'));
      }
      return;
    }
    // .json 备份文件
    const text = await file.text();
    try {
      const bk = JSON.parse(text);
      if (!bk.records && !bk.dailyLimit) { showToast('不是有效的备份文件'); return; }
      if (!confirm(`将恢复 ${(bk.records || []).length} 条账目、${(bk.categories || []).length} 个分类，确定覆盖当前数据？`)) return;
      _cache.records = bk.records || [];
      _cache.categories = bk.categories || DEFAULT_CATEGORIES.slice();
      _cache.dailyLimit = bk.dailyLimit != null ? bk.dailyLimit : 200;
      _cache.nextId = bk.nextId || 1;
      await Store._persistAll();
      renderDesktopCalendar(); renderMobileCalendar(); renderStats(); renderMobileStats(); refreshAdminPages();
      showToast('数据已还原');
    } catch (e) {
      showToast('文件解析失败');
    }
    return;
  }
  // Capacitor / 纯浏览器：只支持 .json 备份
  const text = await file.text();
  try {
    const bk = JSON.parse(text);
    if (!bk.records && !bk.dailyLimit) { showToast('不是有效的备份文件'); return; }
    if (!confirm(`将恢复 ${(bk.records || []).length} 条账目、${(bk.categories || []).length} 个分类，确定覆盖当前数据？`)) return;
    _cache.records = bk.records || [];
    _cache.categories = bk.categories || DEFAULT_CATEGORIES.slice();
    _cache.dailyLimit = bk.dailyLimit != null ? bk.dailyLimit : 200;
    _cache.nextId = bk.nextId || 1;
    await Store._persistAll();
    renderDesktopCalendar(); renderMobileCalendar(); renderStats(); renderMobileStats(); refreshAdminPages();
    showToast('数据已还原');
  } catch (e) {
    showToast('文件解析失败');
  }
}

function importConfig(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const cfg = JSON.parse(reader.result);
      if (!cfg.categories) { showToast('无效的配置文件'); return; }
      if (confirm(`导入将覆盖当前配置（分类 ${cfg.categories.length} 个，日限额 ¥${cfg.dailyLimit || '200'}），确定？`)) {
        Store.categories = cfg.categories;
        if (cfg.dailyLimit) Store.dailyLimit = cfg.dailyLimit;
        renderDesktopCalendar();
        renderMobileCalendar();
        refreshAdminPages();
        showToast('配置已导入');
      }
    } catch (e) {
      showToast('文件解析失败');
    }
  };
  reader.readAsText(file);
  event.target.value = '';
}

// ---------- Excel 导入/导出 ----------
// ---------- 导出：时间范围筛选 + Excel 生成 ----------
function filterRecordsByRange(range) {
  const all = Store.records.slice();
  if (range === 'all') return all;
  const today = new Date();
  const y = today.getFullYear();
  const m = today.getMonth(); // 0-based
  // 解析 range 到 [fromDate, toDate] 闭区间
  let fromDate, toDate;
  if (range === 'year') {
    fromDate = `${y}-01-01`; toDate = `${y}-12-31`;
  } else if (range === 'month') {
    const mm = String(m + 1).padStart(2, '0');
    fromDate = `${y}-${mm}-01`;
    const last = new Date(y, m + 1, 0).getDate();
    toDate = `${y}-${mm}-${String(last).padStart(2, '0')}`;
  } else if (range === 'week') {
    // 本周一 ~ 本周日
    const dow = today.getDay(); // 0=周日 → 周一=1
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(y, m, today.getDate() + mondayOffset);
    const sunday = new Date(y, m, monday.getDate() + 6);
    fromDate = fmtDate(monday);
    toDate = fmtDate(sunday);
  } else if (range.startsWith('year:')) {
    const ry = parseInt(range.slice(5), 10);
    fromDate = `${ry}-01-01`; toDate = `${ry}-12-31`;
  } else if (range.startsWith('month:')) {
    const [ry, rm] = range.slice(6).split(',').map(Number);
    fromDate = `${ry}-${String(rm).padStart(2, '0')}-01`;
    const last = new Date(ry, rm, 0).getDate();
    toDate = `${ry}-${String(rm).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  } else if (range.startsWith('day:')) {
    const [ry, rm, rd] = range.slice(4).split(',').map(Number);
    fromDate = `${ry}-${String(rm).padStart(2, '0')}-${String(rd).padStart(2, '0')}`;
    toDate = fromDate;
  } else if (range.startsWith('half:')) {
    const [ry, half] = range.slice(5).split(',').map(Number);
    if (half === 1) { fromDate = `${ry}-01-01`; toDate = `${ry}-06-30`; }
    else { fromDate = `${ry}-07-01`; toDate = `${ry}-12-31`; }
  }
  return all.filter(r => r.date >= fromDate && r.date <= toDate);
}

// ---------- 构建导出数据 ----------
function buildSyncData(records) {
  // 同步模式：含 UUID，导入去重用
  const catMap = {};
  Store.categories.forEach(c => catMap[c.id] = c.name);
  return records.map(r => ({
    'UUID': r.uuid || '',
    '日期': r.date,
    '类型': r.type === 'expense' ? '支出' : '收入',
    '分类': catMap[r.catId] || '(已删除)',
    '金额': r.amount.toFixed(2),
    '备注': r.note || '',
  }));
}

function buildReportData(records) {
  // 报表模式：干净的年月数据，额外带统计 sheet
  const catMap = {};
  Store.categories.forEach(c => catMap[c.id] = c.name);
  const data = records.map(r => ({
    '日期': r.date,
    '类型': r.type === 'expense' ? '支出' : '收入',
    '分类': catMap[r.catId] || '(已删除)',
    '金额': r.amount.toFixed(2),
    '备注': r.note || '',
  }));
  return data;
}

function buildSummarySheet(records) {
  // 自动生成汇总统计：按月 × 按分类
  const rows = [];
  // 按月份汇总
  const monthMap = {};
  const catMap = {};
  const grandExpense = { val: 0 };
  const grandIncome = { val: 0 };
  records.forEach(r => {
    const ym = r.date.slice(0, 7); // 2026-11
    if (!monthMap[ym]) monthMap[ym] = { expense: 0, income: 0 };
    if (r.type === 'expense') { monthMap[ym].expense += r.amount; grandExpense.val += r.amount; }
    else { monthMap[ym].income += r.amount; grandIncome.val += r.amount; }
    // 按分类汇总
    const cname = (Store.categories.find(c => c.id === r.catId) || {}).name || '(已删除)';
    const key = cname + '|' + r.type;
    if (!catMap[key]) catMap[key] = { name: cname, type: r.type, total: 0 };
    catMap[key].total += r.amount;
  });

  rows.push({ '__header__': '按月汇总', colSpan: 5 });
  rows.push({ '月份': '', '支出': '', '收入': '', '结余': '' });
  Object.keys(monthMap).sort().forEach(ym => {
    const e = monthMap[ym].expense;
    const i = monthMap[ym].income;
    rows.push({ '月份': ym, '支出': e.toFixed(2), '收入': i.toFixed(2), '结余': (i - e).toFixed(2) });
  });
  rows.push({ '月份': '合计', '支出': grandExpense.val.toFixed(2), '收入': grandIncome.val.toFixed(2), '结余': (grandIncome.val - grandExpense.val).toFixed(2) });
  rows.push({});
  rows.push({ '__header__': '按分类汇总', colSpan: 5 });
  rows.push({ '月份': '分类', '支出': '类型', '收入': '金额', '结余': '' });
  Object.values(catMap).sort((a, b) => a.type.localeCompare(b.type) || b.total - a.total).forEach(c => {
    rows.push({ '月份': c.name, '支出': c.type === 'expense' ? '支出' : '收入', '收入': '', '结余': c.total.toFixed(2) });
  });
  return rows;
}

function exportToWorkbook(range, mode) {
  const records = filterRecordsByRange(range).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  if (records.length === 0) { showToast('所选范围内无账目'); return null; }

  const wb = XLSX.utils.book_new();
  if (mode === 'sync') {
    // 同步模式：单 sheet + UUID
    const ws = XLSX.utils.json_to_sheet(buildSyncData(records));
    ws['!cols'] = [{ wch: 22 }, { wch: 12 }, { wch: 6 }, { wch: 12 }, { wch: 10 }, { wch: 20 }];
    XLSX.utils.book_append_sheet(wb, ws, '账目');
  } else {
    // 报表模式：按月分 sheet（12 个月或 6 个月）
    const byMonth = {};
    records.forEach(r => {
      const ym = r.date.slice(0, 7); // 2026-11
      if (!byMonth[ym]) byMonth[ym] = [];
      byMonth[ym].push(r);
    });
    Object.keys(byMonth).sort().forEach(ym => {
      const [y, m] = ym.split('-');
      const ws = XLSX.utils.json_to_sheet(buildReportData(byMonth[ym]));
      ws['!cols'] = [{ wch: 12 }, { wch: 6 }, { wch: 12 }, { wch: 10 }, { wch: 20 }];
      XLSX.utils.book_append_sheet(wb, ws, `${y}年${parseInt(m,10)}月`);
    });
    // 最后加一个汇总统计 sheet
    const wsSum = XLSX.utils.json_to_sheet(buildSummarySheet(records), { skipHeader: true });
    wsSum['!cols'] = [{ wch: 14 }, { wch: 10 }, { wch: 10 }, { wch: 10 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(wb, wsSum, '汇总统计');
  }
  return { wb, count: records.length };
}

function exportExcelFileWithMode(range, mode) {
  const result = exportToWorkbook(range, mode);
  if (!result) return;
  const { wb, count } = result;
  const prefix = mode === 'sync' ? '同步数据' : '年度报表';
  const suffix = rangeLabel(range);
  XLSX.writeFile(wb, `${prefix}_${suffix}_${todayStr()}.xlsx`);
  showToast(`已导出 ${count} 条（${mode === 'sync' ? '同步模式' : '报表模式'}）`);
}

async function exportExcelCapacitorWithMode(range, mode) {
  const result = exportToWorkbook(range, mode);
  if (!result) return;
  const { wb, count } = result;
  const buf = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const { Filesystem } = window.Capacitor.Plugins;
  try {
    const base64 = await blobToArrayBuffer(blob).then(buf => arrayBufferToBase64(buf));
    const prefix = mode === 'sync' ? '同步数据' : '年度报表';
    const suffix = rangeLabel(range);
    const filename = `${prefix}_${suffix}_${todayStr()}.xlsx`;
    const ex = await Filesystem.writeFile({ path: filename, data: base64, directory: 'DOCUMENTS', recursive: true });
    showToast(`已导出 ${count} 条到: ${ex.uri || filename}`);
  } catch (e) { showToast('导出失败：' + e.message); }
}

function rangeLabel(range) {
  if (range === 'all') return '全部';
  if (range === 'year') return new Date().getFullYear() + '年';
  if (range === 'month') { const t = new Date(); return `${t.getFullYear()}年${t.getMonth() + 1}月`; }
  if (range === 'week') return '本周';
  if (range.startsWith('year:')) return range.slice(5) + '年';
  if (range.startsWith('month:')) { const [y, m] = range.slice(6).split(','); return `${y}年${m}月`; }
  if (range.startsWith('day:')) { const [y, m, d] = range.slice(4).split(','); return `${y}年${m}月${d}日`; }
  if (range.startsWith('half:')) { const [y, h] = range.slice(5).split(','); return `${y}年${h === '1' ? '上半年' : '下半年'}`; }
  return range;
}

// ---------- 导出入口 ----------
function exportExcelDesktop() { openExportPicker('desktop', 'sync'); }
function exportExcelMobile() { openExportPicker('mobile', 'sync'); }
function exportReportDesktop() { openExportPicker('desktop', 'report'); }
function exportReportMobile() { openExportPicker('mobile', 'report'); }

let _exportMode = 'sync';
function switchExportMode(mode) {
  _exportMode = mode;
  document.querySelectorAll('.export-mode-tab').forEach(el => el.classList.toggle('active', el.dataset.mode === mode));
  document.getElementById('exportPickerSync').style.display = mode === 'sync' ? '' : 'none';
  document.getElementById('exportPickerReport').style.display = mode === 'report' ? '' : 'none';
  // 重置子下拉
  if (mode === 'sync') {
    document.getElementById('syncDimSelect').value = 'all';
    document.getElementById('syncChildBox').innerHTML = '';
  } else {
    document.getElementById('reportDimSelect').value = 'year';
    onReportDimChange('year'); // 默认展开年份选择
  }
  _syncDimLabels();
}

function openExportPicker(target, preMode) {
  const modal = document.getElementById('exportPickerModal');
  if (!modal) return;
  modal.classList.add('active');
  modal.dataset.target = target;
  // 桌面端居中，移动端底部弹出
  modal.classList.toggle('modal-desktop', target === 'desktop');
  // 初始化
  _exportMode = preMode === 'report' ? 'report' : 'sync';
  document.querySelectorAll('.export-mode-tab').forEach(el => el.classList.toggle('active', el.dataset.mode === _exportMode));
  document.getElementById('exportPickerSync').style.display = _exportMode === 'sync' ? '' : 'none';
  document.getElementById('exportPickerReport').style.display = _exportMode === 'report' ? '' : 'none';
  document.getElementById('syncDimSelect').value = 'all';
  document.getElementById('syncChildBox').innerHTML = '';
  document.getElementById('reportDimSelect').value = 'year';
  if (_exportMode === 'report') onReportDimChange('year');
  _syncDimLabels();
}

function closeExportPicker() {
  const m = document.getElementById('exportPickerModal');
  if (m) m.classList.remove('active');
}

// ---------- 移动端通用选择面板 ----------
let _mPickerPick = null;

function openMPicker(title, options, current, onPick) {
  const overlay = document.getElementById('mPicker');
  const list = document.getElementById('mPickerList');
  if (!overlay || !list) return;
  _mPickerPick = onPick || null;
  document.getElementById('mPickerTitle').textContent = title;
  list.innerHTML = options.map(o =>
    `<div class="mpicker-opt ${String(o.value) === String(current) ? 'on' : ''}" onclick="pickMOption('${o.value}')">${o.label}<span class="tick">✓</span></div>`
  ).join('');
  overlay.classList.add('active');
}

function pickMOption(value) {
  const cb = _mPickerPick;
  closeMPicker();
  if (cb) cb(value);
}

function closeMPicker() {
  const el = document.getElementById('mPicker');
  if (el) el.classList.remove('active');
  _mPickerPick = null;
}

// 统计年份选择
function openStatsYearPicker() {
  const years = getStatsYears();
  openMPicker('选择年份', years.map(y => ({ value: y, label: y + '年' })), statsYear, v => {
    onStatsYearChange(v);
  });
}

// 导出维度选择
const SYNC_DIM_LABEL = { all: '全部数据', year: '按年', month: '按月', day: '按日' };
const REPORT_DIM_LABEL = { year: '按年', halfyear: '按半年', month: '按月' };

function openDimPicker(mode) {
  const sel = document.getElementById(mode === 'sync' ? 'syncDimSelect' : 'reportDimSelect');
  if (!sel) return;
  const labels = mode === 'sync' ? SYNC_DIM_LABEL : REPORT_DIM_LABEL;
  const options = Array.from(sel.options).map(o => ({ value: o.value, label: labels[o.value] || o.textContent }));
  openMPicker('导出维度', options, sel.value, v => {
    sel.value = v;
    if (mode === 'sync') onSyncDimChange(v);
    else onReportDimChange(v);
    _syncDimLabels();
  });
}

function _syncDimLabels() {
  [['syncDimSelect', 'syncDimBtn', SYNC_DIM_LABEL], ['reportDimSelect', 'reportDimBtn', REPORT_DIM_LABEL]].forEach(([selId, btnId, labels]) => {
    const sel = document.getElementById(selId);
    const btn = document.getElementById(btnId);
    if (sel && btn) btn.innerHTML = (labels[sel.value] || '请选择') + ' <span class="chev">▼</span>';
  });
}

// ---- 同步模式：动态级联下拉 ----
function _collectYears() {
  const set = new Set([new Date().getFullYear()]);
  Store.records.forEach(r => { const y = parseInt(String(r.date).slice(0, 4), 10); if (y) set.add(y); });
  return Array.from(set).sort();
}

function _yearFieldHTML(selectedY) {
  const years = _collectYears();
  const y = years.indexOf(selectedY) >= 0 ? selectedY : years[years.length - 1];
  const opts = years.map(v => `<option value="${v}" ${v === y ? 'selected' : ''}>${v}年</option>`).join('');
  return `<div class="msel"><select class="native-only" data-role="year">${opts}</select><button class="m-trigger" onclick="openSyncYearPicker()">${y}年 <span class="chev">▼</span></button></div>`;
}
function _monthFieldHTML(selectedM) {
  const m = selectedM >= 1 && selectedM <= 12 ? selectedM : new Date().getMonth() + 1;
  const opts = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === m ? 'selected' : ''}>${i + 1}月</option>`).join('');
  return `<div class="msel"><select class="native-only" data-role="month">${opts}</select><button class="m-trigger" onclick="openSyncMonthPicker()">${m}月 <span class="chev">▼</span></button></div>`;
}
function _dayFieldHTML(y, m, selectedD) {
  const last = new Date(y, m, 0).getDate();
  const d = selectedD >= 1 && selectedD <= last ? selectedD : 1;
  const opts = Array.from({ length: last }, (_, i) => `<option value="${i + 1}" ${i + 1 === d ? 'selected' : ''}>${i + 1}日</option>`).join('');
  return `<div class="msel"><select class="native-only" data-role="day">${opts}</select><button class="m-trigger" onclick="openSyncDayPicker()">${d}日 <span class="chev">▼</span></button></div>`;
}

// 工具：从 childBox 读出当前 y/m/d
function _readSyncBox() {
  const box = document.getElementById('syncChildBox');
  if (!box) return {};
  const yearSel = box.querySelector('select[data-role="year"]');
  const monthSel = box.querySelector('select[data-role="month"]');
  const daySel = box.querySelector('select[data-role="day"]');
  return {
    y: parseInt(yearSel?.value, 10) || null,
    m: parseInt(monthSel?.value, 10) || null,
    d: parseInt(daySel?.value, 10) || null,
  };
}

function onSyncDimChange(dim) {
  const box = document.getElementById('syncChildBox');
  const { y, m, d } = _readSyncBox();
  const years = _collectYears();
  const cy = y || years[years.length - 1];
  const cm = m || new Date().getMonth() + 1;
  if (dim === 'all') { box.innerHTML = ''; return; }
  let html = _yearFieldHTML(cy);
  if (dim === 'month' || dim === 'day') html += _monthFieldHTML(cm);
  if (dim === 'day') html += _dayFieldHTML(cy, cm, d);
  box.innerHTML = html;
}

function _renderSyncChild() {
  onSyncDimChange(document.getElementById('syncDimSelect').value);
}

function openSyncYearPicker() {
  const years = _collectYears();
  const cur = parseInt(_readSyncBox().y, 10) || years[years.length - 1];
  openMPicker('选择年份', years.map(y => ({ value: y, label: y + '年' })), cur, v => {
    const sel = document.querySelector('#syncChildBox select[data-role="year"]');
    if (sel) sel.value = v;
    _renderSyncChild();
  });
}
function openSyncMonthPicker() {
  const cur = parseInt(_readSyncBox().m, 10) || new Date().getMonth() + 1;
  const options = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: (i + 1) + '月' }));
  openMPicker('选择月份', options, cur, v => {
    const sel = document.querySelector('#syncChildBox select[data-role="month"]');
    if (sel) sel.value = v;
    _renderSyncChild();
  });
}
function openSyncDayPicker() {
  const { y, m, d } = _readSyncBox();
  const cy = y || new Date().getFullYear();
  const cm = m || new Date().getMonth() + 1;
  const last = new Date(cy, cm, 0).getDate();
  const options = Array.from({ length: last }, (_, i) => ({ value: i + 1, label: (i + 1) + '日' }));
  openMPicker('选择日期', options, d || 1, v => {
    const sel = document.querySelector('#syncChildBox select[data-role="day"]');
    if (sel) sel.value = v;
    _renderSyncChild();
  });
}

// ---- 报表模式：级联选择 ----
const HALF_LABEL = { 1: '上半年', 2: '下半年' };

function _renderReportChild() {
  const box = document.getElementById('reportChildBox');
  if (!box) return;
  const dim = document.getElementById('reportDimSelect').value;
  const years = _collectYears();
  const prevY = parseInt(box.querySelector('select[data-role="year"]')?.value, 10);
  const cy = years.indexOf(prevY) >= 0 ? prevY : years[years.length - 1];
  const prevHalf = parseInt(box.querySelector('select[data-role="half"]')?.value, 10) || 1;
  const prevM = parseInt(box.querySelector('select[data-role="month"]')?.value, 10) || new Date().getMonth() + 1;

  let html = `<div class="msel"><select class="native-only" data-role="year">${years.map(y => `<option value="${y}" ${y === cy ? 'selected' : ''}>${y}年</option>`).join('')}</select><button class="m-trigger" onclick="openReportYearPicker()">${cy}年 <span class="chev">▼</span></button></div>`;

  if (dim === 'halfyear') {
    html += `<div class="msel"><select class="native-only" data-role="half"><option value="1" ${prevHalf === 1 ? 'selected' : ''}>上半年</option><option value="2" ${prevHalf === 2 ? 'selected' : ''}>下半年</option></select><button class="m-trigger" onclick="openReportHalfPicker()">${HALF_LABEL[prevHalf]} <span class="chev">▼</span></button></div>`;
  } else if (dim === 'month') {
    html += `<div class="msel"><select class="native-only" data-role="month">${Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}" ${i + 1 === prevM ? 'selected' : ''}>${i + 1}月</option>`).join('')}</select><button class="m-trigger" onclick="openReportMonthPicker()">${prevM}月 <span class="chev">▼</span></button></div>`;
  }
  box.innerHTML = html;
}

function onReportDimChange(dim) {
  document.getElementById('reportDimSelect').value = dim;
  _renderReportChild();
}

function openReportYearPicker() {
  const sel = document.querySelector('#reportChildBox select[data-role="year"]');
  const years = _collectYears();
  openMPicker('选择年份', years.map(y => ({ value: y, label: y + '年' })), sel?.value, v => {
    if (sel) sel.value = v;
    _renderReportChild();
  });
}
function openReportHalfPicker() {
  const sel = document.querySelector('#reportChildBox select[data-role="half"]');
  openMPicker('选择半年', [{ value: 1, label: '上半年' }, { value: 2, label: '下半年' }], sel?.value, v => {
    if (sel) sel.value = v;
    _renderReportChild();
  });
}
function openReportMonthPicker() {
  const sel = document.querySelector('#reportChildBox select[data-role="month"]');
  const options = Array.from({ length: 12 }, (_, i) => ({ value: i + 1, label: (i + 1) + '月' }));
  openMPicker('选择月份', options, sel?.value, v => {
    if (sel) sel.value = v;
    _renderReportChild();
  });
}

// ---- 组装 range 并执行导出 ----
function confirmExport() {
  const mode = _exportMode;
  let range, ok = true;

  if (mode === 'sync') {
    const dim = document.getElementById('syncDimSelect').value;
    if (dim === 'all') range = 'all';
    else if (dim === 'year') {
      const y = parseInt(document.querySelector('#syncChildBox select')?.value, 10);
      if (!y) { showToast('请选择年份'); return; }
      range = 'year:' + y;
    } else if (dim === 'month') {
      const selects = document.querySelectorAll('#syncChildBox select');
      const y = parseInt(selects[0]?.value, 10);
      const m = parseInt(selects[1]?.value, 10);
      if (!y || !m) { showToast('请选择年份和月份'); return; }
      range = `month:${y},${m}`;
    } else if (dim === 'day') {
      const selects = document.querySelectorAll('#syncChildBox select');
      const y = parseInt(selects[0]?.value, 10);
      const m = parseInt(selects[1]?.value, 10);
      const d = parseInt(selects[2]?.value, 10);
      if (!y || !m || !d) { showToast('请选择年/月/日'); return; }
      range = `day:${y},${m},${d}`;
    }
  } else {
    const dim = document.getElementById('reportDimSelect').value;
    const y = parseInt(document.querySelector('#reportChildBox select[data-role="year"]')?.value, 10);
    if (!y) { showToast('请选择年份'); return; }
    if (dim === 'year') {
      range = 'year:' + y;
    } else if (dim === 'halfyear') {
      const half = parseInt(document.querySelector('#reportChildBox select[data-role="half"]')?.value, 10) || 1;
      range = `half:${y},${half}`;
    } else {
      const m = parseInt(document.querySelector('#reportChildBox select[data-role="month"]')?.value, 10);
      if (!m) { showToast('请选择月份'); return; }
      range = `month:${y},${m}`;
    }
  }

  closeExportPicker();
  const target = document.getElementById('exportPickerModal')?.dataset.target || 'desktop';
  if (target === 'mobile' && window.Capacitor) exportExcelCapacitorWithMode(range, mode);
  else exportExcelFileWithMode(range, mode);
}

function blobToArrayBuffer(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = reject;
    r.readAsArrayBuffer(blob);
  });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function importExcelDesktop(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = new Uint8Array(reader.result);
      const wb = XLSX.read(data, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(ws);
      if (rows.length === 0) { showToast('Excel 中无数据'); return; }
      const headers = Object.keys(rows[0] || {});
      const hasUuid = headers.includes('UUID') || headers.includes('uuid');
      if (!hasUuid) {
        if (!confirm('此 Excel 为报表格式（不含 UUID），无法作为同步数据导入。是否继续导入？\n⚠️ 继续会把报表里的记录当作新记录添加，可能产生重复。')) {
          showToast('已取消。请使用"同步数据"模式导出的 Excel 进行导入。');
          event.target.value = '';
          return;
        }
      }
      const count = mergeRecordsFromExcel(rows);
      showToast(`导入 ${count} 条记录`);
    } catch (e) {
      showToast('文件解析失败');
    }
  };
  reader.readAsArrayBuffer(file);
  event.target.value = '';
}

function handleMobileFile(event) {
  const file = event.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    const content = reader.result;
    const name = file.name.toLowerCase();
    try {
      if (name.endsWith('.json')) {
        const cfg = JSON.parse(content);
        if (!cfg.categories) { showToast('无效的配置文件'); return; }
        if (confirm('导入配置将覆盖当前分类和限额，确定？')) {
          Store.categories = cfg.categories;
          if (cfg.dailyLimit) Store.dailyLimit = cfg.dailyLimit;
          renderDesktopCalendar();
          renderMobileCalendar();
          refreshAdminPages();
          showToast('配置已导入');
        }
      } else if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
        // Excel 需要 ArrayBuffer
        const r2 = new FileReader();
        r2.onload = () => {
          const data = new Uint8Array(r2.result);
          const wb = XLSX.read(data, { type: 'array' });
          const ws = wb.Sheets[wb.SheetNames[0]];
          const rows = XLSX.utils.sheet_to_json(ws);
          const count = mergeRecordsFromExcel(rows);
          showToast(`导入 ${count} 条记录`);
        };
        r2.readAsArrayBuffer(file);
      }
    } catch (e) {
      showToast('文件解析失败');
    }
  };
  reader.readAsText(file);
  event.target.value = '';
}

function mergeRecordsFromExcel(rows) {
  let count = 0;
  // 优先按 uuid 去重（新格式），找不到 uuid 时走旧的 4 字段组合去重（兼容旧 Excel）
  const existingUuids = new Set(Store.records.map(r => r.uuid).filter(Boolean));
  const existingKeys = new Set(Store.records.map(r => r.date + '_' + r.catId + '_' + r.amount + '_' + r.type));
  const allRecords = Store.records.slice();

  rows.forEach(row => {
    const catName = row['分类'] || row['类型说明'] || '';
    const catId = findOrCreateCat(catName, row['类型'] === '收入' ? 'income' : 'expense');
    const amt = parseFloat(row['金额'] || row['支出'] || row['收入']);
    if (!amt || amt <= 0) return;
    const date = row['日期'] || row['时间'] || todayStr();
    const dateStr = typeof date === 'string' ? date : fmtDate(new Date(date));
    const type = row['类型'] === '收入' ? 'income' : 'expense';

    // uuid 匹配（新格式优先）
    const rowUuid = row['UUID'] || row['uuid'] || '';
    if (rowUuid && existingUuids.has(rowUuid)) return;
    // 旧格式兜底
    const key = dateStr + '_' + catId + '_' + amt + '_' + type;
    if (!rowUuid && existingKeys.has(key)) return;

    if (rowUuid) existingUuids.add(rowUuid);
    else existingKeys.add(key);

    allRecords.push({
      id: uid(),
      uuid: rowUuid || genUuid(), // 导入时如果导出方没带 uuid（旧 Excel），补一个新的
      date: dateStr,
      type,
      catId,
      amount: amt,
      note: row['备注'] || '',
    });
    count++;
  });

  Store.records = allRecords;
  renderDesktopCalendar();
  renderMobileCalendar();
  refreshAdminPages();
  return count;
}

function findOrCreateCat(name, type) {
  if (!name) return 1;
  const cat = Store.categories.find(c => c.name === name);
  if (cat) return cat.id;
  const newCat = { id: uid(), name, type: type || 'expense', exclude: false };
  Store.categories = [...Store.categories, newCat];
  renderCatTable();
  renderMobileCatTable();
  return newCat.id;
}

// ---------- 添加/编辑/删除记录 ----------
function openAddModal(dateStr, recordId) {
  const editing = recordId ? Store.records.find(r => r.id === recordId) : null;
  editingRecordId = editing ? editing.id : null;

  if (editing) {
    selectedDate = editing.date;
    document.getElementById('recDate').value = editing.date;
    document.getElementById('recAmount').value = editing.amount.toFixed(2);
    document.getElementById('recNote').value = editing.note || '';
    recordType = editing.type;
    selectedCatId = editing.catId;
  } else {
    if (dateStr) selectedDate = dateStr;
    document.getElementById('recDate').value = selectedDate;
    document.getElementById('recAmount').value = '';
    document.getElementById('recNote').value = '';
    recordType = 'expense';
    // 默认选中第一个支出分类
    const firstExpense = Store.categories.find(c => c.type === 'expense');
    selectedCatId = firstExpense ? firstExpense.id : null;
  }
  updateModalTypeChips();
  updateModalCatChips();
  updateDateUI();

  document.getElementById('modalTitle').textContent = editing
    ? `编辑账目 · ${editing.date}`
    : `添加账目 · ${selectedDate}`;
  const modal = document.getElementById('addModal');
  modal.classList.add('active');
  // 仅编辑已有账目时显示删除按钮
  document.getElementById('recDeleteBtn').style.display = editing ? '' : 'none';

  // 桌面端居中，移动端底部弹出
  if (window.innerWidth > 768) {
    modal.classList.add('modal-desktop');
  } else {
    modal.classList.remove('modal-desktop');
  }
}

function closeAddModal() {
  closeDatePicker();
  editingRecordId = null;
  document.getElementById('addModal').classList.remove('active');
}

// ---------- 自定义日期选择器（移动端） ----------
// 状态：当前月历显示的年月
let _dpYear = 0, _dpMonth = 0; // month 是 0-11
let _dpOpen = false;

function updateDateUI() {
  // 同步 recDate.value → trigger 文字 + today pill 显隐
  const val = document.getElementById('recDate').value || todayStr();
  const triggerText = document.getElementById('dateTriggerText');
  if (triggerText) {
    if (val === todayStr()) triggerText.textContent = '今天';
    else {
      const d = new Date(val + 'T00:00:00');
      triggerText.textContent = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
    }
  }
  const pill = document.getElementById('todayPill');
  if (pill) pill.classList.toggle('show', val !== todayStr());
  // 面板打开时同步渲染
  if (_dpOpen) renderDays();
}

function openDatePicker() {
  const val = document.getElementById('recDate').value || todayStr();
  const d = new Date(val + 'T00:00:00');
  _dpYear = d.getFullYear();
  _dpMonth = d.getMonth();
  _dpOpen = true;
  document.getElementById('dPicker').classList.add('active');
  renderDays();
}

function closeDatePicker() {
  _dpOpen = false;
  document.getElementById('dPicker').classList.remove('active');
}

function dpNav(delta) {
  _dpMonth += delta;
  if (_dpMonth < 0) { _dpMonth = 11; _dpYear--; }
  else if (_dpMonth > 11) { _dpMonth = 0; _dpYear++; }
  renderDays();
}

function setToday() {
  document.getElementById('recDate').value = todayStr();
  updateDateUI();
  selectedDate = todayStr();
  // 同步更新弹窗标题（添加模式时）
  const title = document.getElementById('modalTitle');
  if (title && title.textContent.startsWith('添加账目')) {
    title.textContent = `添加账目 · ${selectedDate}`;
  }
}

function pickDate(y, m, day) {
  const str = `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  document.getElementById('recDate').value = str;
  selectedDate = str;
  updateDateUI();
  closeDatePicker();
}

function renderDays() {
  document.getElementById('dpMonthLabel').textContent = `${_dpYear}年${_dpMonth + 1}月`;

  const firstDay = new Date(_dpYear, _dpMonth, 1);
  const startDow = firstDay.getDay(); // 0=Sunday
  const daysInMonth = new Date(_dpYear, _dpMonth + 1, 0).getDate();
  const prevDaysInMonth = new Date(_dpYear, _dpMonth, 0).getDate();

  const pickedStr = document.getElementById('recDate').value;
  const today = new Date();
  const todayStrVal = fmtDate(today);

  const cells = [];
  // 上月补位
  for (let i = startDow - 1; i >= 0; i--) {
    const d = prevDaysInMonth - i;
    const pm = _dpMonth - 1;
    const py = pm < 0 ? _dpYear - 1 : _dpYear;
    const pmNorm = (pm + 12) % 12;
    cells.push({ day: d, y: py, m: pmNorm, outside: true });
  }
  // 当月
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ day: d, y: _dpYear, m: _dpMonth, outside: false });
  }
  // 下月补位（让 grid 至少有 42 格，避免布局跳）
  let nextStart = cells.length;
  let nextDay = 1;
  while ((nextStart + nextDay - 1) % 7 !== 0 || nextDay <= 6) {
    const nm = _dpMonth + 1;
    const ny = nm > 11 ? _dpYear + 1 : _dpYear;
    const nmNorm = nm % 12;
    cells.push({ day: nextDay++, y: ny, m: nmNorm, outside: true });
    if (cells.length >= 42) break;
  }

  document.getElementById('dpDays').innerHTML = cells.map(c => {
    const str = `${c.y}-${String(c.m + 1).padStart(2, '0')}-${String(c.day).padStart(2, '0')}`;
    const isToday = !c.outside && str === todayStrVal;
    const isPicked = !c.outside && str === pickedStr;
    const cls = ['dpicker-day'];
    if (c.outside) cls.push('outside');
    if (isToday) cls.push('today');
    if (isPicked) cls.push('picked');
    const onclick = c.outside ? '' : `onclick="pickDate(${c.y},${c.m},${c.day})"`;
    return `<div class="${cls.join(' ')}" ${onclick}>${c.day}</div>`;
  }).join('');

  // 面板底部「回到今天」按钮：当前选中的不是今天才显示
  const wrap = document.getElementById('dpTodayWrap');
  if (wrap) wrap.style.display = (pickedStr === todayStrVal) ? 'none' : '';
}

function switchType(el) {
  recordType = el.dataset.type;
  document.querySelectorAll('.cat-chip-row .cat-chip').forEach(c => c.classList.remove('selected'));
  updateModalTypeChips();
  // 切换类型后默认选中第一个该类型的分类
  const firstCat = Store.categories.find(c => c.type === recordType);
  selectedCatId = firstCat ? firstCat.id : null;
  updateModalCatChips();
}

function updateModalTypeChips() {
  document.querySelectorAll('#addModal .form-group:nth-child(2) .cat-chip').forEach(chip => {
    chip.classList.toggle('selected', chip.dataset.type === recordType);
  });
}

function updateModalCatChips() {
  const row = document.getElementById('catChipRow');
  const filtered = Store.categories.filter(c => c.type === recordType);
  if (filtered.length === 0) {
    row.innerHTML = '<div style="color:var(--text-secondary);font-size:12px">该类型暂无分类，请先在设置中添加</div>';
    selectedCatId = null;
    return;
  }
  if (!filtered.find(c => c.id === selectedCatId)) {
    selectedCatId = filtered[0].id;
  }
  row.innerHTML = filtered.map(c =>
    `<div class="cat-chip ${selectedCatId === c.id ? 'selected' : ''}" onclick="selectCat(${c.id})">${c.name}</div>`
  ).join('');
}

function selectCat(id) {
  selectedCatId = id;
  updateModalCatChips();
}

function saveRecord() {
  const amountInput = document.getElementById('recAmount');
  const amount = parseFloat(amountInput.value);
  if (isNaN(amount) || amount <= 0) { showToast('请输入有效金额'); return; }
  if (!selectedCatId) { showToast('请选择分类'); return; }

  const date = document.getElementById('recDate').value || todayStr();
  const isEdit = editingRecordId !== null;
  const existing = isEdit ? Store.records.find(r => r.id === editingRecordId) : null;
  const record = {
    id: editingRecordId !== null ? editingRecordId : uid(),
    date,
    type: recordType,
    catId: selectedCatId,
    amount: Math.round(amount * 100) / 100, // 保留两位小数（最小单位分）
    note: document.getElementById('recNote').value || '',
    uuid: existing ? existing.uuid : genUuid(), // 稳定 UUID，跨端导入去重用
  };

  const all = Store.records.slice();
  if (isEdit) {
    const idx = all.findIndex(r => r.id === editingRecordId);
    if (idx === -1) { showToast('记录不存在'); return; }
    all[idx] = record;
  } else {
    all.push(record);
  }
  Store.records = all;

  selectedDate = date;
  closeAddModal();
  renderDesktopCalendar();
  renderMobileCalendar();
  renderDayDetail();
  renderMobileSummary();
  renderStats();
  renderMobileStats();
  showToast(isEdit ? '已更新' : '已保存');
}

function deleteRecord(id) {
  if (!confirm('确定删除这条记录？')) return;
  removeRecord(id);
}

// 编辑弹窗内的删除：先关闭弹窗，再执行删除
function deleteEditingRecord() {
  if (editingRecordId === null) return;
  if (!confirm('确定删除这条账目？')) return;
  const id = editingRecordId;
  closeAddModal();
  removeRecord(id);
}

function removeRecord(id) {
  Store.records = Store.records.filter(r => r.id !== id);
  renderDesktopCalendar();
  renderMobileCalendar();
  renderDayDetail();
  renderMobileSummary();
  renderStats();
  renderMobileStats();
  showToast('已删除');
}
