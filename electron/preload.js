// ============================================================
// Preload - 安全桥接 Node API 到渲染进程
// ============================================================
const { contextBridge, ipcRenderer } = require('electron');
const path = require('path');
const fs = require('fs');

// 读取 sql-wasm.wasm（file:// 页面里 fetch 会被 Chromium 禁止，需直接传二进制）
let wasmBinary = null;
try {
  wasmBinary = new Uint8Array(fs.readFileSync(path.join(__dirname, '..', 'src', 'vendor', 'sql-wasm.wasm')));
} catch (e) {
  console.error('[preload] 读取 sql-wasm.wasm 失败:', e);
}

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,

  // 数据库读写（通过主进程 IPC）
  dbRead: () => ipcRenderer.invoke('db:read'),
  dbWrite: (dataArray) => ipcRenderer.invoke('db:write', dataArray),
  dbPath: () => ipcRenderer.invoke('db:path'),
  // 升级前备份数据库文件
  dbBackup: (tag) => ipcRenderer.invoke('db:backup', tag),

  // 应用数据目录（userData，包含 Local Storage 等浏览器存储）
  appDataPath: () => ipcRenderer.invoke('app:dataPath'),

  // sql.js 的 wasm 二进制
  getWasmBinary: () => wasmBinary,

  // 保存文件对话框（导出）
  saveFile: (opts) => ipcRenderer.invoke('file:save', opts),
});
