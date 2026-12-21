'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function safeName(name) {
  return typeof name === 'string' ? name : '';
}

const api = {
  platform: process.platform,
  /** 拉取一次最新行情（返回 Promise） */
  refresh: () => ipcRenderer.invoke('quotes:refresh'),
  radarList: () => ipcRenderer.invoke('radar:list'),
  radarRefresh: (manual) => ipcRenderer.invoke('radar:refresh', manual),
  radarRoster: id => ipcRenderer.invoke('radar:roster', id),
  radarBoard: id => ipcRenderer.invoke('radar:board', id),
  radarMembers: (id, offset, version, force) => ipcRenderer.invoke('radar:members', id, offset, version, force),
  radarWatch: (key) => ipcRenderer.invoke('radar:watch', key),
  onRadar: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on('radar', handler);
    return () => ipcRenderer.removeListener('radar', handler);
  },
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:patch', patch),
  searchCodes: (query, limit) => ipcRenderer.invoke('codetable:search', query, limit),
  lookupCodes: (keys) => ipcRenderer.invoke('codetable:lookup', keys),
  openManage: () => ipcRenderer.invoke('manage:open'),
  hideWidget: () => ipcRenderer.invoke('widget:hide'),
  debugState: () => ipcRenderer.invoke('debug:state'),
  contentHeight: (height) => ipcRenderer.send('widget:content-height', height),
  onQuotes: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('quotes', handler);
    return () => ipcRenderer.removeListener('quotes', handler);
  },
  onConfig: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('config', handler);
    return () => ipcRenderer.removeListener('config', handler);
  },
  /** 任务栏行情条专用推送：{ config, edge, quotes, at, error, missing } */
  onTaskbar: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('taskbar', handler);
    return () => ipcRenderer.removeListener('taskbar', handler);
  },
  /** 取一次端侧快讯快照（主进程抓好的，不连服务器） */
  feedList: (opts) => ipcRenderer.invoke('feed:list', opts || {}),
  /** 立刻再抓一轮，返回新快照 */
  feedRefresh: () => ipcRenderer.invoke('feed:refresh'),
  /** 打开/聚焦快讯窗口 */
  feedOpen: () => ipcRenderer.invoke('feed:open'),
  /** 主进程每轮抓完主动推：{ items, sources, status, at } */
  onFeed: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('feed', handler);
    return () => ipcRenderer.removeListener('feed', handler);
  },
  themeOpen: id => ipcRenderer.invoke('theme:open', id),
  onThemeSelect: callback => {
    const handler = (_event, id) => callback(id);
    ipcRenderer.on('theme:select', handler);
    return () => ipcRenderer.removeListener('theme:select', handler);
  },
  /**
   * 热点池合并快照：{ ok, pool, ladder, meta, counts, breadth, billboard, sentiment, status, at, stale, errors }
   * opts.kind 可取 'pool' | 'billboard' | 'sentiment'（默认合并快照）。
   */
  hotpoolList: (opts) => ipcRenderer.invoke('hotpool:list', opts || {}),
  /** 立刻再抓一轮热点池（含龙虎榜 + 情绪），返回合并快照 */
  hotpoolRefresh: () => ipcRenderer.invoke('hotpool:refresh'),
  /** 只取龙虎榜：{ ok, billboardDate, rows, count, fromCache, stale, reason } */
  billboardList: (opts) => ipcRenderer.invoke('billboard:list', opts || {}),
  /** 只取情绪温度计：{ ok, report, fromCache, stale, errors, at } */
  sentimentGet: (opts) => ipcRenderer.invoke('sentiment:get', opts || {}),
  /** 打开/聚焦热点池窗口（四个入口共用一个窗口，tab 由主进程的 hotpool:switch 决定） */
  openHotpool: () => ipcRenderer.invoke('hotpool:open'),
  /** 主进程每轮抓完主动推：hotpool 合并快照 */
  onHotpool: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('hotpool', handler);
    return () => ipcRenderer.removeListener('hotpool', handler);
  },
  /** 主进程让窗口切 tab（菜单四个入口共用一个窗口） */
  onHotpoolSwitch: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('hotpool:switch', handler);
    return () => ipcRenderer.removeListener('hotpool:switch', handler);
  },
  /** AI 汇总：状态里只有「是否配置 Key」，绝不包含 Key 本身 */
  aiStatus: () => ipcRenderer.invoke('ai:status'),
  /** 用最小请求验证 baseURL + Key + model；overrides 允许测试未保存的输入 */
  aiTest: (opts) => ipcRenderer.invoke('ai:test', opts || {}),
  /** 拉取可用模型 id 列表（GET /models） */
  aiModels: (opts) => ipcRenderer.invoke('ai:models', opts || {}),
  /** 多轮会话：发一条消息 / 读取历史 / 清空 */
  aiChat: (opts) => ipcRenderer.invoke('ai:chat', opts || {}),
  aiChatHistory: () => ipcRenderer.invoke('ai:chatHistory'),
  aiChatClear: () => ipcRenderer.invoke('ai:chatClear'),
  aiSummary: (opts) => ipcRenderer.invoke('ai:summary', opts || {}),
  aiCancel: () => ipcRenderer.invoke('ai:cancel'),
  /** 写入 userData/secrets.json（safeStorage 加密可用时加密），不回显 Key */
  aiSetKey: (key) => ipcRenderer.invoke('ai:setKey', key),
  aiOpen: () => ipcRenderer.invoke('ai:open'),
  /** 主进程推送进度 / 结果 / 配置状态：{ type, ... } */
  onAi: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on('ai', handler);
    return () => ipcRenderer.removeListener('ai', handler);
  },
};

/* ------------------------------------------------------------------ 配色
 * palette.css 是所有窗口共用的浅色令牌；切换只改 <html data-theme>。
 * 直接在这里订阅 config，而不是让每个渲染器各自接线 —— 快讯 / 板块·题材 /
 * 热点池这几个窗口本来就不需要读配置，但仍要跟着换色。
 */
const THEME_NAMES = [
  'blue',
  'teal',
  'green',
  'orange',
  'rose',
  'pink',
  'purple',
  'indigo',
  'graphite',
  'midnight',
];

function applyTheme(config) {
  const theme = THEME_NAMES.indexOf(config && config.theme) >= 0 ? config.theme : 'blue';
  const root = typeof document !== 'undefined' ? document.documentElement : null;
  if (root && root.getAttribute('data-theme') !== theme) {
    root.setAttribute('data-theme', theme);
  }
}

ipcRenderer.on('config', (_event, config) => applyTheme(config));
// An IPC response can arrive before the HTML parser creates documentElement.
function initTheme() {
  ipcRenderer.invoke('config:get').then(applyTheme).catch(() => applyTheme(null));
}
if (document.documentElement) initTheme();
else document.addEventListener('DOMContentLoaded', initTheme, { once: true });

// 仅暴露白名单方法，避免渲染进程拿到 ipcRenderer 全量能力
contextBridge.exposeInMainWorld('nrDesktop', api);

// 供截图脚本在渲染进程里驱动搜索框
window.__nrCaptureSearch = null;
