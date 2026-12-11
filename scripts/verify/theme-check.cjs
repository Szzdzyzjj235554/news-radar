'use strict';

/* 回归自检：主题切换 / 展示范围 / 不翻页。 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'theme-check');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9342);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 8,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'hk00700'],
      visibleCodes: null,
      bounds: { x: 1000, y: 800, width: 288, height: 81 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 5,
      floatPaging: 'manual',
      theme: 'blue',
      fontSize: 11,
      refreshMs: 3000,
    },
    null,
    2,
  ),
  'utf8',
);

const electronBin = process.env.NR_EXE
  ? process.env.NR_EXE
  : path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe');
const launchArgs = process.env.NR_EXE
  ? [`--remote-debugging-port=${port}`, `--user-data-dir=${path.join(outDir, 'userdata')}`]
  : [ROOT, `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(outDir, 'userdata')}`];
const child = spawn(
  electronBin,
  launchArgs,
  {
    cwd: ROOT,
    env: Object.assign({}, process.env, {
      NR_CONFIG_PATH: configPath,
      ELECTRON_ENABLE_LOGGING: '0',
    }),
    stdio: ['ignore', 'pipe', 'pipe'],
  },
);
child.stdout.on('data', (d) => process.stdout.write(`[electron] ${d}`));
child.stderr.on('data', (d) => process.stderr.write(`[electron] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws = null;
let id = 0;
const pending = new Map();

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const msgId = ++id;
    pending.set(msgId, { resolve, reject });
    ws.send(JSON.stringify({ id: msgId, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
  return res.result ? res.result.value : undefined;
}

async function waitFor(expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await evaluate(expression)) return;
    } catch (_) {
      /* retry */
    }
    await sleep(200);
  }
  throw new Error(`等待超时：${label}`);
}

async function connect() {
  const deadline = Date.now() + 45000;
  let page = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        page = targets.find((t) => t.type === 'page' && /\/index\.html/i.test(t.url || ''));
        if (page) break;
      }
    } catch (_) {
      /* retry */
    }
    await sleep(300);
  }
  if (!page) throw new Error('CDP 找不到 index.html');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  await send('Runtime.enable');
}

function kill() {
  if (!child.pid) return;
  try {
    spawnSync('taskkill', ['/F', '/T', '/PID', String(child.pid)], { stdio: 'ignore' });
  } catch (_) {
    /* ignore */
  }
}

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[theme-check] 超时');
    kill();
    process.exit(3);
  }, 120000);
  watchdog.unref();

  try {
    await connect();
    await waitFor('window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length === 5', 25000, '首屏');
    const results = {};

    results.blue = await evaluate(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      pager: Boolean(document.querySelector('#pager')),
      ctButton: Boolean(document.querySelector('#btn-clickthrough')),
      ctApi: typeof window.nrDesktop.setClickThrough,
      rows: window.__nrFloatSnapshot().rows.length,
      bounds: window.__nrFloatSnapshot().size,
    }))()`);

    await evaluate(`window.nrDesktop.setConfig({ theme: 'graphite' })`);
    await waitFor(`document.documentElement.getAttribute('data-theme') === 'graphite'`, 8000, '石墨主题');
    results.graphite = await evaluate(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      text: getComputedStyle(document.documentElement).getPropertyValue('--text').trim(),
      widgetBg: getComputedStyle(document.documentElement).getPropertyValue('--widget-bg').trim(),
    }))()`);

    await evaluate(`window.nrDesktop.setConfig({ theme: 'midnight' })`);
    await waitFor(`document.documentElement.getAttribute('data-theme') === 'midnight'`, 8000, '午夜蓝主题');
    results.midnight = await evaluate(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      colorScheme: getComputedStyle(document.documentElement).colorScheme,
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
    }))()`);

    await evaluate(`window.nrDesktop.setConfig({ floatMaxRows: 2 })`);
    await waitFor('window.__nrFloatSnapshot().rows.length === 2', 8000, '只显示 2 行');
    results.twoRows = await evaluate(`(() => ({
      rows: window.__nrFloatSnapshot().rows.length,
      total: window.__nrFloatSnapshot().total,
      pager: Boolean(document.querySelector('#pager')),
      page: window.__nrFloatSnapshot().page,
    }))()`);

    console.log(JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2), 'utf8');
  } catch (err) {
    console.error('[theme-check] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    kill();
  }
})();
