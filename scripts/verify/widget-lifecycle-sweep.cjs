'use strict';

/*
 * 浮窗生命周期扫查：主题 / 列数 / 显隐 / 高度上报 / 自然刷新 / 任务栏条，
 * 逐步检查窗口宽度、位置是否漂移（1.3.5 的「向右扩展」回归）。
 * 用法：node scripts/verify/widget-lifecycle-sweep.cjs
 *       NR_EXE=dist/选股王桌面版-<version>-portable.exe node scripts/verify/widget-lifecycle-sweep.cjs
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const outDir = path.join(ROOT, '_shots', 'widget-lifecycle-sweep');
fs.mkdirSync(outDir, { recursive: true });
const configPath = path.join(outDir, 'config.json');
const port = Number(process.env.NR_PORT || 9358);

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
      theme: 'blue',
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
const log = fs.createWriteStream(path.join(outDir, 'main.log'), { flags: 'w' });
child.stdout.on('data', (d) => log.write(d));
child.stderr.on('data', (d) => log.write(d));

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

const THEMES = ['blue', 'teal', 'green', 'orange', 'rose', 'pink', 'purple', 'indigo', 'graphite', 'midnight'];

async function state(manage) {
  return manage.evaluate(
    'window.nrDesktop.debugState().then((s) => ({ bounds: s.widgetBounds, rows: s.widgetScroll && s.widgetScroll.rows, taskbar: s.taskbar && s.taskbar.windowBounds, config: { columns: s.config.columns, theme: s.config.theme, hidden: s.config.hidden } }))',
  );
}

(async () => {
  const watchdog = setTimeout(() => {
    console.error('[sweep] 超时');
    kill();
    process.exit(3);
  }, 220000);
  watchdog.unref();

  const report = { steps: {}, checks: [] };
  const widths = [];
  const xs = [];
  const ys = [];
  const heights = [];
  let widget = null;
  let manage = null;

  const record = (name, s, expectWidth) => {
    const b = s.bounds || {};
    widths.push(b.width);
    xs.push(b.x);
    ys.push(b.y);
    heights.push(b.height);
    const ok = expectWidth == null || Math.abs(b.width - expectWidth) <= 2;
    report.steps[name] = { bounds: b, rows: s.rows, expectWidth, ok };
    if (!ok) report.checks.push(`${name}: 宽度 ${b.width} 期望 ${expectWidth}`);
  };

  try {
    widget = await connectPage(/\/index\.html/i, 'index.html');
    await waitFor(widget, 'window.__nrFloatSnapshot && window.__nrFloatSnapshot().rows.length >= 1', 35000, '首屏');
    await widget.evaluate('window.nrDesktop.openManage()');
    manage = await connectPage(/\/manage\.html/i, 'manage.html');
    await waitFor(manage, 'document.getElementById("watchList").children.length > 0', 25000, '自选列表');

    // 1) 基线
    let s = await state(manage);
    record('baseline', s, 280);

    // 2) 10 套主题循环
    for (const theme of THEMES) {
      await widget.evaluate(`window.nrDesktop.setConfig({ theme: '${theme}' })`);
      await waitFor(
        widget,
        `document.documentElement.getAttribute('data-theme') === '${theme}'`,
        6000,
        `主题 ${theme}`,
      );
      s = await state(manage);
      record(`theme:${theme}`, s, 280);
      if (s.config.theme !== theme) report.checks.push(`主题 ${theme} 未写入配置`);
    }

    // 3) 列数切换：5 列 → 440，再回 3 列 → 280
    await widget.evaluate(
      "window.nrDesktop.setConfig({ columns: ['name','price','change','changePct','volume'] })",
    );
    await sleep(1200);
    s = await state(manage);
    record('columns:5', s, 440);

    await widget.evaluate("window.nrDesktop.setConfig({ columns: ['name','price','changePct'] })");
    await sleep(1200);
    s = await state(manage);
    record('columns:3', s, 280);

    // 4) 显隐反复切换
    for (let i = 0; i < 3; i += 1) {
      await widget.evaluate('window.nrDesktop.setConfig({ hidden: true })');
      await sleep(600);
      await widget.evaluate('window.nrDesktop.setConfig({ hidden: false })');
      await sleep(600);
      s = await state(manage);
      record(`hide-show:${i + 1}`, s, 280);
    }

    // 5) 高度上报压力：交替 120/140 共 30 次
    for (let i = 0; i < 30; i += 1) {
      await widget.evaluate(`window.nrDesktop.contentHeight(${i % 2 === 0 ? 120 : 140})`);
      await sleep(120);
    }
    await sleep(800);
    s = await state(manage);
    record('height-stress', s, 280);

    // 压力阶段注入的是「假高度」（120/140），渲染层下一次真实上报会把它拉回。
    // 必须先等高度回落到基线再开始空闲采样，否则回落本身会被误判成漂移。
    const baseHeight = report.steps.baseline.bounds.height;
    const settleDeadline = Date.now() + 12000;
    let stableHits = 0;
    while (Date.now() < settleDeadline && stableHits < 2) {
      s = await state(manage);
      if (Math.abs((s.bounds.height || 0) - baseHeight) <= 4) stableHits += 1;
      else stableHits = 0;
      await sleep(500);
    }
    s = await state(manage);
    record('settle', s, 280);
    if (stableHits < 2) report.checks.push('高度压力后未回落到基线');

    // 6) 自然刷新 20 秒
    const idle = [];
    const idleDeadline = Date.now() + 20000;
    while (Date.now() < idleDeadline) {
      s = await state(manage);
      idle.push({ w: s.bounds.width, h: s.bounds.height, x: s.bounds.x, y: s.bounds.y });
      await sleep(2000);
    }
    s = await state(manage);
    record('idle-final', s, 280);
    const idleRange = {
      w: Math.max(...idle.map((v) => v.w)) - Math.min(...idle.map((v) => v.w)),
      h: Math.max(...idle.map((v) => v.h)) - Math.min(...idle.map((v) => v.h)),
      x: Math.max(...idle.map((v) => v.x)) - Math.min(...idle.map((v) => v.x)),
      y: Math.max(...idle.map((v) => v.y)) - Math.min(...idle.map((v) => v.y)),
    };
    if (idleRange.w > 2) report.checks.push(`自然刷新宽度漂移 ${idleRange.w}`);
    if (idleRange.h > 4) report.checks.push(`自然刷新高度漂移 ${idleRange.h}`);

    // 7) 任务栏条：开启后观察 12 秒，宽度/位置不得漂移
    const tb = {
      enabled: true,
      edge: 'top',
      source: 'index',
      count: 5,
      scroll: true,
      width: 0,
      displayId: null,
    };
    await widget.evaluate(`window.nrDesktop.setConfig({ taskbar: ${JSON.stringify(tb)} })`);
    await waitFor(manage, 'window.nrDesktop.debugState().then((s) => Boolean(s.taskbar.windowBounds))', 15000, '任务栏条');
    const tbSamples = [];
    for (let i = 0; i < 6; i += 1) {
      s = await state(manage);
      tbSamples.push(s.taskbar);
      await sleep(2000);
    }
    const tbRange = {
      w: Math.max(...tbSamples.map((v) => v.width || 0)) - Math.min(...tbSamples.map((v) => v.width || 0)),
      h: Math.max(...tbSamples.map((v) => v.height || 0)) - Math.min(...tbSamples.map((v) => v.height || 0)),
    };
    if (tbRange.w > 2 || tbRange.h > 2) report.checks.push(`任务栏条尺寸漂移 w=${tbRange.w} h=${tbRange.h}`);

    report.summary = {
      widgetWidthRange: Math.max(...widths) - Math.min(...widths),
      xRange: Math.max(...xs) - Math.min(...xs),
      yRange: Math.max(...ys) - Math.min(...ys),
      idleRange,
      taskbarRange: tbRange,
      taskbarSamples: tbSamples,
      widthSeries: widths,
    };

    // 宽度序列里允许列数切换造成的变化（280↔440），因此只对同宽度段做断言，
    // 具体每一步的期望宽度已在 record() 里逐条检查。
    if (Math.max(...xs) - Math.min(...xs) > 2 || Math.max(...ys) - Math.min(...ys) > 2) {
      report.checks.push('窗口位置漂移');
    }

    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(outDir, 'result.json'), JSON.stringify(report, null, 2), 'utf8');
    if (report.checks.length) {
      console.error('[sweep] 发现问题：', report.checks);
      process.exitCode = 1;
    } else {
      console.log('[sweep] 通过：主题/列数/显隐/高度压力/自然刷新/任务栏条均无尺寸漂移');
    }
  } catch (err) {
    console.error('[sweep] 失败', err && err.stack ? err.stack : err);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    manage && manage.close();
    widget && widget.close();
    log.end();
    kill();
  }
})();
