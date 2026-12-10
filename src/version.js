// ============================================================
// 版本信息（唯一来源：后续升级只改这里）
//
//   APP_VERSION           应用版本号，桌面端与移动端保持一致，格式 主.次.修订
//   SCHEMA_VERSION        本地数据结构版本。只有数据库结构变更时才 +1，
//                         同时在 src/sqlite-store.js 的 MIGRATIONS 中补上对应迁移语句
//   CONFIG_FORMAT_VERSION 导出配置文件格式版本。配置字段变更时才 +1，导入时需兼容旧版本
// ============================================================
window.APP_VERSION = '1.0.20';
window.SCHEMA_VERSION = 1;
window.CONFIG_FORMAT_VERSION = 1;
