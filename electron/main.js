// ============================================================
// Electron 主进程 - 记账系统 Windows 桌面版
// ============================================================
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const fs = require('fs');

// 禁用硬件加速，避免部分机器 GPU 导致启动崩溃
app.disableHardwareAcceleration();

// ============================================================
// 绿色版判定：不能用 app.isPackaged —— 部分环境下开发模式（electron.exe）也会返回 true
// 以 exe 名称判定：打包后的绿色版为 productName（记账系统.exe），开发模式为 electron.exe
// ============================================================
const isGreen = app.isPackaged && path.basename(app.getPath('exe')).toLowerCase() !== 'electron.exe';

// ============================================================
// userData 路径重定向（绿色版自包含，不向 C 盘用户目录写任何东西）
//   打包后：userData → exe 同级的 app-data 子目录
//   开发模式：保持默认（%APPDATA%\zhch-bill，隔离性好）
//   必须在 app.whenReady() 之前调用，否则 Chromium 已经在默认路径建目录了
// ============================================================
if (isGreen) {
  const portableUserData = path.join(path.dirname(app.getPath('exe')), 'app-data');
  try {
    app.setPath('userData', portableUserData);
    console.log('[Electron] userData 已重定向:', portableUserData);
  } catch (e) {
    console.warn('[Electron] userData 重定向失败:', e.message);
  }
}

let mainWindow = null;

// ============================================================
// 用户配置文件 config.json
//   位置：打包后为 exe 同级目录；开发模式为项目根目录
//   database.path 支持绝对路径和相对路径（相对路径相对于本文件所在目录）
//   留空则使用默认位置：exe 同级 db\accounting.db（绿色版自包含）
//   未识别的字段会原样保留，便于后续扩展个性化配置
// ============================================================
const appRoot = isGreen ? path.dirname(app.getPath('exe')) : path.join(__dirname, '..');
const configPath = path.join(appRoot, 'config.json');

const DEFAULT_CONFIG = {
  _说明: 'database.path 留空则使用默认位置；相对路径相对于本文件所在目录；绝对路径直接使用。修改后重启应用生效。',
  database: {
    path: '',
  },
};

let configError = null;

// 解析配置：容错 Windows 反斜杠路径（JSON 中 \d 这类属于非法转义）和 UTF-8 BOM
function parseConfigJson(raw) {
  // 去掉记事本等编辑器写入的 BOM
  const text = raw.replace(/^\uFEFF/, '');
  try {
    return JSON.parse(text);
  } catch (e) {
    // 把非法转义补成合法转义后重试，例如 ".\db\a.db" → ".\\db\\a.db"
    const repaired = text.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
    return JSON.parse(repaired);
  }
}

function loadConfig() {
  if (!fs.existsSync(configPath)) {
    try {
      fs.writeFileSync(configPath, JSON.stringify(DEFAULT_CONFIG, null, 2), 'utf-8');
      console.log('[Config] 已创建默认配置文件:', configPath);
    } catch (e) {
      console.error('[Config] 创建配置文件失败:', e.message);
    }
  }
  try {
    const parsed = parseConfigJson(fs.readFileSync(configPath, 'utf-8'));
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch (e) {
    configError = e.message;
    console.error('[Config] 配置文件解析失败，使用默认配置:', e.message);
    return { ...DEFAULT_CONFIG };
  }
}

const config = loadConfig();

// 解析数据库文件路径
const dbPath = (() => {
  const configured = config.database && config.database.path;
  if (typeof configured === 'string' && configured.trim()) {
    const p = configured.trim().replace(/\\/g, '/');
    return path.isAbsolute(p) ? path.normalize(p) : path.resolve(appRoot, p);
  }
  // 默认：绿色版 → exe 同级 db\accounting.db；开发模式 → userData\db\accounting.db
  const defaultDbRoot = isGreen ? appRoot : app.getPath('userData');
  return path.join(defaultDbRoot, 'db', 'accounting.db');
})();

// 启动时确保 userData 目录存在（绿色版重定向后 app-data 需先建好）
if (isGreen) {
  try {
    const ud = app.getPath('userData');
    if (!fs.existsSync(ud)) fs.mkdirSync(ud, { recursive: true });
  } catch (e) { /* 不阻塞 */ }
}

// 启动时确保数据库目录存在
(function ensureDbDir() {
  const dir = path.dirname(dbPath);
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch (e) {
    configError = `无法创建数据库目录：${dir}\n${e.message}`;
    console.error('[Config]', configError);
  }
})();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 700,
    title: '记账系统',
    backgroundColor: '#f8fafc',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  // 加载前端页面
  const indexPath = path.join(__dirname, '..', 'src', 'index.html');
  mainWindow.loadFile(indexPath);

  // 诊断：转发渲染进程 console 到主进程 stdout
  mainWindow.webContents.on('console-message', (event, level, message) => {
    console.log('[renderer]', message);
  });
  mainWindow.webContents.on('preload-error', (event, p, error) => {
    console.error('[preload-error]', p, error);
  });
  mainWindow.webContents.on('render-process-gone', (event, details) => {
    console.error('[render-gone]', JSON.stringify(details));
  });

  // 诊断：页面加载完成后直接探查渲染进程状态
  mainWindow.webContents.on('did-finish-load', async () => {
    console.log('[main] did-finish-load');
    try {
      const state = await mainWindow.webContents.executeJavaScript(`
        JSON.stringify({
          hasElectronAPI: !!window.electronAPI,
          hasInitSqlJs: typeof window.initSqlJs,
          wasmLen: (window.electronAPI && typeof window.electronAPI.getWasmBinary === 'function' && window.electronAPI.getWasmBinary()) ? window.electronAPI.getWasmBinary().length : -1,
          storeMode: window.SQLiteStore ? window.SQLiteStore.mode : 'n/a',
          storeReady: window.SQLiteStore ? window.SQLiteStore.ready : false
        })
      `);
      console.log('[main] renderer state:', state);
    } catch (e) {
      console.error('[main] executeJavaScript failed:', e.message);
    }
  });

  // 开发时可开 DevTools
  // mainWindow.webContents.openDevTools();

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  if (configError) {
    dialog.showErrorBox(
      '配置异常',
      `${configError}\n\n配置文件位置：${configPath}\n\n提示：路径中的反斜杠请写成 \\ 或改用 /。`
    );
  }
  createWindow();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ============================================================
// IPC：渲染进程请求读写数据库文件
// ============================================================

// 读 .db 文件 → 返回 Uint8Array
ipcMain.handle('db:read', async () => {
  try {
    if (fs.existsSync(dbPath)) {
      const data = fs.readFileSync(dbPath);
      return Array.from(data); // 转为普通数组传回
    }
    return null; // 首次启动没有文件
  } catch (e) {
    console.error('[Electron] 读取数据库失败:', e);
    return null;
  }
});

// 写 .db 文件
ipcMain.handle('db:write', async (event, dataArray) => {
  try {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const buf = Buffer.from(dataArray);
    fs.writeFileSync(dbPath, buf);
    return { success: true, path: dbPath, size: buf.length };
  } catch (e) {
    console.error('[Electron] 写入数据库失败:', e);
    return { success: false, error: e.message };
  }
});

// 获取 db 文件路径（显示给用户看）
ipcMain.handle('db:path', async () => {
  return dbPath;
});

// 升级前备份数据库文件，返回备份路径（保留原始数据，便于出问题时回退）
ipcMain.handle('db:backup', async (event, tag) => {
  try {
    if (!fs.existsSync(dbPath)) return { success: false, error: '数据库文件不存在' };
    const dest = `${dbPath}.${tag || 'bak'}-${Date.now()}.bak`;
    fs.copyFileSync(dbPath, dest);
    return { success: true, path: dest };
  } catch (e) {
    console.error('[Electron] 备份数据库失败:', e);
    return { success: false, error: e.message };
  }
});

// 获取应用数据目录（包含 Local Storage 等浏览器存储）
ipcMain.handle('app:dataPath', async () => {
  return app.getPath('userData');
});

// 保存文件对话框（导出配置/Excel）
ipcMain.handle('file:save', async (event, { filename, buffer, filters }) => {
  const result = await dialog.showSaveDialog(mainWindow, {
    defaultPath: filename,
    filters: filters || [{ name: '所有文件', extensions: ['*'] }],
  });
  if (result.canceled || !result.filePath) return { success: false };
  try {
    fs.writeFileSync(result.filePath, Buffer.from(buffer));
    return { success: true, path: result.filePath };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

console.log('[Electron] 配置文件路径:', configPath);
console.log('[Electron] 数据库路径:', dbPath);
