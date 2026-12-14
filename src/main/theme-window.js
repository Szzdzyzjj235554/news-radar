'use strict';

/**
 * 「题材排行」窗口 —— 普通 BrowserWindow（非浮窗），照 src/main/feed-window.js 的形状。
 *
 * 板块排行界面已移除；板块引擎仍在主进程运行，只作为题材锚定的取数来源
 * （板块涨幅 / 成分股数量），本窗口只显示题材排行。
 */

const path = require('path');
const { BrowserWindow } = require('electron');

const DEFAULT_PRELOAD = path.join(__dirname, '..', 'preload.js');
const DEFAULT_RENDERER_DIR = path.join(__dirname, '..', 'renderer');

let win = null;

function open(deps = {}) {
  if (win && !win.isDestroyed()) {
    win.focus();
    if (deps.push) deps.push();
    return win;
  }
  win = new BrowserWindow({
    width: 900,
    height: 660,
    title: '题材排行 - 选股王桌面版',
    autoHideMenuBar: true,
    minimizable: false,
    maximizable: false,
    backgroundColor: '#f5f8fd',
    webPreferences: {
      preload: deps.preloadPath || DEFAULT_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(deps.rendererDir || DEFAULT_RENDERER_DIR, 'theme.html'));
  win.on('closed', () => {
    win = null;
  });
  win.webContents.on('did-finish-load', () => {
    if (deps.push) deps.push();
  });
  return win;
}

function getWindow() {
  return win && !win.isDestroyed() ? win : null;
}

/** 题材引擎的快照 / 进度走 'theme' 通道。 */
function pushTheme(payload) {
  const w = getWindow();
  if (!w) return;
  w.webContents.send('theme', payload);
}

function destroy() {
  if (win && !win.isDestroyed()) win.destroy();
  win = null;
}

module.exports = { open, getWindow, pushTheme, destroy };
