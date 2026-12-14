'use strict';

/*
 * 回归自检：浮窗宽度不得随内容高度上报 / 行情刷新持续变宽（用户反馈「一直向右扩展」）。
 *
 *   旧版根因：applyContentHeight 把 win.getBounds().width 原样设回 setBounds；
 *   175% 缩放下物理像素与 DIP 双向向上取整，每次 setBounds 宽度 +1px。
 *
 * 用法：
 *   node scripts/verify/width-stable-check.cjs                          # 开发版
 *   NR_EXE=dist/选股王桌面版-<version>-portable.exe node scripts/verify/width-stable-check.cjs
 *
 * 步骤：交替上报两种内容高度 40 次（强制触发 setBounds），再自然刷新 20s，
 * 断言主进程 widgetBounds.width 与渲染层 innerWidth 都基本不变（±2px）。
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'width-stable-check');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9357);

fs.writeFileSync(
  configPath,
  JSON.stringify(
    {
      version: 9,
      codes: ['sh600000', 'sz000001', 'sz300750', 'sh601919', 'hk00700'],
      visibleCodes: null,
      bounds: { x: 100, y: 150, width: 280, height: 108 },
      columns: ['name', 'price', 'changePct'],
      floatMaxRows: 5,
      theme: 'teal',
      fontSize: 11,
      refreshMs: 2000,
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
child.stdout.on('data', (d) => process.stdout.write(`[app] ${d}`));
child.stderr.on('data', (d) => process.stderr.write(`[app] ${d}`));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeClient() {
  const client = { ws: null, id: 0, pending: new Map() };
  client.send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const msgId = ++client.id;
      // 窗口被关掉时 ws 不再回消息；每条命令兜超时，避免整支脚本被拖到看门狗。
      const timer = setTimeout(() => {
        if (client.pending.delete(msgId)) reject(new Error(`CDP 超时：${method}`));
      }, 30000);
      client.pending.set(msgId, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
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

async function mainState(client) {
  const s = await client.evaluate('window.nrDesktop.debugState()');
  return { bounds: s.widgetBounds, columns: s.config.columns };
}

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[width-stable-check] 超时');
    kill();
    process.exit(3);
  }, 150000);
  watchdog.unref();

  const results = {};
  let widget = null;
  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 30000, '首屏');

    const before = await mainState(widget);
    const innerBefore = await widget.evaluate('window.innerWidth');

    // 交替上报两种高度：每次都触发主进程 setBounds（旧版会 +1px/次）
    for (let i = 0; i < 40; i += 1) {
      await widget.evaluate(`window.nrDesktop.contentHeight(${i % 2 === 0 ? 120 : 140})`);
      await sleep(120);
    }
    await sleep(800);
    const afterStress = await mainState(widget);
    const innerAfterStress = await widget.evaluate('window.innerWidth');

    // 再自然刷新 20s，确认不是只有压力测试才稳定
    const widths = [];
    const deadline = Date.now() + 20000;
    while (Date.now() < deadline) {
      const s = await mainState(widget);
      widths.push(s.bounds.width);
      await sleep(2000);
    }
    const afterIdle = await mainState(widget);
    const innerAfterIdle = await widget.evaluate('window.innerWidth');

    results.before = before;
    results.afterStress = afterStress;
    results.afterIdle = afterIdle;
    results.innerWidth = { before: innerBefore, afterStress: innerAfterStress, afterIdle: innerAfterIdle };
    results.naturalWidths = widths;
    results.delta = {
      stress: afterStress.bounds.width - before.bounds.width,
      idle: afterIdle.bounds.width - before.bounds.width,
      idleRange: Math.max(...widths) - Math.min(...widths),
      inner: innerAfterIdle - innerBefore,
    };

    console.log(JSON.stringify(results, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(results, null, 2), 'utf8');

    const d = results.delta;
    const ok =
      Math.abs(d.stress) <= 2 && Math.abs(d.idle) <= 2 && d.idleRange <= 2 && Math.abs(d.inner) <= 2;
    if (!ok) {
      console.error('[width-stable-check] 断言失败：宽度仍在漂移', d);
      process.exitCode = 1;
    } else {
      console.log('[width-stable-check] 通过：宽度稳定', d);
    }
  } catch (err) {
    console.error('[width-stable-check] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    widget && widget.close();
    kill();
  }
})();
