// ============================================================
// SQLite 存储适配层
// 三层策略：
//   1. Electron 环境 → sql.js (WASM) + 真实 .db 文件
//   2. Capacitor 原生环境 → @capacitor-community/sqlite
//   3. 纯浏览器环境 → localStorage 回退
// ============================================================

const DB_NAME = 'accounting_db';

// ============================================================
// 数据结构迁移表
//   键 = 目标结构版本号，值 = 增量 SQL（只加表/加列，不改类型、不删数据）
//   例：未来新增「标签」字段时
//     2: `ALTER TABLE records ADD COLUMN tag TEXT DEFAULT '';`
//   迁移由 migrate() 按版本号顺序自动执行，已升级过的库不会重复执行
// ============================================================
const MIGRATIONS = {};

const SQLiteStore = {
  db: null,           // sql.js Database 对象 或 Capacitor 句柄
  ready: false,
  mode: 'localStorage', // 'electron' | 'capacitor' | 'localStorage'

  async init() {
    // ---- 1. Electron 环境 ----
    if (window.electronAPI && window.electronAPI.isElectron) {
      try {
        // 先设 mode，让 _initElectron 内部的首次保存不被守卫条件拦截
        this.mode = 'electron';
        await this._initElectron();
        await this.migrate();
        console.log('[SQLite] Electron 模式，数据库路径:', await window.electronAPI.dbPath());
        this.ready = true;
        return;
      } catch (e) {
        this.mode = 'localStorage';
        console.warn('[SQLite] Electron 初始化失败:', e);
      }
    }

    // ---- 2. Capacitor 原生环境 ----
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.CapacitorSQLite) {
      try {
        const platform = window.Capacitor.getPlatform();
        if (platform !== 'web') {
          await this._initCapacitor();
          this.mode = 'capacitor';
          await this.migrate();
          this.ready = true;
          console.log('[SQLite] Capacitor 原生模式');
          return;
        }
      } catch (e) {
        console.warn('[SQLite] Capacitor 初始化失败:', e);
      }
    }

    // ---- 3. 回退 localStorage ----
    this.mode = 'localStorage';
    this.ready = true;
    console.log('[SQLite] localStorage 回退模式');
  },

  // ============================================================
  // Electron + sql.js
  // ============================================================
  async _initElectron() {
    // sql.js 作为 script 标签引入，暴露 window.initSqlJs
    if (typeof window.initSqlJs !== 'function') {
      throw new Error('sql.js 未加载');
    }
    // file:// 页面无法 fetch wasm，优先使用 preload 直接提供的二进制
    const sqlOpts = window.electronAPI && typeof window.electronAPI.getWasmBinary === 'function' && window.electronAPI.getWasmBinary()
      ? { wasmBinary: window.electronAPI.getWasmBinary() }
      : { locateFile: file => `vendor/${file}` };
    const SQL = await window.initSqlJs(sqlOpts);

    // 从磁盘读 db
    const saved = await window.electronAPI.dbRead();
    if (saved) {
      const uint8 = new Uint8Array(saved);
      this.db = new SQL.Database(uint8);
    } else {
      this.db = new SQL.Database();
      await this._createTablesSqlJs();
    }

    // 定期自动保存（每 30 秒）
    this._saveTimer = setInterval(() => this._saveElectron(), 30000);
    // 关闭前保存
    window.addEventListener('beforeunload', () => this._saveElectron());
  },

  async _createTablesSqlJs() {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS records (
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        type TEXT NOT NULL,
        catId INTEGER NOT NULL,
        amount REAL NOT NULL,
        note TEXT
      );
      CREATE TABLE IF NOT EXISTS config (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `);
    await this._saveElectron();
  },

  async _saveElectron() {
    if (this.mode !== 'electron' || !this.db) return;
    try {
      const data = this.db.export(); // 返回 Uint8Array
      await window.electronAPI.dbWrite(Array.from(data));
    } catch (e) {
      console.error('[SQLite] 保存失败:', e);
    }
  },

  // sql.js 辅助：执行 SELECT，返回对象数组
  _queryAll(sql, params) {
    const stmt = this.db.prepare(sql);
    if (params && params.length) stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  },

  // sql.js 辅助：执行 INSERT/UPDATE/DELETE
  _run(sql, params) {
    this.db.run(sql, params);
  },

  // ============================================================
  // 数据结构迁移（保证升级时不丢失已有账目与配置）
  //   1. 读取库中记录的结构版本，没有标记的视为 v1（1.0.0 基线结构）
  //   2. 依次执行 MIGRATIONS 中缺失版本的增量 SQL
  //   3. 迁移前备份数据库文件，完成后写回新版本号
  // ============================================================
  async migrate() {
    if (this.mode === 'localStorage') return;
    const target = window.SCHEMA_VERSION || 1;
    const raw = await this.getConfig('schemaVersion');
    let current = raw ? parseInt(raw, 10) : 1;
    if (!Number.isFinite(current) || current < 1) current = 1;

    if (current > target) {
      // 数据来自更高版本（降级安装），不做任何改动，避免破坏数据
      console.warn(`[SQLite] 数据结构 v${current} 高于程序 v${target}，跳过迁移`);
      return;
    }
    if (current === target) {
      // 补写版本标记（1.0.0 之前创建的库没有该标记）
      if (!raw) await this.setConfig('schemaVersion', String(target));
      return;
    }

    // 迁移前备份：Electron 复制 .db 文件；移动端数据目录由系统保留，且迁移只做增量
    if (this.mode === 'electron' && window.electronAPI.dbBackup) {
      try {
        const r = await window.electronAPI.dbBackup(`v${current}`);
        if (r && r.success) console.log('[SQLite] 迁移前已备份:', r.path);
      } catch (e) {
        console.warn('[SQLite] 备份失败，继续迁移:', e.message);
      }
    }

    for (let v = current + 1; v <= target; v++) {
      if (MIGRATIONS[v]) {
        await this._exec(MIGRATIONS[v]);
        console.log(`[SQLite] 数据结构已升级到 v${v}`);
      }
    }
    await this.setConfig('schemaVersion', String(target));
  },

  // 执行任意 SQL（Electron / Capacitor 共用）
  async _exec(sql) {
    if (this.mode === 'electron') {
      this.db.run(sql);
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      await window.Capacitor.Plugins.CapacitorSQLite.execute({ statements: sql });
    }
  },

  // ============================================================
  // Capacitor 原生
  // ============================================================
  async _initCapacitor() {
    const sqlitePlugin = window.Capacitor.Plugins.CapacitorSQLite;
    // 固定 version: 1 —— 结构升级统一由 migrate() 执行，避免插件自身的 upgrade 流程重复处理
    await sqlitePlugin.open({ database: DB_NAME, version: 1 });
    await sqlitePlugin.execute({
      statements: `
        CREATE TABLE IF NOT EXISTS records (
          id INTEGER PRIMARY KEY, date TEXT NOT NULL,
          type TEXT NOT NULL, catId INTEGER NOT NULL,
          amount REAL NOT NULL, note TEXT
        );
        CREATE TABLE IF NOT EXISTS config (
          key TEXT PRIMARY KEY, value TEXT NOT NULL
        );
      `,
    });
  },

  // ============================================================
  // 统一 API（Store 层调用）
  // ============================================================

  async getAllRecords() {
    if (this.mode === 'localStorage') return null;
    if (this.mode === 'electron') {
      return this._queryAll('SELECT * FROM records ORDER BY date, id');
    }
    if (this.mode === 'capacitor') {
      const r = await window.Capacitor.Plugins.CapacitorSQLite.query({
        statement: 'SELECT * FROM records ORDER BY date, id',
        values: [],
      });
      return r.values || [];
    }
    return null;
  },

  async insertRecord(record) {
    if (this.mode === 'localStorage') return;
    const escapedNote = (record.note || '').replace(/'/g, "''");
    if (this.mode === 'electron') {
      this._run(
        'INSERT INTO records (id, date, type, catId, amount, note) VALUES (?,?,?,?,?,?)',
        [record.id, record.date, record.type, record.catId, record.amount, record.note || '']
      );
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      await window.Capacitor.Plugins.CapacitorSQLite.execute({
        statements: `INSERT INTO records VALUES (${record.id}, '${record.date}', '${record.type}', ${record.catId}, ${record.amount}, '${escapedNote}');`,
      });
    }
  },

  async deleteRecord(id) {
    if (this.mode === 'localStorage') return;
    if (this.mode === 'electron') {
      this._run('DELETE FROM records WHERE id = ?', [id]);
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      await window.Capacitor.Plugins.CapacitorSQLite.execute({
        statements: `DELETE FROM records WHERE id = ${id};`,
      });
    }
  },

  async clearRecords() {
    if (this.mode === 'localStorage') return;
    if (this.mode === 'electron') {
      this._run('DELETE FROM records');
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      await window.Capacitor.Plugins.CapacitorSQLite.execute({
        statements: 'DELETE FROM records;',
      });
    }
  },

  async bulkInsertRecords(records) {
    if (this.mode === 'localStorage') return;
    if (this.mode === 'electron') {
      this.db.run('BEGIN TRANSACTION;');
      const stmt = this.db.prepare('INSERT OR IGNORE INTO records (id,date,type,catId,amount,note) VALUES (?,?,?,?,?,?)');
      records.forEach(r => {
        stmt.run([r.id, r.date, r.type, r.catId, r.amount, r.note || '']);
      });
      stmt.free();
      this.db.run('COMMIT;');
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      const stmts = records.map(r => `INSERT OR IGNORE INTO records VALUES (${r.id},'${r.date}','${r.type}',${r.catId},${r.amount},'${(r.note||'').replace(/'/g,"''")}');`).join('\n');
      await window.Capacitor.Plugins.CapacitorSQLite.execute({ statements: stmts });
    }
  },

  async getConfig(key) {
    if (this.mode === 'localStorage') return null;
    if (this.mode === 'electron') {
      const rows = this._queryAll('SELECT value FROM config WHERE key = ?', [key]);
      return rows.length ? rows[0].value : null;
    }
    if (this.mode === 'capacitor') {
      const r = await window.Capacitor.Plugins.CapacitorSQLite.query({
        statement: 'SELECT value FROM config WHERE key = ?', values: [key],
      });
      return r.values && r.values.length ? r.values[0].value : null;
    }
    return null;
  },

  async setConfig(key, value) {
    if (this.mode === 'localStorage') return;
    if (this.mode === 'electron') {
      this._run('INSERT OR REPLACE INTO config (key, value) VALUES (?,?)', [key, String(value)]);
      await this._saveElectron();
    } else if (this.mode === 'capacitor') {
      const esc = String(value).replace(/'/g, "''");
      await window.Capacitor.Plugins.CapacitorSQLite.execute({
        statements: `INSERT OR REPLACE INTO config VALUES ('${key}', '${esc}');`,
      });
    }
  },

  async getAllConfig() {
    if (this.mode === 'localStorage') return null;
    let rows = [];
    if (this.mode === 'electron') {
      rows = this._queryAll('SELECT key, value FROM config');
    } else if (this.mode === 'capacitor') {
      const r = await window.Capacitor.Plugins.CapacitorSQLite.query({
        statement: 'SELECT key, value FROM config', values: [],
      });
      rows = r.values || [];
    }
    const map = {};
    rows.forEach(r => { map[r.key] = r.value; });
    return map;
  },

  async close() {
    if (this._saveTimer) clearInterval(this._saveTimer);
    if (this.mode === 'electron') {
      await this._saveElectron();
      if (this.db) this.db.close();
    }
  },
};

// 挂到 window，供 app.js 通过 window.SQLiteStore 访问（const 声明不会自动挂 window）
window.SQLiteStore = SQLiteStore;
