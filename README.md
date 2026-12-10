# zhch-bill 记账系统

个人双端记账应用：**Windows 桌面版（Electron）+ 安卓 App（Capacitor）**，共用同一套前端代码，数据全部本地 SQLite 存储，无服务器、无网络依赖。

## 功能特性

- **日历式记账**：按月日历展示每日收支，根据当日花费与限额自动标记绿 / 黄 / 红三色（未超限额 / 超 ≤30% / 超 >30%），自动统计当日总花费
- **账目管理**：添加、编辑、删除账目，支持支出 / 收入类型、自定义分类、备注、指定日期
- **日限额设置**：作为颜色标记的判定依据
- **分类管理**：自定义分类，支持「不计入总额」排除类目（如转账、理财、工资）
- **统计报表**：周 / 月 / 年维度的支出、收入、结余、分类占比，支持按指定年份筛选
- **跨端同步**：Excel 同步数据导出 / 导入，每条记录带 UUID，导入自动去重（支持全部 / 年 / 月 / 日维度）
- **报表导出**：按年 / 半年 / 月导出 Excel，按月分 sheet + 汇总统计（仅存档用，不可反向导入）
- **配置导入 / 导出**：分类与限额配置以 JSON 文件跨端同步
- **数据备份 / 还原**：桌面端支持 .db 数据库文件级备份还原，其他环境导出 JSON 备份
- **绿色版自包含**：桌面版数据、配置、备份均存放在 exe 同级目录，不写系统用户目录

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面端 | Electron 45 + electron-builder（NSIS 安装包） |
| 移动端 | Capacitor 6 + Android（Gradle 构建 APK） |
| 存储 | sql.js（WASM SQLite，桌面）· @capacitor-community/sqlite（移动）· localStorage 回退（纯浏览器调试） |
| Excel | SheetJS（xlsx，本地离线引入） |
| 前端 | 原生 HTML / CSS / JavaScript，无框架、无构建步骤，768px 宽度自适应切换桌面 / 移动布局 |

## 目录结构

```
├── electron/            # Electron 主进程
│   ├── main.js          #   窗口、IPC、数据库路径解析（绿色版自包含判定）
│   └── preload.js       #   渲染进程安全桥接（contextBridge）
├── src/                 # 双端共用前端（Capacitor webDir 指向此处）
│   ├── index.html       #   页面结构与样式
│   ├── app.js           #   业务逻辑
│   ├── sqlite-store.js  #   SQLite 存储适配层（Electron / Capacitor / localStorage 三模式）
│   ├── version.js       #   版本号唯一来源
│   └── vendor/          #   sql.js、xlsx 离线依赖
├── scripts/             # 打包脚本
│   ├── build-electron.bat
│   └── build-apk.bat
├── android/             # Capacitor 安卓工程
├── config.json          # 用户配置（数据库存储路径等）
├── capacitor.config.json
└── package.json
```

## 数据存储

- **桌面端**：默认存储于 exe 同级 `db/accounting.db`。可在 `config.json` 的 `database.path` 中指定相对路径（相对 config.json 所在目录）或绝对路径，修改后重启生效
- **移动端**：使用原生 SQLite，存储于应用数据目录
- **绿色版**：userData 重定向至 exe 同级 `app-data` 目录，整个文件夹拷走即可迁移
- **开发模式**：数据库位于 `%APPDATA%\zhch-bill\db\accounting.db`，与绿色版数据完全隔离

## 跨端同步流程

1. 桌面端「管理 → 配置导入/导出」导出配置 JSON → 手机「设置 → 配置导入/导出」导入，同步分类与限额
2. 手机「数据 → 导出数据」选择同步模式导出 Excel → 桌面端「数据导入/导出 → 导入数据」，按 UUID 自动去重，双向均可操作

## 开发

```bash
npm install
npm run dev            # 浏览器调试（localStorage 回退模式）
npm run electron:dev   # Electron 桌面端开发
```

## 打包

### Windows 桌面版

```bash
scripts\build-electron.bat     # 或 npm run electron:build
```

产物输出至 `dist/`。

### 安卓 APK

环境要求：JDK 17+、Android SDK（API 34）

```bash
npx cap sync android           # 修改 src 前端后必须先同步到安卓工程
scripts\build-apk.bat          # 产出 android/app/build/outputs/apk/debug/app-debug.apk
```

## 版本管理约定

`src/version.js` 是版本号唯一来源，桌面端与移动端保持一致：

| 变量 | 含义 | 变更时机 |
|---|---|---|
| `APP_VERSION` | 应用版本号（与 package.json 保持一致） | 每次发版 |
| `SCHEMA_VERSION` | 本地数据结构版本 | 数据库结构变更时 +1，并在 `src/sqlite-store.js` 的 `MIGRATIONS` 中补充增量迁移 SQL |
| `CONFIG_FORMAT_VERSION` | 导出配置文件格式版本 | 配置字段变更时 +1，导入需兼容旧版本 |

程序升级时自动执行结构迁移，迁移前自动备份 .db 文件，保证历史数据不丢失。

## 隐私说明

所有数据仅存储在本地设备，应用不联网、不上传任何数据。
