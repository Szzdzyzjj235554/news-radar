'use strict';

/* 回归自检：粉色主题 + 浮窗可以覆盖任务栏。 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'pink-overlap-check');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9346);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'hk00700'],
      visibleCodes: null,
      // 故意给一个超出屏幕下沿的位置：旧逻辑会夹回工作区，新逻辑应贴屏幕底、
      // 允许压到任务栏上。
      bounds: { x: 200, y: 5000, width: 288, height: 108 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 5,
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
const child = spawn(electronBin, launchArgs, {
  cwd: ROOT,
  env: Object.assign({}, process.env, {
    NR_CONFIG_PATH: configPath,
    ELECTRON_ENABLE_LOGGING: '0',
  }),
  stdio: ['ignore', 'pipe', 'pipe'],
});
child.stdout.on('data', (d) => process.stdout.write(`[electron] ${d}`));
child.stderr.on('data', (d) => process.stderr.write(`[electron] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient() {
  const client = { ws: null, id: 0, pending: new Map() };
  client.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++client.id;
      client.pending.set(msgId, { resolve, reject });
      client.ws.send(JSON.stringify({ id: msgId, method, params }));
    });
  client.evaluate = async (expression) => {
    const res = await client.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
    return res.result ? res.result.value : undefined;
  };
  client.close = () => {
    try {
      client.ws && client.ws.close();
    } catch (_) {
      /* ignore */
    }
  };
  return client;
}

async function connectPage(pattern, label) {
  const deadline = Date.now() + 45000;
  let page = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const targets = await res.json();
        page = targets.find((t) => t.type === 'page' && pattern.test(t.url || ''));
        if (page) break;
      }
    } catch (_) {
      /* retry */
    }
    await sleep(300);
  }
  if (!page) throw new Error(`CDP 找不到 ${label}`);
  const client = makeClient();
  client.ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    client.ws.onopen = resolve;
    client.ws.onerror = reject;
  });
  client.ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && client.pending.has(msg.id)) {
      const { resolve, reject } = client.pending.get(msg.id);
      client.pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    }
  };
  await client.send('Runtime.enable');
  return client;
}

async function waitFor(client, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if (await client.evaluate(expression)) return;
    } catch (_) {
      /* retry */
    }
    await sleep(150);
  }
  throw new Error(`等待超时：${label}`);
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
    console.error('[pink-overlap-check] 超时');
    kill();
    process.exit(3);
  }, 150000);
  watchdog.unref();

  const results = {};
  let widget = null;
  let manage = null;
  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 25000, '首屏');

    results.screen = await widget.evaluate(`(() => ({
      width: screen.width, height: screen.height,
      availWidth: screen.availWidth, availHeight: screen.availHeight,
      dpr: devicePixelRatio || 1,
    }))()`);

    // 粉色主题
    await widget.evaluate(`window.nrDesktop.setConfig({ theme: 'pink' })`);
    await waitFor(
      widget,
      'document.documentElement.getAttribute("data-theme") === "pink"',
      8000,
      '粉色主题',
    );
    results.pink = await widget.evaluate(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bg: getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      widgetBg: getComputedStyle(document.documentElement).getPropertyValue('--widget-bg').trim(),
    }))()`);

    // 浮窗位置：从管理窗口查主进程状态（避免在浮窗自身里 debugState 互相等待）
    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');
    await waitFor(manage, 'document.getElementById("watchList").children.length > 0', 20000, '自选列表');
    results.widgetBounds = await manage.evaluate(
      'window.nrDesktop.debugState().then((s) => s.widgetBounds)',
    );
    results.pinkOption = await manage.evaluate(
      'Array.from(document.getElementById("theme-select").options).some((o) => o.value === "pink")',
    );

    console.log(JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2), 'utf8');

    const b = results.widgetBounds || {};
    const bottom = Number(b.y) + Number(b.height);
    const overlapsTaskbar = bottom > results.screen.availHeight;
    const onScreen = Number(b.y) >= 0 && bottom <= results.screen.height;
    const ok =
      results.pink.theme === 'pink' &&
      results.pink.accent === '#db2777' &&
      results.pinkOption === true &&
      overlapsTaskbar &&
      onScreen;
    if (!ok) {
      console.error('[pink-overlap-check] 断言失败', { bottom, onScreen, overlapsTaskbar });
      process.exitCode = 1;
    }
  } catch (err) {
    console.error('[pink-overlap-check] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.close();
    widget && widget.close();
    kill();
  }
})();
