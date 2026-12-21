'use strict';

const path = require('path');
const { BrowserWindow, screen } = require('electron');

let win = null;
let requestedBoard = null;

function open({ sectorId, preloadPath, rendererDir }) {
  if (sectorId) requestedBoard = sectorId;
  if (getWindow()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    if (!win.webContents.isLoading()) selectBoard();
    return win;
  }
  const { workArea } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const width = Math.min(1152, workArea.width - 28);
  const height = Math.min(768, workArea.height - 30);
  win = new BrowserWindow({
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + Math.round((workArea.height - height) / 2),
    width, height,
    minWidth: Math.min(width, 820),
    minHeight: Math.min(height, 480),
    title: '题材排行 · 选股台',
    autoHideMenuBar: true,
    backgroundColor: '#f5f8fd',
    webPreferences: {
      preload: preloadPath, contextIsolation: true, nodeIntegration: false,
      // The picker owns one minute-level scan until closed. On Windows,
      // another window covering it must not pause only the stock half.
      backgroundThrottling: false,
      sandbox: false, spellcheck: false,
    },
  });
  win.on('closed', () => { win = null; requestedBoard = null; });
  win.webContents.on('did-finish-load', selectBoard);
  win.loadFile(path.join(rendererDir, 'theme.html'));
  return win;
}

function selectBoard() {
  if (!requestedBoard || !getWindow()) return;
  win.webContents.send('theme:select', requestedBoard);
  requestedBoard = null;
}

function getWindow() {
  return win && !win.isDestroyed() ? win : null;
}

function destroy() {
  getWindow()?.destroy();
}

module.exports = { open, getWindow, destroy };
